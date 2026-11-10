import { useSyncExternalStore } from 'react';
import { Globe } from 'lucide-react';
import english from './en.json';
import './language.css';

export type Locale = 'zh-CN' | 'en';
export const storageKey = 'secondpick:ui-language:v1';
const listeners = new Set<() => void>();
const valid = (value: unknown): Locale => value === 'en' ? 'en' : 'zh-CN';
function readLanguage(): Locale {
  try { return valid(localStorage.getItem(storageKey)); } catch { return 'zh-CN'; }
}
let language: Locale = readLanguage();
function updateDocument() {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}
updateDocument();
export function getLocale() { return language; }
export function setLocale(next: Locale) {
  language = valid(next);
  try { localStorage.setItem(storageKey, language); } catch { /* Session-only preference remains usable. */ }
  updateDocument();
  listeners.forEach(listener => listener());
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== storageKey && event.key !== null) return;
  language = readLanguage(); updateDocument(); listeners.forEach(listener => listener());
});
export function useLocale() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getLocale, () => 'zh-CN' as Locale);
}

// Source-copy keys keep Chinese copy reviewable. Only UI rendering sites call
// t(); listing text, reports, prompts, form values and API payloads stay raw.
export const dictionaries = {
  'zh-CN': Object.fromEntries(Object.keys(english).map(key => [key, key])),
  en: english as Record<string, string>,
};
const templates = Object.keys(english).filter(key => key.includes('{0}') && /[\u3400-\u9fff]{2}/.test(key))
  .sort((a, b) => b.split('{')[0].length - a.split('{')[0].length)
  .map(key => ({ key, slots: [...key.matchAll(/\{(\d+)\}/g)].map(match => Number(match[1])),
    pattern: new RegExp('^' + key.split(/\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]*?)') + '$') }));
export function t(key: string, values: readonly unknown[] = []): string {
  let source = key, args = values;
  if (language === 'en' && !dictionaries.en[key] && /[\u3400-\u9fff]/.test(key)) {
    for (const template of templates) {
      const match = template.pattern.exec(key);
      if (!match) continue;
      source = template.key; const inferred: unknown[] = [];
      template.slots.forEach((slot, index) => { inferred[slot] = match[index + 1]; }); args = inferred; break;
    }
  }
  const copy = language === 'en' ? dictionaries.en[source] ?? source : source;
  return copy.replace(/\{(\d+)\}/g, (match, index: string) => Number(index) < args.length ? String(args[Number(index)] ?? '') : match);
}
export function uiText<T>(value: T): T {
  return (typeof value === 'string' ? t(value) : value) as T;
}
export function sourceText(key: string, values: readonly unknown[] = []): string {
  return key.replace(/\{(\d+)\}/g, (match, index: string) => Number(index) < values.length ? String(values[Number(index)] ?? '') : match);
}

// Late-bound presentation maps (navigation/status/column labels). Never use
// this for domain objects or request data. Reading a label reflects the locale.
const proxies = new WeakMap<object, object>();
export function ui<T extends object>(value: T): T {
  const cached = proxies.get(value);
  if (cached) return cached as T;
  const proxy = new Proxy(value, { get(target, property, receiver) {
    const item = Reflect.get(target, property, receiver);
    return typeof item === 'string' ? t(item) : item && typeof item === 'object' ? ui(item) : item;
  } });
  proxies.set(value, proxy);
  return proxy;
}

export function LanguageSelector() {
  const locale = useLocale();
  return <label className="sp-language"><Globe size={16} aria-hidden="true" />
    <select aria-label={t('界面语言')} value={locale} onChange={event => setLocale(event.target.value as Locale)}>
      <option value="zh-CN">简体中文</option><option value="en">English</option>
    </select>
  </label>;
}
