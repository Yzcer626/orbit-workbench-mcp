import { en } from './locales/en.js';
import { zhCN } from './locales/zh-CN.js';

const dictionaries = { 'zh-CN': zhCN, en };
export const supportedLocale = (locale) =>
  typeof locale === 'string' && Object.hasOwn(dictionaries, locale);

// Internal errors, policy decisions and existing audit records use English protocol text.
// Translate only known messages, never arbitrary history, user-provided titles or process output.
const messages = new Map(
  Object.entries(en)
    .filter(([key]) => /^(error|reason)\./.test(key))
    .map(([key, text]) => [text, key]),
);
const parameterized = [];
for (const [text, key] of messages) {
  const match = text.match(/^(.+?)\{(\w+)\}(.*)$/s);
  if (match) parameterized.push({ key, prefix: match[1], param: match[2], suffix: match[3] });
}
const legacyReasons = new Map([
  ['Read only', 'reason.readOnly'],
  ['Sandbox unavailable or lost', 'reason.sandboxLost'],
  ['Project trust required', 'reason.noTrust'],
  ['New or modified preset', 'reason.changed'],
]);
const recipes = ['recipe.demoTest', 'recipe.preview', 'recipe.install'];

export function translator(locale) {
  const lang = supportedLocale(locale) ? locale : 'zh-CN';
  const dict = dictionaries[lang];
  function t(key, params) {
    const value = Object.hasOwn(dict, key) ? dict[key] : Object.hasOwn(en, key) ? en[key] : key;
    return params
      ? value.replace(/\{(\w+)\}/g, (match, name) => (Object.hasOwn(params, name) ? params[name] : match))
      : value;
  }
  t.locale = lang;
  t.value = (group, code) => {
    const key = `${group}.${code}`;
    return Object.hasOwn(dict, key) ? dict[key] : code;
  };
  t.session = (id) => (id === 'console' ? t('console') : id === 'stdio' ? t('localStdio') : id);
  t.sessionLabel = (s) =>
    ['console', 'stdio'].includes(s.id)
      ? t.session(s.id)
      : s.label === 'Local MCP'
        ? t('localMcp')
        : s.label;
  t.description = (text) => {
    const key = recipes.find((key) => en[key] === text || zhCN[key] === text);
    return key ? t(key) : text;
  };
  t.message = (text) => {
    if (!text || typeof text !== 'string') return text;
    const key = messages.get(text);
    if (key) return t(key);
    const rule = /^(DENY|ALLOW|ASK) · ([\w.-]+) \/ (.*)$/s.exec(text);
    if (rule) return `${t.value('effect', rule[1].toLowerCase())} · ${rule[2]} / ${t.message(rule[3])}`;
    const legacy = legacyReasons.get(text.split(' · ')[0]);
    if (legacy) return t(legacy);
    const verification = /^([\w.-]+): (\w+)(?: · exit (-?\d+))?$/.exec(text);
    if (verification && Object.hasOwn(dict, 'status.' + verification[2]))
      return `${verification[1]}: ${t.value('status', verification[2])}${verification[3] ? ' · ' + t('exitCode') + ' ' + verification[3] : ''}`;
    if (/^\w+: (ENOENT|ENOTDIR)$/.test(text)) return `${t('error.noFile')} (${text})`;
    if (/^\w+: (EPERM|EACCES)$/.test(text)) return `${t('error.access')} (${text})`;
    const step = /^Step (denied|expired|cancelled|stopped)$/.exec(text);
    if (step) return t('stepResult', { status: t.value('status', step[1]) });
    for (const { key, prefix, param, suffix } of parameterized) {
      if (text.startsWith(prefix) && text.endsWith(suffix)) {
        return t(key, { [param]: text.slice(prefix.length, text.length - suffix.length) });
      }
    }
    return text;
  };
  t.transcript = (m) => {
    if (m.role !== 'summary') return m.text;
    const match =
      /^(TOOL_RESULT|RUN_COMMAND|VIEW_FILE|ARTIFACT|GENERIC)(?: (DONE|ERROR|FAILED))?(?: exit (-?\d+))?(.*)$/s.exec(
        m.text,
      );
    if (!match) return m.text;
    return (
      [
        t.value('summary', match[1]),
        t.value('summary', match[2]),
        match[3] && `${t('exitCode')} ${match[3]}`,
      ]
        .filter(Boolean)
        .join(' · ') + match[4]
    );
  };
  // Map schema-owned labels only. Values such as command names, arguments, file names,
  // branch names, selectors and notes must stay verbatim for an accurate review.
  t.details = function details(data, field) {
    if (Array.isArray(data)) return data.map((item) => details(item, field));
    if (data && typeof data === 'object') {
      const keyGroup =
        field === 'sourceDirectories' ? 'host' : ['dependencies', 'ports'].includes(field) ? null : 'field';
      return Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          keyGroup ? t.value(keyGroup, key) : key,
          details(value, field === 'ports' ? 'port' : key),
        ]),
      );
    }
    if (data === undefined) return undefined;
    if (data === null) return '—';
    if (typeof data === 'boolean') return t(data ? 'yes' : 'no');
    if (typeof data !== 'string') return data;
    switch (field) {
      case 'reason':
      case 'failure':
      case 'verificationError':
        return t.message(data);
      case 'console':
        return data === en['error.redirect'] || data === en['error.unreachable'] ? t.message(data) : data;
      case 'warning':
        if (data.startsWith('Conversation only')) return t('baseline.noGit');
        if (data.startsWith('Current HEAD')) return t('baseline.git');
        return data;
      case 'mode':
        return t.value('mode', t.value('diagnostic', data));
      case 'source':
        return t.value('scope', data);
      case 'description':
        return t.description(data);
      case 'verification':
        return t.value('status', data);
      case 'action':
      case 'kind':
      case 'status':
        return t.value(field, data);
      case 'port':
      case 'sandbox':
      case 'metadata':
      case 'browser':
        return t.value('diagnostic', data);
      default:
        return data;
    }
  };
  return t;
}
