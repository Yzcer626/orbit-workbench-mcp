import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ensure, clip, errorText } from '../common.mjs';
import { text } from './workspace.mjs';

let active = 0;
export async function inspectCode(ws, params) {
  ensure(active < 2, 'Two language workers already running');
  ensure(/\.[cm]?[jt]sx?$/i.test(params.path), 'Select a JS or TS source file');
  const files = new Map([[params.path, text(ws.bytes(params.path))]]);
  let size = files.get(params.path).length,
    partial = false;
  for (const name of ws.walk(params.dir || '.')) {
    if (!/\.[cm]?[jt]sx?$/i.test(name) || files.has(name)) continue;
    if (size > 4_000_000 || files.size >= 400) {
      partial = true;
      break;
    }
    try {
      const content = text(ws.bytes(name));
      size += content.length;
      files.set(name, content);
    } catch {
      partial = true;
    }
  }
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { params, files },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 320 },
  });
  active++;
  let timer;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Language worker timed out')), 15000);
      worker.once('message', (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)));
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code !== 0) reject(new Error('Language worker stopped'));
      });
    });
    return { files: files.size, partial, result };
  } finally {
    clearTimeout(timer);
    await worker.terminate();
    active--;
  }
}

// The language service sees a virtual project only, never user plugins, tsconfig or other disk paths.
async function analyze({ params, files }) {
  const ts = (await import('typescript')).default;
  const root = '/project/';
  const target = root + params.path;
  const input = new Map(Array.from(files, ([file, source]) => [root + file, source]));
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    checkJs: true,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
    types: [],
    skipLibCheck: true,
  };
  const libDir = ts
    .getDefaultLibFilePath(options)
    .replaceAll('\\', '/')
    .replace(/[^/]+$/, '');
  const readFile = (f) => {
    if (input.has(f)) return input.get(f);
    if (/^\/stdlib\/lib[\w.\-]*\.d\.ts$/.test(f)) return ts.sys.readFile(libDir + f.slice(8));
  };
  const host = {
    getScriptFileNames: () => [...input.keys()],
    getScriptVersion: () => '1',
    getCurrentDirectory: () => '/project',
    getDefaultLibFileName: () => '/stdlib/' + ts.getDefaultLibFileName(options),
    getCompilationSettings: () => options,
    fileExists: (f) => readFile(f) !== undefined,
    readFile,
    readDirectory: () => [],
    getScriptSnapshot: (f) => {
      const s = readFile(f);
      return s === undefined ? undefined : ts.ScriptSnapshot.fromString(s);
    },
  };
  const ls = ts.createLanguageService(host);
  const program = ls.getProgram();
  const source = program.getSourceFile(target);
  ensure(source, 'Cannot parse this file');
  const loc = (file, start) => {
    const sf = program.getSourceFile(file);
    if (!sf) return null;
    const clamped = Math.max(0, Math.min(start ?? 0, sf.text.length));
    const p = sf.getLineAndCharacterOfPosition(clamped);
    const stdlib = file.startsWith('/stdlib/');
    return {
      path: file.startsWith(root) ? file.slice(root.length) : file,
      line: p.line + 1,
      column: p.character + 1,
      ...(stdlib ? { stdlib: true } : {}),
    };
  };
  if (params.action === 'diagnostics')
    return [...ls.getSyntacticDiagnostics(target), ...ls.getSemanticDiagnostics(target)]
      .slice(0, 80)
      .map((d) => ({
        ...loc(target, d.start ?? 0),
        code: d.code,
        message: clip(ts.flattenDiagnosticMessageText(d.messageText, '\n'), 800),
      }));
  if (params.action === 'symbols') {
    const out = [];
    function visit(item, depth) {
      if (out.length >= 300) return;
      if (depth)
        out.push({
          ...loc(target, item.spans[0].start),
          name: clip(item.text, 160),
          kind: item.kind,
          depth,
        });
      item.childItems?.forEach((child) => visit(child, depth + 1));
    }
    visit(ls.getNavigationTree(target), 0);
    return out;
  }
  ensure(params.line && params.column, 'Provide a 1-based line and column');
  const lineStarts = source.getLineStarts();
  ensure(params.line >= 1 && params.line <= lineStarts.length, 'Line out of range');
  const lineStart = lineStarts[params.line - 1];
  const lineEnd = params.line < lineStarts.length ? lineStarts[params.line] : source.text.length;
  const lineLength = source.text.slice(lineStart, lineEnd).replace(/\r?\n$/, '').length;
  ensure(params.column >= 1 && params.column <= lineLength + 1, 'Column out of range');
  const pos = source.getPositionOfLineAndCharacter(params.line - 1, params.column - 1);
  if (params.action === 'hover') {
    const info = ls.getQuickInfoAtPosition(target, pos);
    return info
      ? {
          type: ts.displayPartsToString(info.displayParts),
          documentation: clip(ts.displayPartsToString(info.documentation), 1600),
        }
      : null;
  }
  if (params.action === 'completions')
    return (
      ls
        .getCompletionsAtPosition(target, pos, {})
        ?.entries.slice(0, 100)
        .map((e) => ({ name: e.name, kind: e.kind })) || []
    );
  const refs =
    params.action === 'definition'
      ? ls.getDefinitionAtPosition(target, pos)
      : ls.getReferencesAtPosition(target, pos);
  return (refs || []).slice(0, 150).flatMap((r) => {
    const place = loc(r.fileName, r.textSpan.start);
    return place ? [{ ...place, name: r.name, write: r.isWriteAccess }] : [];
  });
}
if (!isMainThread && workerData?.files)
  analyze(workerData)
    .then((result) => parentPort.postMessage({ result }))
    .catch((e) => parentPort.postMessage({ error: errorText(e) }));
