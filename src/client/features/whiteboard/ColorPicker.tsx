import { useState, useEffect, useRef } from 'react';
import { isValidWhiteboardColor } from '../../../shared/whiteboardEngine.js';
import { t } from '../../i18n/index.js';

export const colors = [
  '#f8fafc',
  '#fbbf24',
  '#38bdf8',
  '#34d399',
  '#f43f5e',
  '#a78bfa',
  '#fb923c',
  '#0f172a',
  '#ef4444',
  '#ec4899',
  '#22c55e',
  '#3b82f6',
];
const names = [
  'Trắng sáng',
  'Vàng',
  'Xanh dương',
  'Xanh ngọc',
  'Đỏ hồng',
  'Tím',
  'Cam',
  'Đen mực',
  'Đỏ tươi',
  'Hồng',
  'Xanh lá',
  'Xanh lam',
];
const storageKey = 'nnc_wb_recent_colors';

function normalize(value: string) {
  const hex = value.trim().replace(/^#/, '').toLowerCase();
  if (!/^(?:[a-f0-9]{3}|[a-f0-9]{6})$/.test(hex)) return;
  const result = '#' + (hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex);
  return isValidWhiteboardColor(result) ? result : undefined;
}

function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved))
      return [
        ...new Set(
          saved
            .filter((c): c is string => typeof c === 'string')
            .map(normalize)
            .filter((c): c is string => !!c && !colors.includes(c)),
        ),
      ].slice(0, 8);
  } catch {
    /* Storage may be unavailable. */
  }
  return [];
}

export function useRecentColors() {
  const [recent, setRecent] = useState(readRecent);
  function remember(hex: string) {
    if (colors.includes(hex) || recent[0] === hex) return;
    const next = [hex, ...recent.filter((c) => c !== hex)].slice(0, 8);
    setRecent(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Keep session colors. */
    }
  }
  return { recent, remember };
}

export function ColorPicker({
  color,
  recent,
  pick,
  remember,
  dismiss,
  trigger,
}: {
  color: string;
  recent: string[];
  pick: (hex: string) => void;
  remember: (hex: string) => void;
  dismiss: () => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
}) {
  const [draft, setDraft] = useState(color);
  // Browsers send many input previews but only one native change on commit.
  const native = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = native.current!;
    const commit = () => remember(input.value);
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [remember]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    function outside(e: Event) {
      if (
        !panel.current?.contains(e.target as Node) &&
        !trigger.current?.contains(e.target as Node)
      )
        dismiss();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('click', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('click', outside, true);
    };
  }, [dismiss, trigger]);

  function select(hex: string) {
    pick(hex);
    setDraft(hex);
    remember(hex);
  }
  function apply() {
    const hex = normalize(draft);
    if (hex) select(hex);
  }
  function swatches(list: string[], prefix: string) {
    return (
      <div className="wb-palette">
        {list.map((hex, i) => {
          const label = prefix === 'recent' ? hex : t(names[i]) + ' (' + hex + ')';
          return (
            <button
              key={hex}
              className="wb-swatch"
              data-testid={'whiteboard-' + prefix + '-color-' + i}
              aria-label={label}
              title={label}
              aria-pressed={hex === color}
              onClick={() => select(hex)}
            >
              <i style={{ background: hex }} />
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div
      className="wb-picker"
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-label={t('Chọn màu bút vẽ')}
      data-testid="whiteboard-color-popover"
    >
      <strong>{t('Bảng màu nhanh')}</strong>
      {swatches(colors, 'popover')}
      <div className="wb-custom">
        <input
          ref={native}
          type="color"
          data-testid="whiteboard-custom-color-input"
          aria-label={t('Bảng chọn màu tuỳ ý')}
          value={color}
          onChange={(e) => {
            const hex = e.currentTarget.value;
            pick(hex);
            setDraft(hex);
          }}
          onBlur={(e) => remember(e.currentTarget.value)}
        />
        <input
          type="text"
          data-testid="whiteboard-custom-hex-input"
          aria-label={t('Mã màu HEX')}
          maxLength={7}
          placeholder="#RRGGBB"
          value={draft}
          spellCheck={false}
          aria-invalid={!normalize(draft)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') apply();
          }}
        />
        <button
          className="wb-primary"
          disabled={!normalize(draft)}
          data-testid="whiteboard-custom-color-apply-btn"
          onClick={apply}
        >
          {t('Chọn màu')}
        </button>
      </div>
      {recent.length > 0 && (
        <>
          <strong>{t('Màu gần đây')}</strong>
          {swatches(recent, 'recent')}
        </>
      )}
    </div>
  );
}
