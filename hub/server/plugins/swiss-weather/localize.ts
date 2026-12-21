export type WeatherLocale = 'zh-CN' | 'en' | 'de';

const WEEKDAYS_LONG: Record<WeatherLocale, string[]> = {
  'zh-CN': ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  de: ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'],
};

const WEEKDAYS_SHORT: Record<WeatherLocale, string[]> = {
  'zh-CN': ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  de: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
};

const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const MONTHS_DE = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];

export function normalizeLocale(raw?: string): WeatherLocale {
  if (raw === 'en' || raw === 'de' || raw === 'zh-CN') return raw;
  return 'zh-CN';
}

export function getZonedDateParts(
  date: Date,
  timezone = 'Europe/Zurich'
): { year: number; month: number; day: number; hour: number; minute: number; weekday: number; isoDate: string } {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  const wdStr = get('weekday');
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const weekday = wdMap[wdStr] ?? date.getDay();
  const isoDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, weekday, isoDate };
}

export function formatLongDate(date: Date, locale: WeatherLocale, timezone = 'Europe/Zurich'): string {
  const { year, month, day, weekday } = getZonedDateParts(date, timezone);
  if (locale === 'zh-CN') {
    return `${year}年${month}月${day}日 ${WEEKDAYS_LONG['zh-CN'][weekday]}`;
  }
  if (locale === 'de') {
    return `${WEEKDAYS_LONG.de[weekday]}, ${day}. ${MONTHS_DE[month - 1]} ${year}`;
  }
  return `${WEEKDAYS_LONG.en[weekday]}, ${MONTHS_EN[month - 1]} ${day}, ${year}`;
}

export function formatCompactDate(date: Date, locale: WeatherLocale, timezone = 'Europe/Zurich'): string {
  const { month, day, weekday } = getZonedDateParts(date, timezone);
  if (locale === 'zh-CN') {
    return `${month}月${day}日 ${WEEKDAYS_SHORT['zh-CN'][weekday]}`;
  }
  if (locale === 'de') {
    return `${WEEKDAYS_SHORT.de[weekday]} ${day}.${month}.`;
  }
  return `${WEEKDAYS_SHORT.en[weekday]}, ${MONTHS_EN[month - 1].slice(0, 3)} ${day}`;
}

export function formatDayName(dayDateStr: string, locale: WeatherLocale, isToday = false): string {
  if (isToday) {
    if (locale === 'zh-CN') return '今天';
    if (locale === 'de') return 'Heute';
    return 'Today';
  }
  const parts = dayDateStr.split('-').map(Number);
  const d = parts.length === 3 ? new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12, 0, 0)) : new Date(dayDateStr);
  const idx = d.getUTCDay();
  return WEEKDAYS_SHORT[locale][idx] ?? '---';
}
