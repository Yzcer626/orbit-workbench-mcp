import path from 'node:path';
import { ensure, load, save } from '../common.mjs';
import { supportedLocale } from '../../shared/i18n/index.js';

// Local UI preference only; never part of the workspace or a remote MCP tool.
const file = (storage) => path.join(storage, 'preferences.json');
const PREF_KEYS = new Set(['locale', 'memoryInject', 'memoryAutoWrite', 'compressSavedConversations']);
export function loadPreferences(storage) {
  try {
    const raw = load(file(storage), null);
    return {
      locale: supportedLocale(raw?.locale) ? raw.locale : null,
      memoryInject: raw?.memoryInject === true,
      memoryAutoWrite: raw?.memoryAutoWrite === true,
      compressSavedConversations: raw?.compressSavedConversations === true,
    };
  } catch {
    return {
      locale: null,
      memoryInject: false,
      memoryAutoWrite: false,
      compressSavedConversations: false,
    };
  }
}
export function savePreferences(storage, patch) {
  ensure(patch && typeof patch === 'object' && !Array.isArray(patch), 'Invalid preferences');
  const keys = Object.keys(patch);
  ensure(keys.length > 0 && keys.every((k) => PREF_KEYS.has(k)), 'Invalid preferences');
  const current = loadPreferences(storage);
  const next = { ...current };
  if ('locale' in patch) {
    ensure(supportedLocale(patch.locale), 'Unsupported language');
    next.locale = patch.locale;
  }
  for (const flag of ['memoryInject', 'memoryAutoWrite', 'compressSavedConversations']) {
    if (flag in patch) {
      ensure(typeof patch[flag] === 'boolean', 'Invalid preferences');
      next[flag] = patch[flag];
    }
  }
  save(file(storage), next);
  return next;
}
export function preferredLocale(storage) {
  return loadPreferences(storage).locale;
}
export function saveLocale(storage, locale) {
  savePreferences(storage, { locale });
}
