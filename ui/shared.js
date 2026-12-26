import { translator } from '../shared/i18n/index.js';

export const modal = document.querySelector('dialog');
export let t, modes;
export function setLocale(locale) {
  t = translator(locale);
  document.documentElement.lang = t.locale;
  modes = Object.fromEntries(
    ['turbo', 'workspace', 'sandbox', 'review'].map((key) => [key, t.value('mode', key)]),
  );
}
setLocale(document.documentElement.lang);
const symbols = {
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM2 10h20',
  home: 'M3 11 12 3l9 8m-16-2v12h5v-7h4v7h5V9',
  memory: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 0-3 3V4z M8 8h7M8 12h7',
  chat: 'M3 4h18v13H9l-6 4z M7 9h10M7 13h6',
  reviews: 'M4 3h16v18H4z M8 8h8m-8 4h4m-4 4h4m3-1 2 2 4-6',
  jobs: 'M6 4l13 8-13 8z',
  history: 'M3 4v6h6 M3 10a9 9 0 1 1 1 7m8-10v6l4 2',
  activity: 'M2 12h5l3-8 4 16 3-8h5',
  settings:
    'M3 6h7m4 0h7M3 12h2m4 0h12M3 18h10m4 0h4 M10 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M5 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  connect: 'M8 3v5m8-5v5M5 8h14v4a7 7 0 0 1-14 0zM12 19v3',
  display: 'M3 4h18v12H3zM12 16v4m-5 0h10',
  launch: 'M12 3v9M6 6a9 9 0 1 0 12 0',
  shield: 'M12 2 3 5v6q0 8 9 11 9-3 9-11V5z M8 12l3 3 5-6',
  clients: 'M8 3h8v6H8z M12 9v3m-7 3v-3h14v3 M2 15h6v6H2z M16 15h6v6h-6z',
  refresh: 'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  browser: 'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20',
  app: 'M3 4h18v16H3zM3 9h18M7 6.5h.2m3 0h.2',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20 M12 11v6m0-10v.3',
  review: 'M6 9h12q2 0 2 2v9q0 2-2 2H6q-2 0-2-2v-9q0-2 2-2 M7 9V6a5 5 0 0 1 10 0v3 M12 14v2',
  sandbox: 'M12 2 3 5v6q0 8 9 11 9-3 9-11V5z M8 12l3 3 5-6',
  workspace:
    'M12 2 3 5v6q0 8 9 11 9-3 9-11V5z M8 11a4 4 0 1 0 8 0 4 4 0 1 0-8 0M8 11h8M12 7q-2.5 4 0 8 2.5-4 0-8',
  turbo: 'M12 2 3 5v6q0 8 9 11 9-3 9-11V5z M12 7v5m0 4v.2',
  check: 'm4 12 5 5L20 6',
  fork: 'M6 6v12m0-5q12 0 12-7 M4 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M16 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  copy: 'M9 9h12v12H9z M5 15H3V3h12v2',
  back: 'm13 5-7 7 7 7M6 12h15',
  more: 'M12 5v.3M12 12v.3M12 19v.3',
  chevron: 'm7 14 5-5 5 5',
  sidebar: 'M3 5q0-2 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2zM9 3v18',
};
export function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svg.namespaceURI, 'path');
  p.setAttribute('d', symbols[key] || symbols.info);
  svg.append(p);
  return svg;
}
export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}
export const stack = (...items) => el('div', 'stack', ...items),
  flex = (...items) => el('div', 'flex', ...items),
  hint = (text) => el('small', '', text),
  label = (title, description) =>
    el('div', 'grow', el('strong', '', title), description && hint(description)),
  row = (title, description, ...actions) => el('div', 'row', label(title, description), ...actions),
  pill = (text, cls = '') => el('span', 'pill ' + cls, text),
  empty = (text) => el('div', 'empty', text),
  pre = (text) => el('pre', '', typeof text === 'string' ? text : JSON.stringify(text, null, 2)),
  field = (name, node) => el('label', '', name, node);
export function button(text, fn, cls = '', symbol) {
  const node = el('button', cls, symbol && icon(symbol), text);
  node.onclick = async () => {
    if (node.ariaBusy === 'true') return;
    node.ariaBusy = 'true';
    try {
      await fn();
    } catch (e) {
      window.dispatchEvent(new CustomEvent('orbit-error', { detail: e }));
    } finally {
      node.ariaBusy = 'false';
    }
  };
  return node;
}
export function tool(symbol, title, fn) {
  const node = button('', fn, 'icon', symbol);
  node.title = title;
  node.setAttribute('aria-label', title);
  return node;
}
let helpId = 0,
  activeHelp;
export function dismissHelp(event) {
  if (!activeHelp) return;
  const { trigger, tip, top } = activeHelp;
  // Moving focus can scroll a control into view just before its scroll event arrives.
  if (event?.type === 'scroll' && trigger.getBoundingClientRect().top === top) return;
  tip.hidden = true;
  activeHelp = null;
}
export function help(title, text) {
  const trigger = el('button', 'help', icon('info'));
  const tip = el('small', 'tooltip', text);
  tip.id = `help-${++helpId}`;
  tip.role = 'tooltip';
  tip.hidden = true;
  trigger.type = 'button';
  trigger.setAttribute('aria-label', t('helpFor', { title }));
  trigger.setAttribute('aria-describedby', tip.id);
  function show() {
    dismissHelp();
    const rect = trigger.getBoundingClientRect();
    activeHelp = { trigger, tip, top: rect.top };
    const zoom = trigger.currentCSSZoom || 1;
    tip.style.maxWidth = `${Math.min(300, (innerWidth - 20) / zoom)}px`;
    tip.hidden = false;
    const { width, height } = tip.getBoundingClientRect();
    const left = Math.min(rect.left + (rect.width - width) / 2, innerWidth - width - 10);
    const top = rect.bottom + height + 16 <= innerHeight ? rect.bottom + 6 : rect.top - height - 6;
    tip.style.left = `${Math.max(10, left) / zoom}px`;
    tip.style.top = `${Math.max(10, top) / zoom}px`;
  }
  trigger.onpointerenter = (e) => {
    if (e.pointerType === 'mouse') show();
  };
  trigger.onpointerleave = (e) => {
    if (e.pointerType === 'mouse' && activeHelp?.tip === tip) dismissHelp();
  };
  trigger.onfocus = () => {
    if (trigger.matches(':focus-visible')) show();
  };
  trigger.onblur = () => {
    if (activeHelp?.tip === tip) dismissHelp();
  };
  trigger.onclick = (e) => {
    e.preventDefault();
    if (e.pointerType === 'touch' && activeHelp?.tip === tip) dismissHelp();
    else show();
  };
  return el('span', 'help-wrap', trigger, tip);
}
export const explain = (title, text) => el('span', 'explained', title, help(title, text));

export function select(choices, value, fn) {
  const node = el('select');
  for (const [key, text] of choices) {
    const option = el('option', '', text);
    option.value = key;
    node.append(option);
  }
  node.value = value;
  if (fn) node.onchange = () => fn(node.value);
  return node;
}
export function group(title, body, open = false) {
  const node = el('details', '', el('summary', '', title), stack(body));
  node.open = open;
  return node;
}
export function controlGroup(symbol, title, actions, ...items) {
  const node = el(
    'section',
    'control-group',
    el('div', 'group-heading', el('h2', '', icon(symbol), title), actions),
    ...items,
  );
  node.setAttribute('aria-label', title);
  return node;
}
// Preserve expanded settings across a state refresh, but not across page changes.
export function section(id, title, body, status) {
  const heading = [el('span', 'grow', title), status, icon('chevron')];
  const node = group(heading, body, document.getElementById(id)?.hasAttribute('open'));
  node.id = id;
  return node;
}
export function permissionMenu(root, p, choose) {
  const trigger = button(modes[p.mode], toggle, '', p.mode);
  trigger.append(icon('chevron'));
  trigger.title = t.message(p.reason) || t('preset.global');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  root.replaceChildren(trigger);
  let menu;
  function outside(e) {
    if (!root.contains(e.target)) close(false);
  }
  function close(restore = true) {
    menu?.remove();
    menu = null;
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('focusin', outside);
    trigger.setAttribute('aria-expanded', 'false');
    if (restore) trigger.focus();
  }
  function toggle() {
    if (menu) {
      close();
      return;
    }
    const title = t('preset.global');
    menu = el('div', 'menu', el('div', 'menu-title', title));
    menu.role = 'menu';
    menu.setAttribute('aria-label', title);
    trigger.setAttribute('aria-expanded', 'true');
    const tips = {
      review: t('reviewRequired'),
      sandbox: t('sandboxHint'),
      workspace: t('workspaceHint'),
      turbo: t('turboHint'),
    };
    for (const key of Object.keys(modes)) {
      const line = el('div', 'choice flex', modes[key]);
      const b = button(
        el('div', '', line, hint(tips[key])),
        () => {
          close();
          return choose(key);
        },
        '',
        key,
      );
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(p.mode === key));
      if (p.mode === key) b.append(icon('check'));
      menu.append(b);
    }
    if (p.reason) menu.append(el('div', 'menu-note warn', t.message(p.reason)));
    menu.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      const items = [...menu.querySelectorAll('button')],
        active = document.activeElement.closest('button'),
        i = items.indexOf(active);
      if (e.key === 'Enter' && active !== document.activeElement) {
        e.preventDefault();
        active?.click();
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        items[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        ].focus();
      }
    };
    root.append(menu);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    menu.querySelector('[aria-checked=true]')?.focus();
  }
  trigger.onkeydown = (e) => {
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      toggle();
    }
  };
  return close;
}

export const badge = (s) => pill(t.value('status', s), s);
export const dateTime = (value) => new Date(value).toLocaleString(t.locale);
export const time = (value) => new Date(value).toLocaleTimeString(t.locale);
export function reviewTitle(r) {
  if (r.kind === 'read') return t.value('reader', r.title);
  if (r.kind === 'git') return 'Git · ' + t.value('action', r.title.split(' · ')[1]);
  if (r.kind === 'browser') return t('qa') + ' · ' + r.title.split(' · ')[1];
  if (r.kind === 'worktree') return t('worktreeTitle');
  if (r.restoreId) return t('restoreTitle', { id: r.restoreId });
  if (r.importPath) return t('importTitle', { path: r.importPath });
  return r.title;
}
export function diff(text) {
  const parts = text.split(/(?=^Index: |^diff --git |^={20,}$)/m);
  const result = stack();
  for (const part of parts) {
    const block = el('div', 'diff');
    let left = 0,
      right = 0;
    for (const line of part.split('\n')) {
      const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (h) {
        left = +h[1];
        right = +h[2];
      }
      const added = line.startsWith('+') && !line.startsWith('+++ '),
        removed = line.startsWith('-') && !line.startsWith('--- '),
        both = line.startsWith(' ');
      block.append(
        el(
          'div',
          added ? 'plus' : removed ? 'minus' : '',
          el('span', '', left && (removed || both) ? left++ : ''),
          el('span', '', right && (added || both) ? right++ : ''),
          el('span', '', line || ' '),
        ),
      );
    }
    result.append(group(part.match(/^(?:Index: |\+\+\+ )(.+)$/m)?.[1] || t('diff'), block, true));
  }
  return result;
}
