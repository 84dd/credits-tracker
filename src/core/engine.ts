import { countWorkdays, resolveWorkday } from './calendar';
import { addDays, compareDate, eachDate, minDate, round2, weekdayOf } from './date';
import type {
  AsOfStats,
  CycleConfig,
  CycleTotals,
  DayLine,
  ISODate,
  OnTrackStatus,
} from './types';

/** 半分容差：小于 0.005 分视为相等，避免 7272.73 与 7272.7272… 被判成落后 */
const CREDIT_EPS = 0.005;

export function periodLastDay(config: CycleConfig): ISODate {
  return addDays(config.periodEnd, -1);
}

/** 周期静态量：工作日总数 / 每工作日应消耗 / 每小时应消耗 */
export function calcCycle(config: CycleConfig): CycleTotals {
  const fn = resolveWorkday(config.workdayRule);
  const totalWorkdays = countWorkdays(fn, config.periodStart, periodLastDay(config));
  const perWorkday = totalWorkdays > 0 ? config.totalCredits / totalWorkdays : 0;
  const perHour = config.dailyHours > 0 ? perWorkday / config.dailyHours : 0;
  return { totalWorkdays, perWorkday, perHour };
}

/** 把「落后积分」翻译成状态；先按两位小数取整再比较 */
export function classify(behindCredits: number): OnTrackStatus {
  const v = round2(behindCredits);
  if (v > CREDIT_EPS) return 'behind';
  if (v < -CREDIT_EPS) return 'ahead';
  return 'on-track';
}

/**
 * 算到某天结束的累计状态（对应交接文档 3.1–3.6）。
 * 边界：早于起点归零；晚于周期末按末个工作日截断并打标。
 */
export function calcAsOf(
  config: CycleConfig,
  asOfDate: ISODate,
  remaining: number,
): AsOfStats {
  const totals = calcCycle(config);
  const last = periodLastDay(config);
  const flags: string[] = [];

  if (compareDate(asOfDate, config.periodStart) < 0) {
    flags.push('周期未开始');
    return {
      ...totals,
      asOfDate,
      effectiveDate: config.periodStart,
      elapsedWorkdays: 0,
      remainingWorkdays: totals.totalWorkdays,
      shouldConsumed: 0,
      targetRemaining: config.totalCredits,
      actualConsumed: 0,
      behindCredits: 0,
      behindWorkdays: 0,
      exceedsTotal: remaining > config.totalCredits + CREDIT_EPS,
      catchUpPerDay: 0,
      status: 'on-track',
      flags,
    };
  }

  let effective = asOfDate;
  if (compareDate(asOfDate, last) > 0) {
    effective = last;
    flags.push('周期已结束，按末个工作日计算');
  }

  const fn = resolveWorkday(config.workdayRule);
  const elapsedWorkdays = countWorkdays(fn, config.periodStart, effective);
  const shouldConsumed = elapsedWorkdays * totals.perWorkday;
  const targetRemaining = config.totalCredits - shouldConsumed;
  const actualConsumed = config.totalCredits - remaining;
  const behindCredits = shouldConsumed - actualConsumed;
  const remainingWorkdays = Math.max(0, totals.totalWorkdays - elapsedWorkdays);

  const exceedsTotal = remaining > config.totalCredits + CREDIT_EPS;
  if (exceedsTotal) flags.push('剩余高于周期总额度，额度可能已变更');

  if (round2(behindCredits) > CREDIT_EPS && remainingWorkdays === 0) {
    flags.push('周期内已无剩余工作日，无法再追平');
  }

  return {
    ...totals,
    asOfDate,
    effectiveDate: effective,
    elapsedWorkdays,
    remainingWorkdays,
    shouldConsumed,
    targetRemaining,
    actualConsumed,
    behindCredits,
    behindWorkdays: totals.perWorkday > 0 ? behindCredits / totals.perWorkday : 0,
    exceedsTotal,
    catchUpPerDay:
      behindCredits > CREDIT_EPS && remainingWorkdays > 0
        ? behindCredits / remainingWorkdays
        : 0,
    status: classify(behindCredits),
    flags,
  };
}

/**
 * 生成每日达标剩余线（对应交接文档第 5 节）。
 * 周末不消耗 → 与上一个工作日结束相同，由「累计工作日不变」自然得出。
 * 重置日单列：达标线回到总额度。
 */
export function buildDailyLines(
  config: CycleConfig,
  from: ISODate = config.periodStart,
  to: ISODate = config.periodEnd,
): DayLine[] {
  const totals = calcCycle(config);
  const fn = resolveWorkday(config.workdayRule);
  const last = periodLastDay(config);

  return eachDate(from, to).map<DayLine>((date) => {
    const isResetDay = date === config.periodEnd;
    const inPeriod =
      compareDate(date, config.periodStart) >= 0 && compareDate(date, last) <= 0;

    if (isResetDay) {
      return {
        date,
        weekday: weekdayOf(date),
        isWorkday: fn(date),
        inPeriod: false,
        isResetDay: true,
        cumulativeWorkdays: 0,
        targetRemaining: config.totalCredits,
      };
    }

    const upto = minDate(date, last);
    const cumulativeWorkdays =
      compareDate(upto, config.periodStart) < 0
        ? 0
        : countWorkdays(fn, config.periodStart, upto);

    return {
      date,
      weekday: weekdayOf(date),
      isWorkday: inPeriod && fn(date),
      inPeriod,
      isResetDay: false,
      cumulativeWorkdays,
      targetRemaining: config.totalCredits - cumulativeWorkdays * totals.perWorkday,
    };
  });
}

/** 单日对照：实际剩余 vs 当天达标线 */
export function evaluateDay(line: DayLine, remaining: number, totalCredits: number) {
  const behindCredits = line.targetRemaining - remaining;
  return {
    behindCredits,
    behindWorkdays: 0,
    status: classify(behindCredits),
    overTotal: remaining > totalCredits + CREDIT_EPS,
  };
}
