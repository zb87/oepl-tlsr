import { normalizeFontConfig } from '../../../shared/fonts.js';
import type { FontConfig, TextHitBox } from '../../../shared/types.js';
import {
  diffCalendarDays,
  getZonedDateParts,
  parseStrictIsoDate,
  type CalendarDateParts,
} from '../../utils/datetime.js';
import {
  PIXEL_FONT_12,
  escapeXml,
  hasCjkChars,
  measureUnifiedTextWidth,
  renderUnifiedText,
  resolveAccentHex,
  resolveBackgroundHex,
  resolveEffectiveFont,
  resolveInkHex,
  resolveLineHeightPx,
  type TileRenderRect,
} from '../sdk.js';
import type { NormalizedTaskItem, TasksData } from './types.js';

export type TasksLocale = 'en' | 'zh-CN' | 'de';
export type TasksGroupBy = 'none' | 'due';
export type TasksSortBy = 'due' | 'priority' | 'source';

export const TASKS_DEFAULT_FONTS = {
  headerFont: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  sectionFont: {
    size: 'auto',
    color: 'auto',
    bold: true,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  itemFont: {
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'left',
    widthMode: 'auto',
  } satisfies FontConfig,
  metaFont: {
    size: 'auto',
    color: 'auto',
    bold: false,
    align: 'right',
    widthMode: 'auto',
  } satisfies FontConfig,
};

interface TasksCopy {
  defaultTitle: string;
  overdue: string;
  today: string;
  tomorrow: string;
  upcoming: string;
  other: string;
  completed: string;
  allDone: string;
  moreFmt: (n: number) => string;
  daysOverdueFmt: (n: number, compact: boolean) => string;
  monthsShort: string[];
}

const TASKS_COPY: Record<TasksLocale, TasksCopy> = {
  en: {
    defaultTitle: 'Tasks',
    overdue: 'OVERDUE',
    today: 'TODAY',
    tomorrow: 'Tmrw',
    upcoming: 'UPCOMING',
    other: 'OTHER',
    completed: 'DONE',
    allDone: 'All caught up!',
    moreFmt: (n) => `+${n} more`,
    daysOverdueFmt: (n, compact) => (compact ? `-${n}d` : `${n}d ago`),
    monthsShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  },
  'zh-CN': {
    defaultTitle: '待办事项',
    overdue: '已逾期',
    today: '今天',
    tomorrow: '明天',
    upcoming: '即将到期',
    other: '其他',
    completed: '已完成',
    allDone: '全部完成!',
    moreFmt: (n) => `还有 ${n} 项`,
    daysOverdueFmt: (n, compact) => (compact ? `-${n}天` : `逾期${n}天`),
    monthsShort: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
  },
  de: {
    defaultTitle: 'Aufgaben',
    overdue: 'ÜBERFÄLLIG',
    today: 'HEUTE',
    tomorrow: 'Morgen',
    upcoming: 'ANSTEHEND',
    other: 'OHNE DATUM',
    completed: 'ERLEDIGT',
    allDone: 'Alles erledigt!',
    moreFmt: (n) => `+${n} weitere`,
    daysOverdueFmt: (n, compact) => (compact ? `-${n}T` : `-${n} T`),
    monthsShort: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'],
  },
};

export function normalizeTasksLocale(raw: unknown): TasksLocale {
  return raw === 'zh-CN' || raw === 'de' || raw === 'en' ? raw : 'en';
}

export function normalizeGroupBy(raw: unknown): TasksGroupBy {
  return raw === 'none' ? 'none' : 'due';
}

export function normalizeSortBy(raw: unknown): TasksSortBy {
  return raw === 'priority' || raw === 'source' ? raw : 'due';
}

export function resolveTasksTodayDate(
  data: TasksData | undefined,
  ctx: { now: Date; timezone: string }
): CalendarDateParts {
  if (data?.isMock && data.referenceDate) {
    const parsed = parseStrictIsoDate(data.referenceDate);
    if (parsed) return parsed;
  }
  const z = getZonedDateParts(ctx.now, ctx.timezone);
  return { year: z.year, month: z.month, day: z.day, isoDate: z.isoDate };
}

type DueBucket = 'overdue' | 'today' | 'upcoming' | 'other' | 'completed';

interface PreparedTask {
  item: NormalizedTaskItem;
  originalIdx: number;
  bucket: DueBucket;
  dueDelta: number | null;
  dueParsed: CalendarDateParts | null;
}

function classifyAndSortTasks(
  items: NormalizedTaskItem[],
  today: CalendarDateParts,
  sortBy: TasksSortBy,
  showCompleted: boolean
): { visible: PreparedTask[]; openCount: number; overdueCount: number } {
  let openCount = 0;
  let overdueCount = 0;
  const prepared: PreparedTask[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const dueParsed = item.dueDate ? parseStrictIsoDate(item.dueDate) : null;
    const dueDelta = dueParsed ? diffCalendarDays(today, dueParsed) : null;

    if (!item.completed) {
      openCount++;
      if (dueDelta !== null && dueDelta < 0) overdueCount++;
    }
    if (item.completed && !showCompleted) continue;

    let bucket: DueBucket;
    if (item.completed) {
      bucket = 'completed';
    } else if (dueDelta !== null && dueDelta < 0) {
      bucket = 'overdue';
    } else if (dueDelta === 0) {
      bucket = 'today';
    } else if (dueDelta !== null && dueDelta > 0) {
      bucket = 'upcoming';
    } else {
      bucket = 'other';
    }

    prepared.push({ item, originalIdx: i, bucket, dueDelta, dueParsed });
  }

  const cmpPriority = (a: PreparedTask, b: PreparedTask) =>
    (a.item.priority ?? 99) - (b.item.priority ?? 99);
  const cmpDue = (a: PreparedTask, b: PreparedTask) => {
    const ad = a.dueDelta === null ? Number.POSITIVE_INFINITY : a.dueDelta;
    const bd = b.dueDelta === null ? Number.POSITIVE_INFINITY : b.dueDelta;
    return ad - bd;
  };

  prepared.sort((a, b) => {
    if (a.item.completed !== b.item.completed) return a.item.completed ? 1 : -1;
    if (sortBy === 'source') return a.originalIdx - b.originalIdx;
    if (sortBy === 'priority') {
      return cmpPriority(a, b) || cmpDue(a, b) || a.originalIdx - b.originalIdx;
    }
    return cmpDue(a, b) || cmpPriority(a, b) || a.originalIdx - b.originalIdx;
  });

  return { visible: prepared, openCount, overdueCount };
}

function formatCalendarDate(
  dueParsed: CalendarDateParts,
  copy: TasksCopy,
  locale: TasksLocale,
  compact: boolean
): string {
  if (compact) {
    return `${dueParsed.month}/${dueParsed.day}`;
  }
  if (locale === 'zh-CN') {
    return `${dueParsed.month}月${dueParsed.day}日`;
  }
  const mon = copy.monthsShort[dueParsed.month - 1] ?? String(dueParsed.month);
  if (locale === 'de') {
    return `${dueParsed.day}. ${mon}`;
  }
  return `${mon} ${dueParsed.day}`;
}

function formatDueBadge(
  task: PreparedTask,
  copy: TasksCopy,
  locale: TasksLocale,
  compact: boolean
): { text: string; kind: 'overdue' | 'today' | 'upcoming' } | null {
  if (!task.dueParsed || task.dueDelta === null) return null;
  if (task.item.completed) {
    return {
      text: formatCalendarDate(task.dueParsed, copy, locale, compact),
      kind: 'upcoming',
    };
  }
  if (task.dueDelta < 0) {
    return {
      text: copy.daysOverdueFmt(Math.abs(task.dueDelta), compact),
      kind: 'overdue',
    };
  }
  if (task.dueDelta === 0) {
    return {
      text: compact && locale === 'en' ? 'Today' : copy.today === 'TODAY' ? 'Today' : copy.today,
      kind: 'today',
    };
  }
  if (task.dueDelta === 1 && !compact) {
    return { text: copy.tomorrow, kind: 'upcoming' };
  }
  return {
    text: formatCalendarDate(task.dueParsed, copy, locale, compact),
    kind: 'upcoming',
  };
}

type RenderEntry =
  | { kind: 'section'; bucket: DueBucket; label: string; isUrgent: boolean }
  | { kind: 'task'; task: PreparedTask };

export function renderTaskListTile(
  data: TasksData | undefined,
  rect: TileRenderRect,
  config: Record<string, unknown>,
  ctx: { now: Date; timezone: string }
): { svg: string; hitBoxes: TextHitBox[] } {
  const W = rect.width;
  const H = rect.height;
  const bgHex = resolveBackgroundHex(rect.background, rect.colorMode);
  const inkHex = resolveInkHex('auto', rect.background, rect.colorMode);
  const accentHex = resolveAccentHex(rect.background, rect.colorMode);
  const isBwr = rect.colorMode === 'bwr';

  const locale = normalizeTasksLocale(config.locale);
  const copy = TASKS_COPY[locale];
  const groupBy = normalizeGroupBy(config.groupBy);
  const sortBy = normalizeSortBy(config.sortBy);
  const showCompleted = Boolean(config.showCompleted);
  const showDueDate = config.showDueDate !== false;
  const showPriority = config.showPriority !== false;
  const showHeader = config.showHeader !== false;
  const showCount = config.showCount !== false;
  const maxItemsRaw = Number(config.maxItems ?? 12);
  const maxItems = Number.isFinite(maxItemsRaw) ? Math.max(1, Math.min(30, Math.round(maxItemsRaw))) : 12;

  const headerFont = normalizeFontConfig(config.headerFont, TASKS_DEFAULT_FONTS.headerFont);
  const sectionFont = normalizeFontConfig(config.sectionFont, TASKS_DEFAULT_FONTS.sectionFont);
  const itemFont = normalizeFontConfig(config.itemFont, TASKS_DEFAULT_FONTS.itemFont);
  const metaFont = normalizeFontConfig(config.metaFont, TASKS_DEFAULT_FONTS.metaFont);

  const today = resolveTasksTodayDate(data, ctx);
  const allItems = Array.isArray(data?.items) ? data!.items : [];
  const { visible, openCount, overdueCount } = classifyAndSortTasks(allItems, today, sortBy, showCompleted);

  const customTitle = typeof config.title === 'string' ? config.title.trim() : '';
  const headerTitle = customTitle || data?.listName?.trim() || copy.defaultTitle;

  const padX = W >= 180 ? 6 : 3;
  const padY = H >= 90 ? 4 : 2;
  const innerW = Math.max(16, W - padX * 2);

  const autoHeaderPx: 10 | 12 | 16 = W >= 200 && H >= 180 ? 16 : W >= 150 && H >= 120 ? 12 : 10;
  const autoSectionPx: 10 | 12 | 16 = W >= 200 && H >= 200 ? 16 : W >= 160 && H >= 140 ? 12 : 10;
  const autoItemPx: 10 | 12 | 16 = W >= 200 && H >= 200 ? 16 : W < 155 || H < 110 ? 10 : 12;
  const autoMetaPx: 10 | 12 = W >= 180 && H >= 160 ? 12 : 10;
  const effItemFont = resolveEffectiveFont(itemFont, autoItemPx, visible[0]?.item.title || 'Sample');
  const effHeaderFont = resolveEffectiveFont(headerFont, autoHeaderPx, headerTitle);
  const effSectionFont = resolveEffectiveFont(sectionFont, autoSectionPx, copy.overdue);
  const effMetaFont = resolveEffectiveFont(metaFont, autoMetaPx, copy.today);

  const parts: string[] = [];
  const hitBoxes: TextHitBox[] = [];
  let cursorY = padY;

  // ── Header Bar ───────────────────────────────────────────────────────
  if (showHeader && H >= 44) {
    const countFontSz = Math.min(effMetaFont.fontSize, Math.max(10, effHeaderFont.fontSize));
    const headerH = resolveLineHeightPx(
      headerFont,
      Math.max(14, effHeaderFont.fontSize + 4, countFontSz + 4)
    );
    let badgeW = 0;

    if (showCount) {
      const countText = String(openCount);
      const countFont: FontConfig = {
        ...metaFont,
        size: metaFont.size === 'auto' ? countFontSz : countFontSz,
        align: 'center',
      };
      const pillTextW = Math.ceil(measureUnifiedTextWidth(countText, countFont, countFontSz));
      const pillH = Math.min(headerH - 1, countFontSz + 4);
      badgeW = Math.max(pillH + 2, pillTextW + 8);
      const pillX = padX + innerW - badgeW;
      const pillY = cursorY + Math.max(0, Math.round((headerH - pillH) / 2));

      const pillIsUrgent = overdueCount > 0 && isBwr && rect.background !== 'red';
      const pillFill = pillIsUrgent ? '#FF0000' : inkHex;
      const pillInk = pillIsUrgent
        ? '#FFFFFF'
        : inkHex === '#FFFFFF'
          ? '#000000'
          : '#FFFFFF';
      const pillBgColor = pillFill === '#FF0000' ? 'red' : pillFill === '#000000' ? 'black' : 'white';

      parts.push(
        `<rect x="${pillX}" y="${pillY}" width="${badgeW}" height="${pillH}" rx="2" fill="${pillFill}" shape-rendering="crispEdges"/>`
      );
      const cntOut = renderUnifiedText({
        boxX: pillX,
        boxY: pillY,
        boxW: badgeW,
        boxH: pillH,
        text: countText,
        font: { ...countFont, color: pillInk === '#FFFFFF' ? 'white' : 'black' },
        autoSizePx: countFontSz,
        background: pillBgColor,
        colorMode: rect.colorMode,
      });
      parts.push(cntOut.svg);
    }

    const titleW = Math.max(16, innerW - (badgeW > 0 ? badgeW + 5 : 0));
    const hdrOut = renderUnifiedText({
      boxX: padX,
      boxY: cursorY,
      boxW: titleW,
      boxH: headerH,
      text: headerTitle,
      font: headerFont,
      autoSizePx: autoHeaderPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(hdrOut.svg);
    hitBoxes.push({
      fieldKey: 'headerFont',
      label: 'List Header Font',
      x: padX,
      y: cursorY,
      width: titleW,
      height: headerH,
    });

    cursorY += headerH + 2;
    parts.push(
      `<line x1="${padX}" y1="${cursorY}" x2="${padX + innerW}" y2="${cursorY}" stroke="${inkHex}" stroke-width="1" shape-rendering="crispEdges"/>`
    );
    cursorY += 4;
  }

  // ── Empty State ──────────────────────────────────────────────────────
  const contentBottom = H - padY;
  const availH = Math.max(0, contentBottom - cursorY);

  if (visible.length === 0) {
    const midY = cursorY + Math.round(availH / 2);
    const showCheckIcon = availH >= 38 && W >= 80;
    if (showCheckIcon) {
      const cx = Math.round(W / 2);
      const cy = Math.max(cursorY + 9, midY - 12);
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="7" fill="none" stroke="${inkHex}" stroke-width="1.2" shape-rendering="geometricPrecision"/>`,
        `<polyline points="${cx - 3.5},${cy} ${cx - 1},${cy + 2.5} ${cx + 4},${cy - 2.5}" fill="none" stroke="${inkHex}" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"/>`
      );
    }
    const textY = showCheckIcon ? Math.min(contentBottom - 14, midY + 2) : Math.max(cursorY, midY - 7);
    const emptyOut = renderUnifiedText({
      boxX: padX,
      boxY: textY,
      boxW: innerW,
      boxH: 14,
      text: copy.allDone,
      font: { ...itemFont, align: 'center' },
      autoSizePx: autoItemPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(emptyOut.svg);
    hitBoxes.push({
      fieldKey: 'itemFont',
      label: 'Task Item Font',
      x: padX,
      y: textY,
      width: innerW,
      height: 16,
    });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
      <rect width="${W}" height="${H}" fill="${bgHex}"/>
      ${parts.join('\n')}
    </svg>`;
    return { svg, hitBoxes };
  }

  // ── Build Flat or Grouped Entry Stream ───────────────────────────────
  const cappedTasks = visible.slice(0, maxItems);
  const entries: RenderEntry[] = [];

  if (groupBy === 'due') {
    const bucketOrder: Array<{ key: DueBucket; label: string; urgent: boolean }> = [
      { key: 'overdue', label: copy.overdue, urgent: true },
      { key: 'today', label: copy.today, urgent: false },
      { key: 'upcoming', label: copy.upcoming, urgent: false },
      { key: 'other', label: copy.other, urgent: false },
      { key: 'completed', label: copy.completed, urgent: false },
    ];
    for (const b of bucketOrder) {
      const group = cappedTasks.filter((t) => t.bucket === b.key);
      if (group.length === 0) continue;
      entries.push({ kind: 'section', bucket: b.key, label: b.label, isUrgent: b.urgent });
      for (const t of group) entries.push({ kind: 'task', task: t });
    }
  } else {
    for (const t of cappedTasks) entries.push({ kind: 'task', task: t });
  }

  // ── Vertical Budget & Orphan Section Suppression ─────────────────────
  const metaBadgeNeedH = effMetaFont.fontSize + 4;
  const autoRowH = Math.max(
    14,
    effItemFont.fontSize + (H >= 180 ? 6 : 4),
    showDueDate ? metaBadgeNeedH + 2 : 0
  );
  const rowH = resolveLineHeightPx(itemFont, autoRowH);
  const sectionH = resolveLineHeightPx(sectionFont, Math.max(13, effSectionFont.fontSize + 4));
  const overflowH = resolveLineHeightPx(metaFont, Math.max(12, effMetaFont.fontSize + 3));

  // Measure whether all `visible.length` tasks fit without an overflow footer.
  const totalStreamHeight = (list: RenderEntry[]): number =>
    list.reduce((acc, e) => acc + (e.kind === 'section' ? sectionH : rowH), 0);

  const needsOverflowForCap = visible.length > cappedTasks.length;
  const fitsAllEntries = !needsOverflowForCap && totalStreamHeight(entries) <= availH;
  const maxListY = fitsAllEntries ? contentBottom : contentBottom - overflowH;

  let renderedTaskCount = 0;
  let sectionHitAdded = false;
  let itemHitAdded = false;
  let metaHitAdded = false;

  const canShowDue = showDueDate && W >= 115;
  const compactDue = W < 190;
  const checkSize = effItemFont.fontSize >= 15 ? 11 : effItemFont.fontSize >= 12 ? 9 : 8;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (entry.kind === 'section') {
      // Suppress orphan section header if neither the section header nor at least one task under it fits
      const next = entries[i + 1];
      const minNeeded = sectionH + (next && next.kind === 'task' ? rowH : 0);
      if (cursorY + minNeeded > maxListY) break;

      const secColorFallback =
        entry.isUrgent && isBwr && rect.background !== 'red' ? 'red' : 'auto';
      const secFontForRow: FontConfig =
        effSectionFont.fontSize <= 10 && hasCjkChars(entry.label)
          ? { ...sectionFont, bold: false }
          : sectionFont;
      const sOut = renderUnifiedText({
        boxX: padX,
        boxY: cursorY,
        boxW: innerW,
        boxH: sectionH,
        text: entry.label,
        font: secFontForRow,
        autoSizePx: autoSectionPx,
        background: rect.background,
        colorMode: rect.colorMode,
        fallbackColor: secColorFallback,
      });
      parts.push(sOut.svg);

      // Subtle hairline next to section label when space permits
      const lineStartX = padX + Math.min(innerW - 10, Math.ceil(sOut.measuredWidth) + 5);
      if (lineStartX + 12 < padX + innerW) {
        const lineY = Math.round(cursorY + sectionH / 2);
        parts.push(
          `<line x1="${lineStartX}" y1="${lineY}" x2="${padX + innerW}" y2="${lineY}" stroke="${entry.isUrgent ? accentHex : inkHex}" stroke-width="1" stroke-dasharray="1 2" shape-rendering="crispEdges"/>`
        );
      }

      if (!sectionHitAdded) {
        hitBoxes.push({
          fieldKey: 'sectionFont',
          label: 'Section Header Font',
          x: padX,
          y: cursorY,
          width: innerW,
          height: sectionH,
        });
        sectionHitAdded = true;
      }

      cursorY += sectionH;
      continue;
    }

    if (cursorY + rowH > maxListY) break;

    const { task } = entry;
    const rowTop = cursorY;
    const midY = Math.round(rowTop + rowH / 2);

    // 1. Checkbox
    const cbX = padX;
    const cbY = Math.round(rowTop + (rowH - checkSize) / 2);
    const cbStroke =
      !task.item.completed && task.bucket === 'overdue' && isBwr && rect.background !== 'red'
        ? '#FF0000'
        : inkHex;
    parts.push(
      `<rect x="${cbX}" y="${cbY}" width="${checkSize}" height="${checkSize}" fill="none" stroke="${cbStroke}" stroke-width="1" shape-rendering="crispEdges"/>`
    );
    if (task.item.completed) {
      const p1x = cbX + 2;
      const p1y = cbY + Math.round(checkSize * 0.52);
      const p2x = cbX + Math.round(checkSize * 0.42);
      const p2y = cbY + checkSize - 2;
      const p3x = cbX + checkSize - 1.5;
      const p3y = cbY + 2;
      parts.push(
        `<polyline points="${p1x},${p1y} ${p2x},${p2y} ${p3x},${p3y}" fill="none" stroke="${inkHex}" stroke-width="1.3" stroke-linecap="square" stroke-linejoin="miter"/>`
      );
    }

    let textStartX = cbX + checkSize + 5;

    // 2. Priority Indicator
    if (showPriority && !task.item.completed && task.item.priority) {
      if (task.item.priority === 1) {
        // High priority: crisp 2px vertical accent bar or '!'
        const barH = Math.max(8, checkSize + 1);
        const barY = Math.round(rowTop + (rowH - barH) / 2);
        const barColor = isBwr && rect.background !== 'red' ? '#FF0000' : inkHex;
        parts.push(
          `<rect x="${textStartX}" y="${barY}" width="2" height="${barH}" fill="${barColor}" shape-rendering="crispEdges"/>`
        );
        textStartX += 5;
      } else if (task.item.priority === 2) {
        parts.push(
          `<rect x="${textStartX}" y="${midY - 1}" width="2" height="2" fill="${inkHex}" shape-rendering="crispEdges"/>`
        );
        textStartX += 5;
      }
    }

    // 3. Due Date Badge (right-aligned)
    let textEndX = padX + innerW;
    const dueInfo = canShowDue ? formatDueBadge(task, copy, locale, compactDue) : null;
    if (dueInfo) {
      const isPill = dueInfo.kind === 'overdue';
      const isOutlinePill = dueInfo.kind === 'today';
      const effDueFont = resolveEffectiveFont(metaFont, autoMetaPx, dueInfo.text);
      const suppressTinyCjkBold = effDueFont.fontSize <= 10 && hasCjkChars(dueInfo.text);
      const dueFontBase: FontConfig = suppressTinyCjkBold
        ? { ...metaFont, bold: false }
        : metaFont;

      const maxBadgeW = Math.max(32, Math.round(innerW * 0.44));
      const badgePadX = isPill || isOutlinePill ? Math.max(4, Math.round(effDueFont.fontSize * 0.3)) : 1;
      const measuredDueW = Math.ceil(measureUnifiedTextWidth(dueInfo.text, dueFontBase, autoMetaPx));
      const preferredW =
        metaFont.widthMode === 'fixed' && metaFont.fixedWidth
          ? Math.max(16, Math.min(maxBadgeW, metaFont.fixedWidth))
          : Math.min(maxBadgeW, measuredDueW + badgePadX * 2);
      const badgeW = Math.max(16, preferredW);
      const badgeH = Math.min(
        rowH - 2,
        effDueFont.fontSize + (isPill || isOutlinePill ? 4 : 2)
      );
      const badgeX = padX + innerW - badgeW;
      const badgeY = Math.round(rowTop + (rowH - badgeH) / 2);

      if (isPill) {
        const fillHex = isBwr && rect.background !== 'red' ? '#FF0000' : inkHex;
        const badgeTextColor: 'white' | 'black' = fillHex === '#FFFFFF' ? 'black' : 'white';
        const badgeBg = fillHex === '#FF0000' ? 'red' : fillHex === '#000000' ? 'black' : 'white';
        parts.push(
          `<rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="2" fill="${fillHex}" shape-rendering="crispEdges"/>`
        );
        const dOut = renderUnifiedText({
          boxX: badgeX + badgePadX,
          boxY: badgeY,
          boxW: Math.max(8, badgeW - badgePadX * 2),
          boxH: badgeH,
          text: dueInfo.text,
          font: {
            ...dueFontBase,
            align: 'center',
            color: dueFontBase.color === 'auto' ? badgeTextColor : dueFontBase.color,
          },
          autoSizePx: autoMetaPx,
          background: badgeBg,
          colorMode: rect.colorMode,
        });
        parts.push(dOut.svg);
      } else if (isOutlinePill) {
        const strokeHex = isBwr && rect.background !== 'red' ? '#FF0000' : inkHex;
        parts.push(
          `<rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="2" fill="none" stroke="${strokeHex}" stroke-width="1" shape-rendering="crispEdges"/>`
        );
        const dOut = renderUnifiedText({
          boxX: badgeX + badgePadX,
          boxY: badgeY,
          boxW: Math.max(8, badgeW - badgePadX * 2),
          boxH: badgeH,
          text: dueInfo.text,
          font: { ...dueFontBase, align: 'center' },
          autoSizePx: autoMetaPx,
          background: rect.background,
          colorMode: rect.colorMode,
          fallbackColor: isBwr && rect.background !== 'red' ? 'red' : 'auto',
        });
        parts.push(dOut.svg);
      } else {
        const dOut = renderUnifiedText({
          boxX: badgeX,
          boxY: rowTop,
          boxW: badgeW,
          boxH: rowH,
          text: dueInfo.text,
          font: dueFontBase,
          autoSizePx: autoMetaPx,
          background: rect.background,
          colorMode: rect.colorMode,
        });
        parts.push(dOut.svg);
      }

      if (!metaHitAdded) {
        hitBoxes.push({
          fieldKey: 'metaFont',
          label: 'Due Date & Meta Font',
          x: badgeX,
          y: rowTop,
          width: badgeW,
          height: rowH,
        });
        metaHitAdded = true;
      }

      textEndX = badgeX - 4;
    }

    // 4. Task Title
    const titleBoxW = Math.max(12, textEndX - textStartX);
    const titleOut = renderUnifiedText({
      boxX: textStartX,
      boxY: rowTop,
      boxW: titleBoxW,
      boxH: rowH,
      text: task.item.title,
      font: itemFont,
      autoSizePx: autoItemPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(titleOut.svg);

    if (task.item.completed && titleOut.measuredWidth > 2) {
      const strikeW = Math.min(titleBoxW, Math.ceil(titleOut.measuredWidth));
      const strikeY = Math.round(rowTop + rowH / 2);
      parts.push(
        `<line x1="${textStartX}" y1="${strikeY}" x2="${textStartX + strikeW}" y2="${strikeY}" stroke="${inkHex}" stroke-width="1" shape-rendering="crispEdges"/>`
      );
    }

    if (!itemHitAdded) {
      hitBoxes.push({
        fieldKey: 'itemFont',
        label: 'Task Item Font',
        x: textStartX,
        y: rowTop,
        width: titleBoxW,
        height: rowH,
      });
      itemHitAdded = true;
    }

    cursorY += rowH;
    renderedTaskCount++;
  }

  // ── Overflow Footer ──────────────────────────────────────────────────
  const remainingCount = visible.length - renderedTaskCount;
  if (remainingCount > 0 && contentBottom - cursorY >= 10) {
    const moreText = copy.moreFmt(remainingCount);
    const footY = Math.max(cursorY, contentBottom - overflowH);
    const fOut = renderUnifiedText({
      boxX: padX,
      boxY: footY,
      boxW: innerW,
      boxH: overflowH,
      text: moreText,
      font: { ...metaFont, align: 'right' },
      autoSizePx: autoMetaPx,
      background: rect.background,
      colorMode: rect.colorMode,
    });
    parts.push(fOut.svg);
    if (!metaHitAdded) {
      hitBoxes.push({
        fieldKey: 'metaFont',
        label: 'Due Date & Meta Font',
        x: padX,
        y: footY,
        width: innerW,
        height: overflowH,
      });
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${PIXEL_FONT_12}">
    <rect width="${W}" height="${H}" fill="${bgHex}"/>
    ${parts.join('\n')}
  </svg>`;

  return { svg, hitBoxes };
}
