#!/usr/bin/env node
/**
 * Generates src/client/themes.generated.css — the colour-token layer behind the
 * user-selectable themes (Bộ giao diện).
 *
 * Token model (after elayadesign/ai-design-skills "Core Colors → Color System"):
 *   Layer 1 — core palettes per preset:  --nnc-primary-*, --nnc-secondary-*,
 *             --nnc-highlight-*, --nnc-gray-* (+ semantic emerald/rose/teal/orange)
 *   Layer 2 — the Tailwind role colours every component already uses
 *             (indigo = primary action, violet = secondary, amber = highlight,
 *             slate = surfaces/text) are aliased to the core palettes, with a
 *             Dark mode (reference) and a Light mode (mirrored shades).
 *
 * Components keep their Tailwind classes; switching theme only swaps variables
 * on <html data-theme="…" data-mode="dark|light">.
 *
 * Run: node scripts/generate-themes.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const themeCssPath = path.join(path.dirname(require.resolve('tailwindcss/package.json')), 'theme.css');
const themeCss = readFileSync(themeCssPath, 'utf8');

export const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];

// Custom hand-tuned palettes (Tailwind has no sage/olive/coral).
const L_STEPS = [97.5, 94, 88, 80, 70, 60, 51, 44, 37, 30, 22];
const C_CURVE = [0.15, 0.3, 0.5, 0.75, 0.95, 1, 0.95, 0.85, 0.7, 0.55, 0.4];
function customPalette(hue, chroma) {
  const out = {};
  STEPS.forEach((step, i) => {
    out[step] = `oklch(${L_STEPS[i]}% ${(chroma * C_CURVE[i]).toFixed(3)} ${hue})`;
  });
  return out;
}
const CUSTOM = {
  sage: customPalette(150, 0.08),
  olive: customPalette(122, 0.085),
  coral: customPalette(27, 0.16),
  'sage-gray': customPalette(150, 0.03),
};

export function palette(name) {
  if (CUSTOM[name]) return CUSTOM[name];
  const out = {};
  for (const step of STEPS) {
    const m = themeCss.match(new RegExp(`--color-${name}-${step}:\\s*([^;]+);`));
    if (!m) throw new Error(`Tailwind colour ${name}-${step} not found`);
    out[step] = m[1].trim();
  }
  return out;
}

// --- OKLCH → sRGB, for WCAG contrast checks -------------------------------
export function oklchToRgb(value) {
  if (value === WHITE || value === '#ffffff') return [1, 1, 1];
  const m = value.match(/oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+|none)/);
  if (!m) throw new Error(`Cannot parse ${value}`);
  const L = Number(m[1]) / 100;
  const C = Number(m[2]);
  const h = m[3] === 'none' ? 0 : (Number(m[3]) * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const mm = m_ ** 3;
  const s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s,
  ];
  return lin.map((c) => Math.min(1, Math.max(0, c)));
}
export function luminance(value) {
  const [r, g, b] = oklchToRgb(value);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
export function toHex(value) {
  const enc = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return (
    '#' +
    oklchToRgb(value)
      .map((c) => Math.round(enc(c) * 255).toString(16).padStart(2, '0'))
      .join('')
  );
}

export const WHITE = 'oklch(100% 0 0)';

/**
 * Shift a palette darker by `shift` steps so that action fills (…-500/600 with
 * white text) reach WCAG AA (>= 4.5:1 on both 500 and 600). Rule from the
 * design skill: darken the Action shade, never the text.
 */
export function shifted(pal, shift) {
  if (!shift) return pal;
  const out = {};
  STEPS.forEach((step, i) => {
    out[step] = pal[STEPS[Math.min(STEPS.length - 1, i + shift)]];
  });
  return out;
}
export function autoShift(pal) {
  for (let shift = 0; shift <= 3; shift += 1) {
    const p = shifted(pal, shift);
    if (contrast(p[600], WHITE) >= 4.5 && contrast(p[500], WHITE) >= 4.5) return shift;
  }
  return 3;
}

// --- Presets ---------------------------------------------------------------
export const PRESETS = [
  { id: 'vinyl', primary: 'indigo', secondary: 'violet', highlight: 'amber', gray: 'slate' },
  { id: 'ocean', primary: 'sky', secondary: 'cyan', highlight: 'amber', gray: 'slate' },
  { id: 'sunset', primary: 'orange', secondary: 'rose', highlight: 'yellow', gray: 'stone' },
  { id: 'neon', primary: 'fuchsia', secondary: 'pink', highlight: 'cyan', gray: 'zinc' },
  { id: 'forest', primary: 'teal', secondary: 'emerald', highlight: 'amber', gray: 'stone' },
  // Flat, single-accent theme that follows the skill's surface rules literally
  // (neutral #171717-ish backgrounds, no gradients, no ambient glows).
  { id: 'minimal', primary: 'blue', secondary: 'blue', highlight: 'blue', gray: 'neutral' },
  // Interactive themes: colours here, the cursor-reactive layer is ThemeFx.tsx.
  { id: 'aurora', primary: 'violet', secondary: 'teal', highlight: 'lime', gray: 'slate' },
  { id: 'smoke', primary: 'purple', secondary: 'blue', highlight: 'pink', gray: 'zinc' },
  { id: 'water', primary: 'cyan', secondary: 'blue', highlight: 'teal', gray: 'slate' },
  { id: 'stars', primary: 'blue', secondary: 'indigo', highlight: 'yellow', gray: 'neutral' },
  { id: 'stage', primary: 'red', secondary: 'orange', highlight: 'amber', gray: 'zinc' },
  // "Một Nhành Hoa" — chill couple theme: sage window light, olive leaves,
  // a coral flower, cream paper. Best in light mode.
  {
    id: 'couple',
    primary: 'sage',
    secondary: 'olive',
    highlight: 'coral',
    gray: 'sage-gray',
    light: { 950: 'oklch(88.5% 0.05 150)', 900: 'oklch(98.6% 0.013 95)', 800: 'oklch(92.5% 0.03 140)' },
    dark: { 950: 'oklch(21% 0.025 150)', 900: 'oklch(26% 0.03 150)' },
  },
];

const ROLE_TO_TAILWIND = { primary: 'indigo', secondary: 'violet', highlight: 'amber' };
const SEMANTIC = ['emerald', 'rose', 'teal', 'orange'];
// Light mode mirror for chromatic text/tint shades (50–400 are "light on dark").
const LIGHT_MIRROR = { 50: 950, 100: 900, 200: 800, 300: 700, 400: 600 };
// Light mode surfaces/text for the gray role (slate-* in components).
const LIGHT_GRAY = {
  950: 100, // page background
  900: 'white', // panels / cards
  800: 200, // secondary surfaces, borders
  700: 300,
  600: 400,
  500: 500,
  400: 600, // secondary text (≥ 4.5:1 on white)
  300: 700,
  200: 800,
  100: 900, // primary text
  50: 950,
};

export function generateThemesCss() {
  const lines = [];
  const emit = (s = '') => lines.push(s);
  const report = [];

  emit('/* AUTO-GENERATED by scripts/generate-themes.mjs — do not edit by hand. */');
  emit();

  // Semantic palettes are needed as stable copies for the light-mode mirror.
  emit(':root {');
  for (const fam of SEMANTIC) {
    const p = palette(fam);
    for (const step of STEPS) emit(`  --nnc-${fam}-${step}: ${p[step]};`);
  }
  emit('}');
  emit();

  for (const preset of PRESETS) {
    const selector =
      preset.id === 'vinyl' ? ':root, :root[data-theme="vinyl"]' : `:root[data-theme="${preset.id}"]`;
    emit(`${selector} {`);
    for (const role of ['primary', 'secondary', 'highlight']) {
      const base = palette(preset[role]);
      const shift = role === 'highlight' ? 0 : autoShift(base);
      const p = shifted(base, shift);
      if (role === 'primary') {
        report.push(
          `${preset.id.padEnd(8)} primary=${preset[role]}${shift ? `(+${shift})` : ''} ` +
            `white/500=${contrast(p[500], WHITE).toFixed(2)} white/600=${contrast(p[600], WHITE).toFixed(2)} meta=${toHex(p[500])}`
        );
        preset.metaColor = toHex(p[500]);
      }
      for (const step of STEPS) emit(`  --nnc-${role}-${step}: ${p[step]};`);
    }
    const g = palette(preset.gray);
    for (const step of STEPS) emit(`  --nnc-gray-${step}: ${g[step]};`);
    preset.darkBg = toHex(g[950]);
    preset.lightBg = toHex(g[100]);
    emit('}');
    emit();
  }

  // Dark mode (reference mapping): Tailwind role colours → core palettes.
  emit(':root {');
  for (const [role, tw] of Object.entries(ROLE_TO_TAILWIND)) {
    for (const step of STEPS) emit(`  --color-${tw}-${step}: var(--nnc-${role}-${step});`);
  }
  for (const step of STEPS) emit(`  --color-slate-${step}: var(--nnc-gray-${step});`);
  emit('}');
  emit();

  // Light mode: mirror shades, then contrast is verified below.
  emit(':root[data-mode="light"] {');
  emit('  color-scheme: light;');
  for (const [role, tw] of Object.entries(ROLE_TO_TAILWIND)) {
    for (const [from, to] of Object.entries(LIGHT_MIRROR)) {
      emit(`  --color-${tw}-${from}: var(--nnc-${role}-${to});`);
    }
  }
  for (const fam of SEMANTIC) {
    for (const [from, to] of Object.entries(LIGHT_MIRROR)) {
      emit(`  --color-${fam}-${from}: var(--nnc-${fam}-${to});`);
    }
  }
  for (const [from, to] of Object.entries(LIGHT_GRAY)) {
    emit(`  --color-slate-${from}: ${to === 'white' ? '#ffffff' : `var(--nnc-gray-${to})`};`);
  }
  // "text-white" headings become the strongest text colour in light mode.
  emit('  --color-white: var(--nnc-gray-950);');
  emit('}');

  // Per-preset surface overrides (e.g. sage page + cream paper for "couple").
  for (const preset of PRESETS) {
    for (const mode of ['dark', 'light']) {
      if (!preset[mode]) continue;
      emit();
      emit(`:root[data-theme="${preset.id}"]${mode === 'light' ? '[data-mode="light"]' : ':not([data-mode="light"])'} {`);
      for (const [step, value] of Object.entries(preset[mode])) emit(`  --color-slate-${step}: ${value};`);
      emit('}');
      if (mode === 'light') preset.lightBg = toHex(preset.light[950]);
      else preset.darkBg = toHex(preset.dark[950]);
    }
  }

  // Light-mode contrast sanity check: secondary text and mirrored accents on white.
  for (const preset of PRESETS) {
    const g = palette(preset.gray);
    const p = shifted(palette(preset.primary), autoShift(palette(preset.primary)));
    const h = palette(preset.highlight);
    report.push(
      `${preset.id.padEnd(8)} light: gray600/white=${contrast(g[600], WHITE).toFixed(2)} ` +
        `primary700/white=${contrast(p[700], WHITE).toFixed(2)} highlight700/white=${contrast(h[700], WHITE).toFixed(2)}`
    );
  }

  const meta = Object.fromEntries(
    PRESETS.map((p) => [p.id, { meta: p.metaColor, darkBg: p.darkBg, lightBg: p.lightBg }])
  );

  return { css: lines.join('\n') + '\n', report, meta };
}

const isMainModule =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const outPath = path.join(root, 'src/client/themes.generated.css');
  const { css, report, meta } = generateThemesCss();
  writeFileSync(outPath, css);
  console.log(`[themes] wrote ${path.relative(root, outPath)}`);
  console.log(report.join('\n'));
  console.log(JSON.stringify(meta));
}
