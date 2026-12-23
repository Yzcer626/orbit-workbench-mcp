import path from 'node:path';
import { ensure, load, save } from '../common.mjs';
import { supportedLocale } from '../../shared/i18n/index.js';

// Local UI preference only; never part of the workspace or a remote MCP tool.
const file = (storage) => path.join(storage, 'preferences.json');
export function preferredLocale(storage) {
  try {
    const locale = load(file(storage), null)?.locale;
    return supportedLocale(locale) ? locale : null;
  } catch {
    return null;
  }
}
export function saveLocale(storage, locale) {
  ensure(supportedLocale(locale), 'Unsupported language');
  save(file(storage), { locale });
}
