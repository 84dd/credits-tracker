/** 产品口径的类型定义。所有日期一律用本地日期字符串 YYYY-MM-DD，不用 Date 做存储。 */

export type ISODate = string;

/** 工作日规则：声明式，可序列化进配置文件 */
export interface WorkdayRule {
  /** weekday = 周一至周五；chinese = 中国法定节假日 + 调休 */
  mode: 'weekday' | 'chinese';
  /** 额外排除（如公司自定假日） */
  excludedDates?: ISODate[];
  /** 额外计入（如周末加班） */
  extraWorkdays?: ISODate[];
}

export interface CycleConfig {
  /** 周期起点（含当天），如 2026-11-19 */
  periodStart: ISODate;
  /** 重置日（不含），如 2026-12-19 */
  periodEnd: ISODate;
  /** 周期总额度，如 10000 */
  totalCredits: number;
  /** 每日工时 */
  dailyHours: number;
  workdayRule: WorkdayRule;
}

/** 周期静态量 */
export interface CycleTotals {
  totalWorkdays: number;
  perWorkday: number;
  perHour: number;
}

export type OnTrackStatus = 'on-track' | 'behind' | 'ahead';

/** 某个日期结束时的累计状态 */
export interface AsOfStats extends CycleTotals {
  asOfDate: ISODate;
  /** 被截断后的实际计算日（超周期时为最后一天） */
  effectiveDate: ISODate;
  elapsedWorkdays: number;
  remainingWorkdays: number;
  /** 已完结工作日（不含今天）——实时折算口径下“应消耗”的主体部分 */
  completedWorkdays: number;
  /** 今天的工时折算比例（0–1）。仅当调用方传入 now 且计算日为今天的工作日时 < 1；否则恒为 1 */
  dayFraction: number;
  shouldConsumed: number;
  targetRemaining: number;
  actualConsumed: number;
  /** 正数=落后，负数=超前 */
  behindCredits: number;
  /** 正数=落后工作日数，负数=超前 */
  behindWorkdays: number;
  /** remaining > totalCredits 时为 true，提示额度可能已变更 */
  exceedsTotal: boolean;
  /** 若要追平，余下每个工作日需额外消耗多少 */
  catchUpPerDay: number;
  status: OnTrackStatus;
  flags: string[];
}

/** 每日达标线的一行 */
export interface DayLine {
  date: ISODate;
  /** 1=周一 … 7=周日 */
  weekday: number;
  isWorkday: boolean;
  /** 是否在周期内 */
  inPeriod: boolean;
  /** 当天是否重置日 */
  isResetDay: boolean;
  /** 截至当天结束的累计工作日 */
  cumulativeWorkdays: number;
  /** 当天结束时的达标剩余上限 */
  targetRemaining: number;
}
