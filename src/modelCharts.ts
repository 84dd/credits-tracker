import type { UsageRow } from './state';
import { weekdayOf } from './core/date';

/** 模型配色：前 10 个模型各自一种颜色，其余合并为「其他」 */
export const PALETTE = [
  '#378add',
  '#1d9e75',
  '#d97706',
  '#8b5cf6',
  '#e05252',
  '#0ea5e9',
  '#c026d3',
  '#65a30d',
  '#f59e0b',
  '#14b8a6',
];
export const OTHER_COLOR = '#b3b0a8';
export const MAX_SERIES = PALETTE.length;

export const fmt = (n: number) =>
  n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 轴上的紧凑数字：1234 → 1.2k */
export const axisNum = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

const pad2 = (n: number) => String(n).padStart(2, '0');

export interface ModelMeta {
  name: string;
  color: string;
}

export interface ModelAgg {
  name: string;
  credit: number;
  count: number;
  avg: number;
  /** 占区间总积分的比例 0~1 */
  share: number;
  /** 24 个小时各自的积分 */
  hours: number[];
  /** 24 个小时各自的请求次数 */
  hourCounts: number[];
  /** 星期 × 小时 的积分矩阵：7 行（0=周一 … 6=周日）× 24 列 */
  weekdayHours: number[][];
  /** 星期 × 小时 的请求次数矩阵 */
  weekdayHourCounts: number[][];
}

/** 散点图上的一个请求 */
export interface ScatterPoint {
  /** 模型下标（同 models） */
  model: number;
  /** 横坐标 0~1（单日=当天时刻占比；多日=日期槽内按当天时刻分布） */
  x: number;
  /** 纵坐标：单次积分 */
  y: number;
  /** 悬停标题（单日 HH:MM / 多日 MM-DD） */
  label: string;
  /** 完整请求时间 */
  time: string;
}

export interface ChartData {
  singleDay: string | null;
  /** 规范顺序的模型（前 10 个 + 可选「其他」），所有图表共用，切换图表不跳色 */
  models: ModelMeta[];
  /** 分桶：单日 24 小时 / 多日各天 */
  bins: Array<{ label: string; full: string }>;
  /** 每模型每桶积分（下标同 models） */
  binValues: number[][];
  /** 趋势 X 轴点（单日按请求时刻；多日 = 各天） */
  trendXs: Array<{ pos: number; full: string }>;
  /** 每模型在趋势 X 点上的取值（单日为累计值，多日为当日值） */
  trendValues: number[][];
  /** 按模型聚合（顺序同 models） */
  aggs: ModelAgg[];
  /** 散点：窗口内每条请求 */
  points: ScatterPoint[];
  totalCredit: number;
  totalCount: number;
}

/** 7×24 全零矩阵（星期 × 小时） */
function weekHourMatrix(): number[][] {
  return Array.from({ length: 7 }, () => new Array(24).fill(0));
}

function emptyData(singleDay: string | null): ChartData {
  return {
    singleDay,
    models: [],
    bins: [],
    binValues: [],
    trendXs: [],
    trendValues: [],
    aggs: [],
    points: [],
    totalCredit: 0,
    totalCount: 0,
  };
}

/** 某一天的 24 小时分桶标签 */
function hourBins(): Array<{ label: string; full: string }> {
  return Array.from({ length: 24 }, (_, h) => ({
    label: pad2(h),
    full: `${pad2(h)}:00–${pad2((h + 1) % 24)}:00`,
  }));
}

/**
 * 汇总一个时间窗口内的全部图表数据：
 * - singleDay 非空：只看这一天（分桶=24 小时，趋势按请求时刻累计）
 * - 否则：看 days 覆盖的日期区间（分桶=各天，趋势=每日值）
 */
export function buildChartData(
  rows: UsageRow[],
  singleDay: string | null,
  days: string[],
): ChartData {
  if (singleDay) {
    const list = rows
      .filter((r) => r.requestTime.slice(0, 10) === singleDay)
      .sort((a, b) => a.requestTime.localeCompare(b.requestTime));
    if (list.length === 0) return emptyData(singleDay);

    const totals = new Map<string, number>();
    for (const r of list) totals.set(r.model, (totals.get(r.model) ?? 0) + r.credit);
    const sorted = [...totals.keys()].sort(
      (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || a.localeCompare(b),
    );
    const top = sorted.slice(0, MAX_SERIES);
    const other = new Set(sorted.slice(MAX_SERIES));
    const models: ModelMeta[] = top.map((name, i) => ({ name, color: PALETTE[i] }));
    if (other.size > 0) models.push({ name: '其他', color: OTHER_COLOR });
    const idxOf = new Map(models.map((m, i) => [m.name, i]));
    const canonical = (m: string) => (other.has(m) ? '其他' : m);

    const n = models.length;
    const aggs: ModelAgg[] = models.map((m) => ({
      name: m.name,
      credit: 0,
      count: 0,
      avg: 0,
      share: 0,
      hours: new Array(24).fill(0),
      hourCounts: new Array(24).fill(0),
      weekdayHours: weekHourMatrix(),
      weekdayHourCounts: weekHourMatrix(),
    }));
    const binValues: number[][] = models.map(() => new Array(24).fill(0));

    // 趋势：0 点 → 每次请求时刻 → 24 点，每个模型按时刻累计
    const trendXs: Array<{ pos: number; full: string }> = [{ pos: 0, full: '00:00' }];
    for (const r of list) {
      const h = Number(r.requestTime.slice(11, 13)) || 0;
      const m = Number(r.requestTime.slice(14, 16)) || 0;
      trendXs.push({ pos: (h * 60 + m) / 1440, full: r.requestTime.slice(11, 16) });
    }
    trendXs.push({ pos: 1, full: '24:00' });
    const trendValues: number[][] = models.map(() => new Array(trendXs.length).fill(0));

    let totalCredit = 0;
    const points: ScatterPoint[] = [];
    const wd = weekdayOf(singleDay) - 1;
    list.forEach((r, k) => {
      const mi = idxOf.get(canonical(r.model));
      if (mi === undefined) return;
      const h = Math.min(23, Math.max(0, Number(r.requestTime.slice(11, 13)) || 0));
      const m = Math.min(59, Math.max(0, Number(r.requestTime.slice(14, 16)) || 0));
      const a = aggs[mi];
      a.credit += r.credit;
      a.count += 1;
      a.hours[h] += r.credit;
      a.hourCounts[h] += 1;
      a.weekdayHours[wd][h] += r.credit;
      a.weekdayHourCounts[wd][h] += 1;
      binValues[mi][h] += r.credit;
      points.push({
        model: mi,
        x: (h * 60 + m) / 1440,
        y: r.credit,
        label: r.requestTime.slice(11, 16),
        time: r.requestTime,
      });
      // 这笔请求之后的所有趋势点都加上它（下标 0 是 00:00，请求从下标 k+1 开始）
      for (let i = k + 1; i < trendXs.length; i++) trendValues[mi][i] += r.credit;
      totalCredit += r.credit;
    });
    for (const a of aggs) a.avg = a.count ? a.credit / a.count : 0;
    for (const a of aggs) a.share = totalCredit > 0 ? a.credit / totalCredit : 0;

    return {
      singleDay,
      models,
      bins: hourBins(),
      binValues,
      trendXs,
      trendValues,
      aggs,
      points,
      totalCredit,
      totalCount: list.length,
    };
  }

  if (days.length === 0) return emptyData(null);
  const lo = days[0];
  const hi = days[days.length - 1];
  const inWindow = rows.filter((r) => {
    const d = r.requestTime.slice(0, 10);
    return d >= lo && d <= hi;
  });
  if (inWindow.length === 0) return emptyData(null);

  const totals = new Map<string, number>();
  for (const r of inWindow) totals.set(r.model, (totals.get(r.model) ?? 0) + r.credit);
  const sorted = [...totals.keys()].sort(
    (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0) || a.localeCompare(b),
  );
  const top = sorted.slice(0, MAX_SERIES);
  const other = new Set(sorted.slice(MAX_SERIES));
  const models: ModelMeta[] = top.map((name, i) => ({ name, color: PALETTE[i] }));
  if (other.size > 0) models.push({ name: '其他', color: OTHER_COLOR });
  const idxOf = new Map(models.map((m, i) => [m.name, i]));
  const canonical = (m: string) => (other.has(m) ? '其他' : m);

  const aggs: ModelAgg[] = models.map((m) => ({
    name: m.name,
    credit: 0,
    count: 0,
    avg: 0,
    share: 0,
    hours: new Array(24).fill(0),
    hourCounts: new Array(24).fill(0),
    weekdayHours: weekHourMatrix(),
    weekdayHourCounts: weekHourMatrix(),
  }));
  const dayIdx = new Map(days.map((d, i) => [d, i]));
  const binValues: number[][] = models.map(() => new Array(days.length).fill(0));

  let totalCredit = 0;
  const points: ScatterPoint[] = [];
  for (const r of inWindow) {
    const mi = idxOf.get(canonical(r.model));
    if (mi === undefined) continue;
    const a = aggs[mi];
    a.credit += r.credit;
    a.count += 1;
    const h = Math.min(23, Math.max(0, Number(r.requestTime.slice(11, 13)) || 0));
    a.hours[h] += r.credit;
    a.hourCounts[h] += 1;
    const d = r.requestTime.slice(0, 10);
    const di = dayIdx.get(d);
    if (di !== undefined) binValues[mi][di] += r.credit;
    const wd = weekdayOf(d) - 1;
    a.weekdayHours[wd][h] += r.credit;
    a.weekdayHourCounts[wd][h] += 1;
    const mm = Math.min(59, Math.max(0, Number(r.requestTime.slice(14, 16)) || 0));
    points.push({
      model: mi,
      // 多日时横坐标 = 所在日期槽 + 当天时刻占比（保留真实时刻位置，避免点堆在槽中心）
      x: di !== undefined ? (di + (h * 60 + mm) / 1440) / days.length : 0.5,
      y: r.credit,
      label: `${d.slice(5)} ${r.requestTime.slice(11, 16)}`,
      time: r.requestTime,
    });
    totalCredit += r.credit;
  }
  for (const a of aggs) a.avg = a.count ? a.credit / a.count : 0;
  for (const a of aggs) a.share = totalCredit > 0 ? a.credit / totalCredit : 0;

  const trendXs = days.map((d, i) => ({
    pos: days.length === 1 ? 0.5 : i / (days.length - 1),
    full: d,
  }));
  const trendValues = binValues.map((v) => [...v]);

  return {
    singleDay: null,
    models,
    bins: days.map((d) => ({ label: d.slice(5), full: d })),
    binValues,
    trendXs,
    trendValues,
    aggs,
    points,
    totalCredit,
    totalCount: inWindow.length,
  };
}
