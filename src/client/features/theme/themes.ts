/**
 * User-selectable looks ("Bộ giao diện"). Colours live in
 * src/client/themes.generated.css (scripts/generate-themes.mjs); this file only
 * describes the presets for the picker and applies the choice to <html>.
 */

export type ThemeId =
  | 'vinyl'
  | 'ocean'
  | 'sunset'
  | 'neon'
  | 'forest'
  | 'minimal'
  | 'couple'
  | 'aurora'
  | 'smoke'
  | 'water'
  | 'stars'
  | 'stage';
/** Cursor/touch-reactive background drawn by ThemeFx. */
export type ThemeFxKind = 'aurora' | 'smoke' | 'water' | 'stars' | 'stage';
export type ThemeModePreference = 'dark' | 'light' | 'system';
export type ResolvedThemeMode = 'dark' | 'light';

export interface ThemePreset {
  id: ThemeId;
  name: string;
  description: string;
  /** Swatches shown in the picker: [primary, secondary, highlight]. */
  swatches: [string, string, string];
  /** Browser / PWA chrome colour per mode (page background). */
  chrome: Record<ResolvedThemeMode, string>;
  /** Mode the preset was designed for; applied when the user picks it on "system". */
  suggestedMode?: ResolvedThemeMode;
  /** Extra web font the preset needs (loaded lazily). */
  fontHref?: string;
  /** Set on "interactive" presets: the effect that follows the pointer. */
  fx?: ThemeFxKind;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'vinyl',
    name: 'Vinyl Lounge',
    description: 'Tím chàm & vàng hổ phách — mặc định',
    swatches: ['#615fff', '#8e51ff', '#fe9a00'],
    chrome: { dark: '#020618', light: '#f1f5f9' },
  },
  {
    id: 'couple',
    name: 'Một Nhành Hoa',
    description: 'Chill cho cặp đôi — xanh sage, hoa san hô, giấy kem',
    swatches: ['#5c8e67', '#78884d', '#ce5249'],
    chrome: { dark: '#101c12', light: '#c3e3c8' },
    suggestedMode: 'light',
    fontHref:
      'https://fonts.googleapis.com/css2?family=Dancing+Script:wght@700&subset=vietnamese&display=swap',
  },
  {
    id: 'ocean',
    name: 'Đại Dương',
    description: 'Xanh biển & ngọc lam, mát mắt',
    swatches: ['#0084d1', '#00b8db', '#fe9a00'],
    chrome: { dark: '#020618', light: '#f1f5f9' },
  },
  {
    id: 'sunset',
    name: 'Hoàng Hôn',
    description: 'Cam đất & hồng, ấm áp',
    swatches: ['#f54900', '#ff2056', '#f0b100'],
    chrome: { dark: '#0c0a09', light: '#f5f5f4' },
  },
  {
    id: 'neon',
    name: 'Neon Synth',
    description: 'Hồng tím neon kiểu synthwave',
    swatches: ['#e12afb', '#f6339a', '#00b8db'],
    chrome: { dark: '#09090b', light: '#f4f4f5' },
  },
  {
    id: 'forest',
    name: 'Rừng Thông',
    description: 'Xanh ngọc rừng & vàng nắng',
    swatches: ['#009689', '#00bc7d', '#fe9a00'],
    chrome: { dark: '#0c0a09', light: '#f5f5f4' },
  },
  {
    id: 'minimal',
    name: 'Tối Giản',
    description: 'Phẳng, một màu nhấn, không hiệu ứng',
    swatches: ['#2b7fff', '#2b7fff', '#a1a1a1'],
    chrome: { dark: '#0a0a0a', light: '#f5f5f5' },
  },
  {
    id: 'aurora',
    name: 'Cực Quang',
    description: 'Dải sáng cực quang lượn theo con trỏ',
    swatches: ['#8e51ff', '#00bba7', '#7ccf00'],
    chrome: { dark: '#020618', light: '#f1f5f9' },
    suggestedMode: 'dark',
    fx: 'aurora',
  },
  {
    id: 'smoke',
    name: 'Khói Màu',
    description: 'Vệt khói màu loang theo tốc độ rê chuột',
    swatches: ['#ad46ff', '#2b7fff', '#f6339a'],
    chrome: { dark: '#09090b', light: '#f4f4f5' },
    suggestedMode: 'dark',
    fx: 'smoke',
  },
  {
    id: 'water',
    name: 'Mặt Nước',
    description: 'Gợn sóng lan ra nơi bạn chạm vào',
    swatches: ['#00b8db', '#2b7fff', '#00bba7'],
    chrome: { dark: '#020618', light: '#f1f5f9' },
    suggestedMode: 'dark',
    fx: 'water',
  },
  {
    id: 'stars',
    name: 'Chòm Sao',
    description: 'Sao nối thành chòm và né con trỏ',
    swatches: ['#2b7fff', '#615fff', '#f0b100'],
    chrome: { dark: '#0a0a0a', light: '#f5f5f5' },
    suggestedMode: 'dark',
    fx: 'stars',
  },
  {
    id: 'stage',
    name: 'Đèn Sân Khấu',
    description: 'Đèn rọi đi theo bạn trên nền lưới chấm',
    swatches: ['#fb2c36', '#ff6900', '#fe9a00'],
    chrome: { dark: '#09090b', light: '#f4f4f5' },
    suggestedMode: 'dark',
    fx: 'stage',
  },
];

export const DEFAULT_THEME_ID: ThemeId = 'vinyl';
export const DEFAULT_MODE_PREFERENCE: ThemeModePreference = 'dark';
export const THEME_STORAGE_KEY = 'nnc_theme';
export const MODE_STORAGE_KEY = 'nnc_theme_mode';

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === 'string' && THEME_PRESETS.some((p) => p.id === value);
}

export function isModePreference(value: unknown): value is ThemeModePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

export function getThemePreset(id: ThemeId): ThemePreset {
  return THEME_PRESETS.find((p) => p.id === id) ?? THEME_PRESETS[0]!;
}

export function resolveThemeMode(
  preference: ThemeModePreference,
  systemPrefersDark: boolean
): ResolvedThemeMode {
  if (preference === 'system') return systemPrefersDark ? 'dark' : 'light';
  return preference;
}

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readStoredTheme(): { themeId: ThemeId; mode: ThemeModePreference } {
  const storage = safeStorage();
  const themeRaw = storage?.getItem(THEME_STORAGE_KEY);
  const modeRaw = storage?.getItem(MODE_STORAGE_KEY);
  return {
    themeId: isThemeId(themeRaw) ? themeRaw : DEFAULT_THEME_ID,
    mode: isModePreference(modeRaw) ? modeRaw : DEFAULT_MODE_PREFERENCE,
  };
}

export function writeStoredTheme(themeId: ThemeId, mode: ThemeModePreference): void {
  const storage = safeStorage();
  try {
    storage?.setItem(THEME_STORAGE_KEY, themeId);
    storage?.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Private mode / quota — the choice still applies for this session.
  }
}

const loadedFonts = new Set<string>();

/** Applies the theme to <html> (data attributes, color-scheme, browser chrome colour). */
export function applyTheme(
  themeId: ThemeId,
  mode: ResolvedThemeMode,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): void {
  if (!doc) return;
  const preset = getThemePreset(themeId);
  const html = doc.documentElement;
  html.dataset.theme = preset.id;
  delete html.dataset.roomLayout;
  if (preset.fx) html.dataset.fx = preset.fx;
  else delete html.dataset.fx;
  html.dataset.mode = mode;
  html.classList.toggle('dark', mode === 'dark');
  html.style.colorScheme = mode;

  const meta = doc.querySelector('meta[name="theme-color"]');
  meta?.setAttribute('content', preset.chrome[mode]);

  if (preset.fontHref) loadFont(preset.id, preset.fontHref, doc);
}

function loadFont(name: string, href: string, doc: Document): void {
  if (loadedFonts.has(href)) return;
  loadedFonts.add(href);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.nncThemeFont = name;
  doc.head.appendChild(link);
}

/** The living room brings its own colours (living-room.css), whatever theme is chosen. */
export function applyLivingRoomLook(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc) return;
  applyTheme(DEFAULT_THEME_ID, 'dark', doc);
  doc.documentElement.dataset.roomLayout = 'living';
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#12312f');
  loadFont('living-room', 'https://fonts.googleapis.com/css2?family=Lexend:wght@400;500;700&display=swap', doc);
}
