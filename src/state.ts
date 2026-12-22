import { addDays, compareDate } from './core/date';
import type { CycleConfig, ISODate } from './core/types';
import type { QuotaGroup } from './api';

export interface Anchor {
  id: string;
  date: ISODate;
  remaining: number;
  recordedAt: number;
  source: 'manual' | 'auto';
  note?: string;
}

export interface CachedQuota {
  totalCredits: number;
  planName: string;
  isPaidUser: boolean;
  groups: QuotaGroup[];
  fetchedAt: number;
}

/** 已归档的周期快照：切换周期后旧周期仍可回看 */
export interface CycleSnapshot {
  config: CycleConfig;
  anchors: Anchor[];
  /** 归档时间（0 = 按历史用量估算补出来的） */
  archivedAt: number;
  /** 锚点曲线由逐日历史重建（不是当时的实时快照） */
  estimatedTotal?: boolean;
  /** 总额度是确认过的值（用户提供 / 已知口径），不是按当前额度估算的 */
  totalKnown?: boolean;
}

/**
 * 已确认的历史周期总额度（用户按当时的套餐口径提供）。
 * 旧周期接口拿不到额度，这里作为默认值；用户仍可在界面上改。
 */
export const KNOWN_CYCLE_TOTALS: Record<string, number> = {
  '2026-08-19': 4000,
  '2026-09-19': 4000,
  '2026-10-19': 10000,
  '2026-11-19': 12000,
};

export interface AccountState {
  uid: string;
  label?: string;
  /** 是否计入统计（个人号默认 false） */
  tracked: boolean;
  config: CycleConfig;
  anchors: Anchor[];
  /** 已归档的历史周期（按 periodStart 升序） */
  cycles?: CycleSnapshot[];
  quota?: CachedQuota;
  /** 逐日历史用量（日期 → 积分），本地缓存，避免重复拉取 */
  history?: Record<string, number>;
  /** 是否已完成历史回填（只做一次） */
  historyBackfilled?: boolean;
  /** 请求明细本地缓存（跨周期保留，按 requestId 去重） */
  requestCache?: UsageRow[];
  /** 是否已完成请求明细的历史回填 */
  requestsBackfilled?: boolean;
  /** 上次同步时的已用额度：额度没变就跳过明细请求 */
  lastUsed?: number;
}

export interface AppState {
  version: 1;
  accounts: Record<string, AccountState>;
  activeUid: string | null;
}

export const DEFAULT_CONFIG: CycleConfig = {
  periodStart: '2026-11-19',
  periodEnd: '2026-12-19',
  totalCredits: 10000,
  dailyHours: 7.5,
  workdayRule: { mode: 'weekday' },
};

export function defaultAccount(uid: string): AccountState {
  return {
    uid,
    tracked: true,
    config: { ...DEFAULT_CONFIG, workdayRule: { ...DEFAULT_CONFIG.workdayRule } },
    anchors: [],
  };
}

export function emptyState(): AppState {
  return { version: 1, accounts: {}, activeUid: null };
}

/** 月份 +1，日期超界时夹到目标月最后一天（1.31 + 1月 → 2.28） */
export function addMonths(iso: ISODate, months: number): ISODate {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const ty = target.getUTCFullYear();
  const tm = target.getUTCMonth();
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 周期滚动：today 已到或超过重置日时，把周期推到下一个，
 * 直到 today 落在周期内。返回是否发生了滚动。
 */
export function rollCycle(
  config: CycleConfig,
  today: ISODate,
): { config: CycleConfig; rolled: boolean } {
  let next = config;
  let rolled = false;
  for (let i = 0; i < 24 && compareDate(today, next.periodEnd) >= 0; i += 1) {
    const periodStart = next.periodEnd;
    next = { ...next, periodStart, periodEnd: addMonths(periodStart, 1) };
    rolled = true;
  }
  return { config: next, rolled };
}

/** 用逐日历史给某周期重建锚点快照（totalKnown=false 时额度为估算值） */
export function snapshotFromHistory(
  config: CycleConfig,
  history: Record<string, number>,
  totalKnown = false,
): CycleSnapshot {
  const anchors: Anchor[] = [];
  let cum = 0;
  let cur = config.periodStart;
  // 只重建到周期最后一天；之后（如重置日当天）不再造数据
  while (compareDate(cur, config.periodEnd) < 0) {
    cum += history[cur] ?? 0;
    anchors.push({
      id: `hist-${cur}`,
      date: cur,
      remaining: Math.round((config.totalCredits - cum) * 100) / 100,
      recordedAt: 0,
      source: 'auto',
    });
    cur = addDays(cur, 1);
  }
  return { config, anchors, archivedAt: 0, estimatedTotal: true, totalKnown };
}

/** 归档一个周期：同一 periodStart 只保留一份（真实归档优先于估算） */
export function archiveCycle(
  cycles: CycleSnapshot[] | undefined,
  config: CycleConfig,
  anchors: Anchor[],
): CycleSnapshot[] {
  const list = (cycles ?? []).filter((c) => c.config.periodStart !== config.periodStart);
  list.push({ config, anchors, archivedAt: Date.now() });
  return list.sort((a, b) => compareDate(a.config.periodStart, b.config.periodStart)).slice(-24);
}

/**
 * 用逐日历史补齐历史周期：从当前周期往前，逐月重建能覆盖到的周期。
 * 只要该周期内有任意一天的历史记录就重建（早期数据可能从月中开始，
 * 例如 8-27 才开始有记录 → 08-27 ~ 09-19 这个周期也要能看）；
 * 已经归档过的周期保留原样。返回新的归档列表（无变化时返回原引用）。
 */
export function backfillCycles(
  config: CycleConfig,
  history: Record<string, number> | undefined,
  cycles: CycleSnapshot[] | undefined,
  max = 24,
): CycleSnapshot[] {
  if (!history) return cycles ?? [];
  const days = Object.keys(history).filter((d) => history[d] !== undefined);
  if (days.length === 0) return cycles ?? [];
  const earliest = days.reduce((a, b) => (a < b ? a : b));
  const list = [...(cycles ?? [])];
  let added = false;
  let end = config.periodStart;
  for (let i = 0; i < max; i += 1) {
    const start = addMonths(end, -1);
    // 周期整体早于最早一天的历史记录 → 再往前都不会有数据
    if (end <= earliest) break;
    // 该周期内任意一天有记录就重建（早期数据可能从月中开始，如 8-27）
    const hasAny = days.some((d) => d >= start && d < end);
    if (hasAny && !list.some((c) => c.config.periodStart === start)) {
      const known = KNOWN_CYCLE_TOTALS[start];
      list.push(
        snapshotFromHistory(
          // 已确认的历史额度优先；没有存档的周期先按当前额度估算（可在界面上改）
          { ...config, periodStart: start, periodEnd: end, totalCredits: known ?? config.totalCredits },
          history,
          known !== undefined,
        ),
      );
      added = true;
    }
    end = start;
    if (start <= earliest) break;
  }
  if (!added) return cycles ?? list;
  return list.sort((a, b) => compareDate(a.config.periodStart, b.config.periodStart)).slice(-24);
}

/** 修改归档周期的总额度；由历史重建的快照会按新额度重算剩余曲线 */
export function updateArchivedTotal(
  cycles: CycleSnapshot[] | undefined,
  periodStart: string,
  total: number,
  history: Record<string, number> | undefined,
): CycleSnapshot[] {
  return (cycles ?? []).map((c) => {
    if (c.config.periodStart !== periodStart) return c;
    const config = { ...c.config, totalCredits: total };
    if (c.estimatedTotal) {
      // 保持重建标记：用户改完额度后仍可按新额度重算剩余曲线
      return {
        ...snapshotFromHistory(config, history ?? {}, true),
        archivedAt: c.archivedAt,
        totalKnown: true,
      };
    }
    return { ...c, config, totalKnown: true };
  });
}

/** 把已确认的历史额度应用到归档周期（启动 / 同步时自动校准，幂等） */
export function applyKnownCycleTotals(
  cycles: CycleSnapshot[] | undefined,
  history: Record<string, number> | undefined,
): CycleSnapshot[] | undefined {
  if (!cycles || cycles.length === 0) return cycles;
  let changed = false;
  const next = cycles.map((c) => {
    const known = KNOWN_CYCLE_TOTALS[c.config.periodStart];
    if (known === undefined) return c;
    if (c.config.totalCredits === known && c.totalKnown) return c;
    changed = true;
    const config = { ...c.config, totalCredits: known };
    if (c.estimatedTotal) {
      return { ...snapshotFromHistory(config, history ?? {}, true), archivedAt: c.archivedAt, totalKnown: true };
    }
    return { ...c, config, totalKnown: true };
  });
  return changed ? next : cycles;
}

/** 取指定日期当天或之前最近的一条快照 */
export function latestAnchorIn(anchors: Anchor[], date: ISODate): Anchor | null {
  const candidates = anchors
    .filter((a) => compareDate(a.date, date) <= 0)
    .sort((a, b) => compareDate(a.date, b.date) || a.recordedAt - b.recordedAt);
  return candidates.length ? candidates[candidates.length - 1] : null;
}

export function latestAnchor(account: AccountState, date: ISODate): Anchor | null {
  return latestAnchorIn(account.anchors, date);
}

/** 同一天多次录入时只保留一条：覆盖同日期的手动记录 */
export function upsertAnchor(account: AccountState, anchor: Anchor): AccountState {
  const anchors = account.anchors.filter((a) => a.date !== anchor.date);
  anchors.push(anchor);
  anchors.sort((a, b) => compareDate(a.date, b.date) || a.recordedAt - b.recordedAt);
  return { ...account, anchors };
}

export function newAnchor(date: ISODate, remaining: number, source: 'manual' | 'auto'): Anchor {
  return {
    id: `${date}-${Math.random().toString(36).slice(2, 8)}`,
    date,
    remaining,
    recordedAt: Date.now(),
    source,
  };
}


/** 单次请求明细（一次对话一条） */
export interface UsageRow {
  /** 请求唯一 id，用于本地去重（老数据可能为空） */
  requestId?: string;
  credit: number;
  model: string;
  client: string;
  agentPurpose: string;
  appType: string;
  requestTime: string;
}

/** 聚合后的一个分组 */
export interface UsageGroup {
  name: string;
  count: number;
  credit: number;
  /** 最近一次使用时间（接口原样字符串，如 2026-11-27 09:22:59） */
  last: string;
}

/** 按维度聚合用量，按积分降序；空值归为「未标注」 */
export function groupUsage(
  rows: UsageRow[],
  key: 'model' | 'client' | 'agentPurpose' | 'appType',
): UsageGroup[] {
  const map = new Map<string, UsageGroup>();
  for (const r of rows) {
    const name = String(r[key] ?? '').trim() || '未标注';
    const g = map.get(name) ?? { name, count: 0, credit: 0, last: '' };
    g.count += 1;
    g.credit = Math.round((g.credit + r.credit) * 100) / 100;
    if (r.requestTime > g.last) g.last = r.requestTime;
    map.set(name, g);
  }
  return [...map.values()].sort((a, b) => b.credit - a.credit);
}

/** 姓名打码：全部隐藏，长度也一并抹掉 */
export function maskName(text: string): string {
  const n = Array.from((text ?? '').trim()).length;
  if (n === 0) return '';
  return '*'.repeat(Math.min(n, 8));
}

/** 公司名打码：留前两字，便于自己区分，但看不出全称 */
export function maskCompany(text: string): string {
  const chars = Array.from((text ?? '').trim());
  if (chars.length === 0) return '';
  if (chars.length <= 4) return '*'.repeat(chars.length);
  return chars.slice(0, 2).join('') + '****';
}

export function toCsv(rows: Array<Record<string, string | number>>, headers: string[]): string {  const escape = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => escape(r[h] ?? '')).join(','))].join(
    '\n',
  );
}
