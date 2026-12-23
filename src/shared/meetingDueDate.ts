import { stripVietnameseDiacritics } from './meetingMinutesEngine.js';

const WEEKDAYS: Record<string, number> = {
  'chu nhat': 0, sunday: 0,
  'thu 2': 1, 'thu hai': 1, monday: 1,
  'thu 3': 2, 'thu ba': 2, tuesday: 2,
  'thu 4': 3, 'thu tu': 3, wednesday: 3,
  'thu 5': 4, 'thu nam': 4, thursday: 4,
  'thu 6': 5, 'thu sau': 5, friday: 5,
  'thu 7': 6, 'thu bay': 6, saturday: 6,
};
const WEEKDAY_REGEX = new RegExp(`\\b(${Object.keys(WEEKDAYS).join('|')})\\b`);
const HALF_YEAR_MS = 183 * 86_400_000;

function toIso(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`;
}

function validDate(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/** "15/12" carries no year, so take the one that puts it within half a year of `ref`. */
function nearestYear(month: number, day: number, ref: Date): Date | null {
  for (const year of [ref.getFullYear(), ref.getFullYear() + 1, ref.getFullYear() - 1]) {
    const date = validDate(year, month, day);
    if (date && Math.abs(date.getTime() - ref.getTime()) <= HALF_YEAR_MS) return date;
  }
  return null;
}

function parseExplicitDate(folded: string, ref: Date): Date | null {
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(folded);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const match = /\b(\d{1,2})(?:\s*[/-]\s*|\s+thang\s+)(\d{1,2})(?:(?:\s*[/-]\s*|\s+nam\s+)(\d{4}|\d{2}))?\b/.exec(folded);
  if (!match) return null;
  let day = Number(match[1]);
  let month = Number(match[2]);
  // English transcripts say 12/18; no month is above 12.
  if (month > 12 && day <= 12) [day, month] = [month, day];
  if (!match[3]) return nearestYear(month, day, ref);
  const year = Number(match[3]);
  return validDate(year < 100 ? 2000 + year : year, month, day);
}

export function hasExplicitDate(text: string): boolean {
  return parseExplicitDate(stripVietnameseDiacritics(text).toLowerCase(), new Date()) !== null;
}

/**
 * Turns a spoken or typed deadline into a calendar day (`YYYY-MM-DD`, local time).
 * Relative wording ("ngày mai", "thứ 6") counts from `refMs`, the moment it was said;
 * pass null when that moment is unknown and only explicit dates resolve.
 */
export function resolveDueDateIso(text: string, refMs: number | null): string | null {
  const folded = stripVietnameseDiacritics(text).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!folded) return null;
  const ref = new Date(refMs ?? Date.now());
  ref.setHours(0, 0, 0, 0);

  const explicit = parseExplicitDate(folded, ref);
  if (explicit) return toIso(explicit);
  if (refMs === null) return null;

  const inDays = (days: number) => toIso(new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + days));
  const nextPeriod = /\b(?:tuan|thang) (?:sau|toi)\b|\bnext (?:week|month)\b/.test(folded);
  // Weeks run Monday to Sunday.
  const monday = -((ref.getDay() + 6) % 7) + (nextPeriod ? 7 : 0);

  const weekday = WEEKDAY_REGEX.exec(folded);
  if (weekday) {
    const target = WEEKDAYS[weekday[1]];
    if (nextPeriod || /\btuan nay\b|\bthis week\b/.test(folded)) return inDays(monday + ((target + 6) % 7));
    return inDays((target - ref.getDay() + 7) % 7);
  }
  if (/\bngay (?:kia|mot)\b/.test(folded)) return inDays(2);
  if (/\bmai\b|\btomorrow\b/.test(folded)) return inDays(1);
  if (/\bhom nay\b|\b(?:sang|trua|chieu|toi|dem) nay\b|\btoday\b|\btonight\b|\bend of day\b/.test(folded)) return inDays(0);
  if (/\bdau tuan\b/.test(folded)) return nextPeriod ? inDays(monday) : null;
  if (/\bgiua tuan\b/.test(folded)) return inDays(monday + 2);
  if (/\btuan\b|\bweek\b/.test(folded)) return inDays(monday + 6);
  const endOfNamedMonth = /\bcuoi thang (\d{1,2})\b/.exec(folded);
  if (endOfNamedMonth) {
    const month = Number(endOfNamedMonth[1]);
    const year = ref.getFullYear() + (month < ref.getMonth() + 1 ? 1 : 0);
    return month >= 1 && month <= 12 ? toIso(new Date(year, month, 0)) : null;
  }
  if (/\bcuoi thang\b|\bthang (?:nay|sau|toi)\b|\bmonth\b/.test(folded)) {
    return toIso(new Date(ref.getFullYear(), ref.getMonth() + (nextPeriod ? 2 : 1), 0));
  }
  const dayOnly = /(?:\b(?:ngay|mung|mong) |^(?=\d{1,2}$))(\d{1,2})\b/.exec(folded);
  if (dayOnly) {
    const day = Number(dayOnly[1]);
    const date = validDate(ref.getFullYear(), ref.getMonth() + 1, day);
    if (date && date >= ref) return toIso(date);
    const next = new Date(ref.getFullYear(), ref.getMonth() + 1, day);
    return next.getDate() === day ? toIso(next) : null;
  }
  return null;
}

/** `2026-12-25` → `25/12/2026`, the form people read and type. */
export function formatIsoDateVi(iso: string): string {
  return iso.split('-').reverse().join('/');
}

/** Whole days from today to `iso`; negative once the deadline has passed. */
export function daysUntil(iso: string, nowMs = Date.now()): number {
  const [year, month, day] = iso.split('-').map(Number);
  const now = new Date(nowMs);
  return Math.round(
    (Date.UTC(year, month - 1, day) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000
  );
}
