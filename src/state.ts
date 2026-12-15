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

export interface AccountState {
  uid: string;
  label?: string;
  /** 是否计入统计（个人号默认 false） */
  tracked: boolean;
  config: CycleConfig;
  anchors: Anchor[];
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

/** 取指定日期当天或之前最近的一条快照 */
export function latestAnchor(account: AccountState, date: ISODate): Anchor | null {
  const candidates = account.anchors
    .filter((a) => compareDate(a.date, date) <= 0)
    .sort((a, b) => compareDate(a.date, b.date) || a.recordedAt - b.recordedAt);
  return candidates.length ? candidates[candidates.length - 1] : null;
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

/** 从剪贴板文本里解析「剩余积分」：优先取「剩余」后面紧跟的数，其次接受整段只有一个数字 */
export function extractCredits(text: string, total: number): number | null {
  if (!text) return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const patterns = [
    /剩余[^0-9]{0,8}([0-9][0-9,]*(?:\.[0-9]{1,2})?)/,
    /credits?[^0-9]{0,12}([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(cleaned);
    if (!m) continue;
    const v = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(v) && v >= 0 && v <= total * 1.5) return Math.round(v * 100) / 100;
  }
  const bare = cleaned.replace(/,/g, '');
  if (/^[0-9]+(\.[0-9]{1,2})?$/.test(bare)) {
    const v = Number(bare);
    if (Number.isFinite(v) && v >= 0 && v <= total * 1.5) return Math.round(v * 100) / 100;
  }
  return null;
}

/**
 * 剪贴板文本是否带有明确的积分语境。
 * 用于自动记账的信任分级：账单页等明确语境直接记录；
 * 裸数字、其他应用的「余额 X」等弱语境需要用户确认，防止把无关数字误记成积分。
 */
export function hasCreditsContext(text: string): boolean {
  return /积分|额度|限额|累积剩余|credits?|codebuddy/i.test(text ?? '');
}

export function toCsv(rows: Array<Record<string, string | number>>, headers: string[]): string {  const escape = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => escape(r[h] ?? '')).join(','))].join(
    '\n',
  );
}
