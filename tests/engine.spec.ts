import { describe, expect, it } from 'vitest';
import { buildDailyLines, calcAsOf, calcCycle, classify } from '../src/core/engine';
import type { CycleConfig } from '../src/core/types';

/**
 * 两份基准配置：
 *   doc2025 —— 交接文档第 5 节表格是 2025 年的日期（11.19 周三），逐行对齐用它
 *   cur2026 —— 当前真实周期（11.19 周四、12.19 周六），验证口径随年份自动变化
 */
const doc2025: CycleConfig = {
  periodStart: '2025-11-19',
  periodEnd: '2025-12-19',
  totalCredits: 10000,
  dailyHours: 7.5,
  workdayRule: { mode: 'weekday' },
};

const cur2026: CycleConfig = {
  periodStart: '2026-11-19',
  periodEnd: '2026-12-19',
  totalCredits: 10000,
  dailyHours: 7.5,
  workdayRule: { mode: 'weekday' },
};

describe('周期静态量', () => {
  it('22 个工作日，每工作日 454.55，每小时 60.61', () => {
    const c = calcCycle(doc2025);
    expect(c.totalWorkdays).toBe(22);
    expect(c.perWorkday).toBeCloseTo(454.5454, 3);
    expect(c.perHour).toBeCloseTo(60.6060, 3);
  });

  it('2026 周期同样是 22 个工作日', () => {
    expect(calcCycle(cur2026).totalWorkdays).toBe(22);
  });

  it('排除法定节假日口径下，本周期仍为 22 天（11、12 月无假期）', () => {
    const cfg: CycleConfig = { ...cur2026, workdayRule: { mode: 'chinese' } };
    expect(calcCycle(cfg).totalWorkdays).toBe(22);
  });
});

describe('算例 A：算到 11.26 结束，剩余 8750', () => {
  const s = calcAsOf(cur2026, '2026-11-26', 8750);
  it('已过 6 个工作日', () => expect(s.elapsedWorkdays).toBe(6));
  it('应消耗 2727.27', () => expect(s.shouldConsumed).toBeCloseTo(2727.27, 2));
  it('达标剩余上限 7272.73', () => expect(s.targetRemaining).toBeCloseTo(7272.73, 2));
  it('实际消耗 1250', () => expect(s.actualConsumed).toBeCloseTo(1250, 2));
  it('落后 1477.27 分', () => expect(s.behindCredits).toBeCloseTo(1477.27, 2));
  it('落后 3.25 个工作日', () => expect(s.behindWorkdays).toBeCloseTo(3.25, 2));
  it('判定为落后', () => expect(s.status).toBe('behind'));
});

describe('算例 B：算到 11.27 结束，剩余 8811', () => {
  const s = calcAsOf(cur2026, '2026-11-27', 8811);
  it('已过 7 个工作日', () => expect(s.elapsedWorkdays).toBe(7));
  it('应消耗 3181.82', () => expect(s.shouldConsumed).toBeCloseTo(3181.82, 2));
  it('达标剩余上限 6818.18', () => expect(s.targetRemaining).toBeCloseTo(6818.18, 2));
  it('实际消耗 1189', () => expect(s.actualConsumed).toBeCloseTo(1189, 2));
  it('落后 1992.82 分', () => expect(s.behindCredits).toBeCloseTo(1992.82, 2));
  it('落后 4.38 个工作日', () => expect(s.behindWorkdays).toBeCloseTo(4.38, 2));
  it('还需每个工作日多耗 132.85', () => expect(s.catchUpPerDay).toBeCloseTo(132.85, 2));
});

describe('每日达标线：与文档第 5 节表格逐行对齐（2025 年日期）', () => {
  const expected: Array<[string, number, boolean, number, number]> = [
    ['2025-11-19', 9545.45, true, 1, 3],
    ['2025-11-20', 9090.91, true, 2, 4],
    ['2025-11-21', 8636.36, true, 3, 5],
    ['2025-11-22', 8636.36, false, 3, 6],
    ['2025-11-23', 8636.36, false, 3, 7],
    ['2025-11-24', 8181.82, true, 4, 1],
    ['2025-11-25', 7727.27, true, 5, 2],
    ['2025-11-26', 7272.73, true, 6, 3],
    ['2025-11-27', 6818.18, true, 7, 4],
    ['2025-11-28', 6363.64, true, 8, 5],
    ['2025-11-29', 6363.64, false, 8, 6],
    ['2025-11-30', 6363.64, false, 8, 7],
    ['2025-12-01', 5909.09, true, 9, 1],
    ['2025-12-02', 5454.55, true, 10, 2],
    ['2025-12-03', 5000.0, true, 11, 3],
    ['2025-12-04', 4545.45, true, 12, 4],
    ['2025-12-05', 4090.91, true, 13, 5],
    ['2025-12-06', 4090.91, false, 13, 6],
    ['2025-12-07', 4090.91, false, 13, 7],
    ['2025-12-08', 3636.36, true, 14, 1],
    ['2025-12-09', 3181.82, true, 15, 2],
    ['2025-12-10', 2727.27, true, 16, 3],
    ['2025-12-11', 2272.73, true, 17, 4],
    ['2025-12-12', 1818.18, true, 18, 5],
    ['2025-12-13', 1818.18, false, 18, 6],
    ['2025-12-14', 1818.18, false, 18, 7],
    ['2025-12-15', 1363.64, true, 19, 1],
    ['2025-12-16', 909.09, true, 20, 2],
    ['2025-12-17', 454.55, true, 21, 3],
    ['2025-12-18', 0, true, 22, 4],
  ];

  const lines = buildDailyLines(doc2025);

  it('共 31 行（11.19 至 12.19 含重置日）', () => expect(lines).toHaveLength(31));

  it.each(expected)('%s 达标线 %f 工作日=%s 累计=%i 星期=%i', (date, target, isWorkday, cumulative, weekday) => {
    const line = lines.find((l) => l.date === date)!;
    expect(line).toBeDefined();
    expect(line.targetRemaining).toBeCloseTo(target, 2);
    expect(line.isWorkday).toBe(isWorkday);
    expect(line.cumulativeWorkdays).toBe(cumulative);
    expect(line.weekday).toBe(weekday);
  });

  it('周末与上一个工作日结束持平', () => {
    const fri = lines.find((l) => l.date === '2025-11-21')!;
    const sat = lines.find((l) => l.date === '2025-11-22')!;
    const sun = lines.find((l) => l.date === '2025-11-23')!;
    expect(sat.targetRemaining).toBe(fri.targetRemaining);
    expect(sun.targetRemaining).toBe(fri.targetRemaining);
  });

  it('重置日达标线回到总额度', () => {
    const reset = lines.find((l) => l.date === '2025-12-19')!;
    expect(reset.isResetDay).toBe(true);
    expect(reset.targetRemaining).toBe(10000);
  });
});

describe('2026 真实周期：日期与星期随年份自动变化', () => {
  const lines = buildDailyLines(cur2026);
  const at = (d: string) => lines.find((l) => l.date === d)!;

  it('11.19 是周四，12.19 重置日是周六', () => {
    expect(at('2026-11-19').weekday).toBe(4);
    expect(at('2026-12-19').weekday).toBe(6);
  });

  it('11.21、11.22 是周末，达标线与 11.20 持平', () => {
    expect(at('2026-11-21').isWorkday).toBe(false);
    expect(at('2026-11-22').isWorkday).toBe(false);
    expect(at('2026-11-21').targetRemaining).toBe(at('2026-11-20').targetRemaining);
    expect(at('2026-11-22').targetRemaining).toBe(at('2026-11-20').targetRemaining);
  });

  it('12.18 是周期最后一个工作日，达标线归零', () => {
    expect(at('2026-12-18').isWorkday).toBe(true);
    expect(at('2026-12-18').targetRemaining).toBeCloseTo(0, 6);
  });
});

describe('边界与容差', () => {
  it('目标日早于周期起点：全部归零并打标', () => {
    const s = calcAsOf(cur2026, '2026-11-18', 10000);
    expect(s.elapsedWorkdays).toBe(0);
    expect(s.shouldConsumed).toBe(0);
    expect(s.targetRemaining).toBe(10000);
    expect(s.flags).toContain('周期未开始');
  });

  it('目标日晚于周期末：截断到末个工作日并打标', () => {
    const s = calcAsOf(cur2026, '2026-12-25', 500);
    expect(s.effectiveDate).toBe('2026-12-18');
    expect(s.elapsedWorkdays).toBe(22);
    expect(s.targetRemaining).toBeCloseTo(0, 6);
    expect(s.flags.some((f) => f.includes('周期已结束'))).toBe(true);
  });

  it('剩余刚好等于达标线：判达标，不因浮点误判落后', () => {
    const s = calcAsOf(cur2026, '2026-11-26', 7272.73);
    expect(s.status).toBe('on-track');
    expect(Math.round(s.behindCredits * 100) / 100).toBe(0);
  });

  it('剩余低于达标线：超前消耗，落后为负', () => {
    const s = calcAsOf(cur2026, '2026-11-27', 5000);
    expect(s.status).toBe('ahead');
    expect(s.behindCredits).toBeLessThan(0);
    expect(s.behindWorkdays).toBeLessThan(0);
  });

  it('剩余高于总额度：提示额度可能已变更', () => {
    const s = calcAsOf(cur2026, '2026-11-20', 12000);
    expect(s.exceedsTotal).toBe(true);
    expect(s.flags.some((f) => f.includes('额度可能已变更'))).toBe(true);
  });

  it('周期最后一天落后：标记无法追平', () => {
    const s = calcAsOf(cur2026, '2026-12-18', 3000);
    expect(s.remainingWorkdays).toBe(0);
    expect(s.flags.some((f) => f.includes('无法再追平'))).toBe(true);
  });

  it('额外排除某天：工作日总数与已过天数同步减少', () => {
    const cfg: CycleConfig = {
      ...cur2026,
      workdayRule: { mode: 'weekday', excludedDates: ['2026-11-25'] },
    };
    expect(calcCycle(cfg).totalWorkdays).toBe(21);
    const s = calcAsOf(cfg, '2026-11-25', 10000);
    expect(s.elapsedWorkdays).toBe(4);
  });

  it('额外计入周末：工作日总数增加', () => {
    const cfg: CycleConfig = {
      ...cur2026,
      workdayRule: { mode: 'weekday', extraWorkdays: ['2026-11-21'] },
    };
    expect(calcCycle(cfg).totalWorkdays).toBe(23);
  });
});

describe('classify', () => {
  it('半分以内视为持平', () => {
    expect(classify(0)).toBe('on-track');
    expect(classify(0.004)).toBe('on-track');
    expect(classify(-0.004)).toBe('on-track');
    expect(classify(0.01)).toBe('behind');
    expect(classify(-0.01)).toBe('ahead');
  });
});

describe('calcAsOf：今天的实时工时折算', () => {
  // cur2026：11-19 起 22 个工作日，基准 454.5454…/天；12-17 是第 21 个工作日
  const at = (h: number, m = 0) => calcAsOf(cur2026, '2026-12-17', 441.09, new Date(2026, 11, 17, h, m));
  const per = 10000 / 22;

  it('上午 10:00：今天只计入已过工时 1/7.5', () => {
    const s = at(10);
    expect(s.completedWorkdays).toBe(20);
    expect(s.dayFraction).toBeCloseTo(1 / 7.5, 6);
    expect(s.shouldConsumed).toBeCloseTo(per * (20 + 1 / 7.5), 2);
  });

  it('9 点前记 0：应消耗只含已完结工作日', () => {
    const s = at(8, 30);
    expect(s.dayFraction).toBe(0);
    expect(s.shouldConsumed).toBeCloseTo(per * 20, 2);
  });

  it('超过 9:00 + dailyHours（16:30）记满，与整天口径一致', () => {
    const s = at(17);
    expect(s.dayFraction).toBe(1);
    expect(s.shouldConsumed).toBeCloseTo(per * 21, 2);
  });

  it('同工时的“超前/落后”随之实时变化', () => {
    // 实际消耗恒为 10000 - 441.09 = 9558.91
    expect(at(8, 30).behindCredits).toBeCloseTo(per * 20 - 9558.91, 2);
    expect(at(17).behindCredits).toBeCloseTo(per * 21 - 9558.91, 2);
  });

  it('历史日期不受折算影响：12-16 按整天算', () => {
    const s = calcAsOf(cur2026, '2026-12-16', 441.09, new Date(2026, 11, 17, 10, 0));
    expect(s.elapsedWorkdays).toBe(20);
    expect(s.completedWorkdays).toBe(20);
    expect(s.dayFraction).toBe(1);
    expect(s.shouldConsumed).toBeCloseTo(per * 20, 2);
  });

  it('今天是非工作日（周六）：不折算也不计入', () => {
    const s = calcAsOf(cur2026, '2026-12-12', 441.09, new Date(2026, 11, 12, 10, 0));
    expect(s.elapsedWorkdays).toBe(17);
    expect(s.shouldConsumed).toBeCloseTo(per * 17, 2);
  });

  it('不传 now 保持原口径（整天），兼容旧调用', () => {
    const s = calcAsOf(cur2026, '2026-12-17', 441.09);
    expect(s.shouldConsumed).toBeCloseTo(per * 21, 2);
  });
});
