import type { ISODate } from './types';

/**
 * 日期工具。全部基于 UTC 零点做算术，避开本地时区与夏令时；
 * 输入输出始终是 'YYYY-MM-DD' 字符串，不把 Date 泄漏给调用方。
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function assertDate(value: string): ISODate {
  const m = DATE_RE.exec(value);
  if (!m) throw new Error(`日期格式非法，应为 YYYY-MM-DD：${value}`);
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (dt.getUTCFullYear() !== +y || dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d) {
    throw new Error(`日期不存在：${value}`);
  }
  return value;
}

export function toUTC(iso: ISODate): Date {
  const [, y, m, d] = DATE_RE.exec(assertDate(iso))!;
  return new Date(Date.UTC(+y, +m - 1, +d));
}

export function fromUTC(date: Date): ISODate {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(iso: ISODate, days: number): ISODate {
  const dt = toUTC(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return fromUTC(dt);
}

/** 1=周一 … 7=周日 */
export function weekdayOf(iso: ISODate): number {
  const day = toUTC(iso).getUTCDay();
  return day === 0 ? 7 : day;
}

export function isWeekend(iso: ISODate): boolean {
  return weekdayOf(iso) >= 6;
}

/** a<b 返回负数，相等 0，a>b 正数 */
export function compareDate(a: ISODate, b: ISODate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 闭区间 [from, to] 的所有日期；from > to 时返回空数组 */
export function eachDate(from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  let cur = from;
  while (compareDate(cur, to) <= 0) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

export function minDate(a: ISODate, b: ISODate): ISODate {
  return compareDate(a, b) <= 0 ? a : b;
}

export function maxDate(a: ISODate, b: ISODate): ISODate {
  return compareDate(a, b) >= 0 ? a : b;
}

/** 展示用：保留两位小数，只在出口调用，绝不在计算中途取整 */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function fmtNumber(value: number, digits = 2): string {
  return value.toFixed(digits);
}

export const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'] as const;

export function weekdayCn(iso: ISODate): string {
  return `周${WEEKDAY_CN[weekdayOf(iso) - 1]}`;
}
