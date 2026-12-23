import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { base } from '../src/startup/config.mjs';
import { inlineStyles } from '../src/integrations/styles.mjs';

const read = (file) => fs.readFileSync(path.join(base, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json')).packages[''];
assert.equal(pkg.license, 'BSD-3-Clause');
assert.equal(lock.license, pkg.license);
assert.equal(lock.version, pkg.version);
assert.ok(read('LICENSE').startsWith('BSD 3-Clause License'));

// Exact file names matter on Linux even when validation runs on Windows.
const files = new Set(fs.readdirSync(base));
for (const dir of ['docs', 'platform', 'ui', 'shared', 'src', 'plugins', 'scripts', 'demo']) {
  for (const file of fs.readdirSync(path.join(base, dir), { recursive: true }))
    files.add(`${dir}/${file.split(path.sep).join('/')}`);
}
function requireFile(file, source) {
  assert.ok(files.has(file) && fs.statSync(path.join(base, file)).isFile(), `${source}: missing ${file}`);
}
for (const file of [
  'Orbit-Antigravity.cmd',
  'Orbit-Browser.cmd',
  'platform/windows/tray/orbit.ico',
  'platform/windows/tray/mcp-tray.cs',
  'platform/windows/antigravity.ps1',
  'platform/windows/folder.ps1',
  'platform/windows/tailscale.ps1',
  'src/execution/sandbox.py',
  'ui/assets/orbit.svg',
  'ui/assets/favicon.svg',
  'plugins/antigravity/plugin.json',
  'plugins/antigravity/hooks.json',
  'plugins/antigravity/mcp_config.json',
])
  requireFile(file, 'Distribution');
for (const [, file] of read('plugins/antigravity/server.mjs').matchAll(
  /'((?:ui|shared|plugins)\/[\w./-]+\.js)'/g,
))
  requireFile(file, 'Embedded console');
assert.doesNotMatch(inlineStyles(), /@import/, 'Embedded CSS must be self-contained');

const tools = Array.from(
  read('src/transport/mcp.mjs').matchAll(/^  tool\(\s*'([\w]+)'/gm),
  (m) => m[1],
).sort();
assert.ok(tools.length);
const docs = [...files].filter((f) =>
  /^(?:docs\/.*|(?:README|CHANGELOG|CONTRIBUTING|SECURITY)(?:\.en)?)\.md$/.test(f),
);
const text = new Map(docs.map((f) => [f, read(f)]));
const active = (file) => !file.startsWith('docs/archive/');
const headings = (body) =>
  Array.from(body.matchAll(/^(#+) (.+)$/gm), (m) =>
    m[2]
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/ /g, '-'),
  );
for (const [file, body] of text) {
  // Our guides use inline Markdown links and HTML for the README header.
  const prose = body.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  for (const [, ref] of prose.matchAll(/(?:\]\(|(?:src|href)=")([^\s)"]+)/g)) {
    if (/^(?:https?:|mailto:)/i.test(ref)) continue;
    const [name, anchor] = decodeURIComponent(ref).split('#');
    const dest = name ? path.posix.join(path.posix.dirname(file), name) : file;
    requireFile(dest, file);
    if (anchor) assert.ok(headings(read(dest)).includes(anchor), `${file}: broken heading ${ref}`);
  }
  if (!active(file)) continue;
  const other = file.endsWith('.en.md')
    ? file.replace(/\.en\.md$/, '.md')
    : file.replace(/\.md$/, '.en.md');
  assert.ok(
    text.has(other) && body.includes(path.posix.basename(other)),
    `${file}: link to ${other} required`,
  );
  assert.deepEqual(
    [...body.matchAll(/^(#+) /gm)].map((m) => m[1]),
    [...text.get(other).matchAll(/^(#+) /gm)].map((m) => m[1]),
    `${file}: bilingual sections differ`,
  );
  for (const [, name] of body.matchAll(/\bnpm run ([\w:-]+)/g))
    assert.ok(Object.hasOwn(pkg.scripts, name), `${file}: unknown script ${name}`);
  for (const [, sample] of body.matchAll(/^```json\s*\n([\s\S]*?)^```/gm)) JSON.parse(sample);
  if (file.startsWith('README'))
    assert.ok(
      body.includes(`${tools.length} MCP tools`) || body.includes(`${tools.length} 个 MCP 工具`),
      `${file}: incorrect tool count`,
    );
  if (file.startsWith('docs/mcp-tools')) {
    const names = body
      .split('\n')
      .filter((line) => /^\|\s*`/.test(line))
      .flatMap((line) => Array.from(line.split('|')[1].matchAll(/`(\w+)`/g), (m) => m[1]));
    assert.deepEqual(names.sort(), tools, `${file}: catalog differs from MCP registrations`);
  }
}
console.log(
  `Checked ${docs.filter(active).length / 2} bilingual document pairs, ${tools.length} MCP tools, archives and runtime assets.`,
);
