/**
 * Tiny i18n layer. The Vietnamese source text is the key: `t('Rời phòng')` returns
 * the English entry when English is on, and falls back to the Vietnamese text for
 * anything not translated yet, so the UI never shows an empty label.
 *
 * Placeholders use `{name}`: t('Vào phòng {code}', { code }).
 */
import { useSyncExternalStore } from 'react';
import { EN } from './en';

export type Lang = 'vi' | 'en';
export const LANGS: { id: Lang; label: string; name: string }[] = [
  { id: 'vi', label: 'VI', name: 'Tiếng Việt' },
  { id: 'en', label: 'EN', name: 'English' },
];
export const LANG_STORAGE_KEY = 'nnc_lang';
export const DEFAULT_LANG: Lang = 'vi';

export function isLang(v: unknown): v is Lang {
  return v === 'vi' || v === 'en';
}

function readStoredLang(): Lang {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(LANG_STORAGE_KEY) : null;
    return isLang(v) ? v : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

let current: Lang = readStoredLang();
const listeners = new Set<() => void>();

function applyDocumentLang(lang: Lang): void {
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}
applyDocumentLang(current);

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (!isLang(lang) || lang === current) return;
  current = lang;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // private mode: keep it for this visit only
  }
  applyDocumentLang(lang);
  for (const l of listeners) l();
}

export function subscribeLang(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper. */
export function resetLangForTests(lang: Lang = DEFAULT_LANG): void {
  current = lang;
  applyDocumentLang(lang);
  for (const l of listeners) l();
}

function interpolate(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

const PATTERNS: [RegExp, string][] = Object.entries(EN)
  .filter(([vi]) => /\{\w+\}/.test(vi))
  .map(([vi, en]) => {
    const names: string[] = [];
    const src = vi
      .split(/(\{\w+\})/)
      .map((part) => {
        const m = /^\{(\w+)\}$/.exec(part);
        if (m) {
          names.push(m[1]);
          return '(.+?)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('');
    return [new RegExp(`^${src}$`), en.replace(/\{(\w+)\}/g, (_, k: string) => `{${names.indexOf(k)}}`)];
  });

/**
 * Translate a Vietnamese UI string. Also accepts already-formatted messages
 * (e.g. errors from the server) and matches them against `{placeholder}` entries.
 */
export function t(vi: string, vars?: Record<string, string | number>): string {
  if (current === 'vi' || !vi) return interpolate(vi, vars);
  const direct = EN[vi];
  if (direct !== undefined) return interpolate(direct, vars);
  if (!vars) {
    for (const [re, en] of PATTERNS) {
      const m = re.exec(vi);
      if (m) return en.replace(/\{(\d+)\}/g, (_, i: string) => m[Number(i) + 1] ?? '');
    }
  }
  return interpolate(vi, vars);
}

/** Re-renders the component when the language changes; returns `t`. */
export function useT(): typeof t {
  useSyncExternalStore(subscribeLang, getLang, getLang);
  return t;
}

export function useLang(): [Lang, (lang: Lang) => void] {
  const lang = useSyncExternalStore(subscribeLang, getLang, getLang);
  return [lang, setLang];
}
