import { t } from './shared.js';

const fragment = location.hash.slice(1);
if (fragment) history.replaceState(null, '', location.pathname);
let key = fragment || sessionStorage.getItem('orbit');
if (fragment.startsWith('open=')) {
  key = null;
  try {
    const res = await fetch('/console/session', {
      method: 'POST',
      headers: { 'x-orbit-ticket': fragment.slice(5) },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) key = (await res.json()).key;
  } catch {
    /* Normal offline message below. */
  }
}
if (key) sessionStorage.setItem('orbit', key);

function apiTimeoutMs() {
  const raw = Number(localStorage.getItem('apiTimeoutSec'));
  const sec = Number.isFinite(raw) && raw >= 15 && raw <= 300 ? Math.round(raw) : 60;
  return sec * 1000;
}

async function api(path, data, locale, projectId) {
  const res = await fetch('/api/' + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      'x-orbit-admin': key || '',
      'Content-Type': 'application/json',
      'x-orbit-locale': locale || t.locale,
      ...(projectId && path !== 'state' && { 'x-orbit-project': projectId }),
    },
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(apiTimeoutMs()),
  });
  if (res.status === 401) throw new Error(t('reopenConsole'));
  const raw = await res.text();
  let result = null;
  if (raw) {
    try {
      result = JSON.parse(raw);
    } catch {
      result = null;
    }
  }
  if (!res.ok) throw new Error(result?.error || res.statusText || `HTTP ${res.status}`);
  if (result === null) throw new Error('Invalid server response');
  return result;
}

async function browseFolder(initial, signal) {
  const timeout = AbortSignal.timeout(300000);
  const res = await fetch('/api/folders/pick', {
    method: 'POST',
    headers: {
      'x-orbit-admin': key || '',
      'Content-Type': 'application/json',
      'x-orbit-locale': t.locale,
    },
    body: JSON.stringify(initial ? { initial } : {}),
    redirect: 'error',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (res.status === 401) throw new Error(t('reopenConsole'));
  const raw = await res.text();
  let result = null;
  if (raw) {
    try {
      result = JSON.parse(raw);
    } catch {
      result = null;
    }
  }
  if (!res.ok) throw new Error(result?.error || res.statusText || `HTTP ${res.status}`);
  if (result === null) throw new Error('Invalid server response');
  return result;
}

async function switchWorkspace(input) {
  const result = await api('workspaces', input, t.locale, input.source);
  if (result.projectId !== input.projectId) throw Error(t('reopenConsole'));
}

export const platform = {
  api,
  browseFolder,
  switchWorkspace,
  tabs: sessionStorage,
  preferences: localStorage,
};
