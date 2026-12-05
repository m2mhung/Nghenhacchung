import React from 'react';
import { Languages } from 'lucide-react';
import { LANGS, useLang } from './i18n';

/** Compact VI / EN segmented switch. */
export function LanguageSwitch({ className = '' }: { className?: string }) {
  const [lang, setLang] = useLang();
  return (
    <div
      role="radiogroup"
      aria-label={lang === 'en' ? 'Language' : 'Ngôn ngữ'}
      data-testid="language-switch"
      className={`inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 px-1.5 sm:min-h-[36px] ${className}`.trim()}
    >
      <Languages className="ml-1 h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
      {LANGS.map((l) => {
        const selected = l.id === lang;
        return (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={selected}
            title={l.name}
            data-testid={`lang-${l.id}`}
            onClick={() => setLang(l.id)}
            className={`inline-flex h-8 min-w-[2.25rem] cursor-pointer touch-manipulation items-center justify-center rounded-lg px-1.5 text-[11px] font-bold transition sm:h-7 ${
              selected
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            {l.label}
          </button>
        );
      })}
    </div>
  );
}
