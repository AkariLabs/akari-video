import enEditor from '../../i18n/locales/en/artifact-editor.json';
import jaEditor from '../../i18n/locales/ja/artifact-editor.json';
import enShared from '../../i18n/locales/en/web-editor.json';
import jaShared from '../../i18n/locales/ja/web-editor.json';

export const language = globalThis.navigator?.language?.startsWith('ja') ? 'ja' : 'en';
const messages = language === 'ja' ? { ...jaShared, ...jaEditor } : { ...enShared, ...enEditor };

export function t(key, values = {}) {
  return (messages[key] ?? key).replace(/\{(\w+)\}/gu, (all, name) => (name in values ? String(values[name]) : all));
}
