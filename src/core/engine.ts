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

/** 工作日的起始时刻：今天按「已过工作时间 / dailyHours」折算应消耗 */
const WORKDAY_START_HOUR = 9;

function localDateOf(d: Date): ISODate {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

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
 *
 * 口径：默认（不传 now）按「计算日整天」算，等价于到当天收工。
 * 传入 now 且计算日恰为今天的工作日时，今天按已过工作时间折算：
 *   应消耗 = 已完结工作日 × 基准 + 今天已过工时比例 × 基准，
 * 早于 9:00 记 0，超过 9:00 + dailyHours 记满，消除“早上看统计却已计入全天”的歧义。
 */
export function calcAsOf(
  config: CycleConfig,
  asOfDate: ISODate,
  remaining: number,
  now?: Date,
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
      completedWorkdays: 0,
      dayFraction: 1,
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

  // 实时折算只发生在「计算日 = 今天的工作日」且调用方给了时钟时；
  // 其余情况（历史/未来/不传 now）todayShare 按整天计，与原口径完全一致
  const effectiveIsWorkday = fn(effective);
  const isToday = now !== undefined && compareDate(effective, localDateOf(now)) === 0;
  const prorating = isToday && effectiveIsWorkday;
  const dayFraction = prorating
    ? Math.max(
        0,
        Math.min(
          1,
          (now.getHours() + now.getMinutes() / 60 - WORKDAY_START_HOUR) /
            Math.max(config.dailyHours, 0.1),
        ),
      )
    : 1;
  const todayShare = effectiveIsWorkday ? dayFraction : 0;
  const shouldConsumed =
    (elapsedWorkdays - (effectiveIsWorkday ? 1 : 0) + todayShare) * totals.perWorkday;
  // 对外语义：只有正在折算时才把今天从“已完结”中拆出去
  const completedWorkdays = prorating ? elapsedWorkdays - 1 : elapsedWorkdays;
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
    completedWorkdays,
    dayFraction,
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
