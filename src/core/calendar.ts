import chineseDaysPkg from 'chinese-days';
import { eachDate, isWeekend } from './date';
import type { ISODate, WorkdayRule } from './types';

/**
 * 工作日判定。两种口径：
 *  - weekday：纯周一至周五，对齐交接文档口径
 *  - chinese：中国法定节假日 + 调休（依赖 chinese-days 的内置数据）
 * 两者都支持额外排除/额外计入，用于公司自有假期或周末加班。
 */

export type WorkdayFn = (date: ISODate) => boolean;

/**
 * chinese-days 是 CommonJS 包。Vitest 会把具名导入自动 interop，
 * 但 Node 原生 ESM（CLI、Tauri 侧）不会，所以这里按运行时形态取一次。
 */
type ChineseDaysModule = { isWorkday?: (date: string) => boolean };

const pkg = chineseDaysPkg as unknown as ChineseDaysModule & { default?: ChineseDaysModule };
const chineseIsWorkdayImpl: ((date: string) => boolean) | undefined =
  typeof pkg.isWorkday === 'function'
    ? pkg.isWorkday
    : typeof pkg.default?.isWorkday === 'function'
      ? pkg.default.isWorkday
      : undefined;

function chineseCalendarIsWorkday(date: ISODate): boolean {
  if (!chineseIsWorkdayImpl) return !isWeekend(date);
  try {
    return chineseIsWorkdayImpl(date);
  } catch {
    // 超出库的数据范围时退回周一至周五，避免整条链路崩掉
    return !isWeekend(date);
  }
}

export function resolveWorkday(rule: WorkdayRule): WorkdayFn {
  const excluded = new Set(rule.excludedDates ?? []);
  const extra = new Set(rule.extraWorkdays ?? []);
  const base = rule.mode === 'chinese' ? chineseCalendarIsWorkday : (d: ISODate) => !isWeekend(d);

  return (date: ISODate) => {
    if (excluded.has(date)) return false;
    if (extra.has(date)) return true;
    return base(date);
  };
}

/** 闭区间 [from, to] 内的工作日数量；from > to 返回 0 */
export function countWorkdays(fn: WorkdayFn, from: ISODate, to: ISODate): number {
  let n = 0;
  for (const date of eachDate(from, to)) {
    if (fn(date)) n += 1;
  }
  return n;
}
