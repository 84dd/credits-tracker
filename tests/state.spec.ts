import { describe, expect, it } from 'vitest';
import {
  addMonths,
  applyKnownCycleTotals,
  archiveCycle,
  backfillCycles,
  KNOWN_CYCLE_TOTALS,
  defaultAccount,
  groupUsage,
  latestAnchor,
  maskName,
  maskCompany,
  newAnchor,
  rollCycle,
  snapshotFromHistory,
  toCsv,
  updateArchivedTotal,
  upsertAnchor,
  type AppState,
} from '../src/state';
import type { CycleConfig } from '../src/core/types';

const baseConfig: CycleConfig = {
  periodStart: '2026-11-19',
  periodEnd: '2026-12-19',
  totalCredits: 10000,
  dailyHours: 7.5,
  workdayRule: { mode: 'weekday' },
};

describe('addMonths', () => {
  it('正常跨月', () => expect(addMonths('2026-11-19', 1)).toBe('2026-12-19'));
  it('跨年', () => expect(addMonths('2026-12-19', 1)).toBe('2027-01-19'));
  it('月末夹到目标月最后一天', () => expect(addMonths('2026-01-31', 1)).toBe('2026-02-28'));
  it('闰年二月', () => expect(addMonths('2028-01-31', 1)).toBe('2028-02-29'));
});

describe('rollCycle', () => {
  it('未到重置日不滚动', () => {
    const r = rollCycle(baseConfig, '2026-12-18');
    expect(r.rolled).toBe(false);
    expect(r.config.periodStart).toBe('2026-11-19');
  });

  it('到重置日滚到下一周期', () => {
    const r = rollCycle(baseConfig, '2026-12-19');
    expect(r.rolled).toBe(true);
    expect(r.config.periodStart).toBe('2026-12-19');
    expect(r.config.periodEnd).toBe('2027-01-19');
  });

  it('跨多个月一次滚到位', () => {
    const r = rollCycle(baseConfig, '2027-03-05');
    expect(r.config.periodStart).toBe('2027-02-19');
    expect(r.config.periodEnd).toBe('2027-03-19');
  });

  it('滚动不改变额度与工时', () => {
    const r = rollCycle(baseConfig, '2027-01-01');
    expect(r.config.totalCredits).toBe(10000);
    expect(r.config.dailyHours).toBe(7.5);
  });
});

describe('快照读取与写入', () => {
  const account = {
    ...defaultAccount('uid-1'),
    anchors: [
      { ...newAnchor('2026-11-20', 9000, 'manual'), recordedAt: 1 },
      { ...newAnchor('2026-11-25', 8600, 'auto'), recordedAt: 2 },
      { ...newAnchor('2026-11-27', 8811, 'manual'), recordedAt: 3 },
    ],
  };

  it('取当天或之前最近的一条', () => {
    expect(latestAnchor(account, '2026-11-26')!.remaining).toBe(8600);
    expect(latestAnchor(account, '2026-11-27')!.remaining).toBe(8811);
    expect(latestAnchor(account, '2026-12-10')!.remaining).toBe(8811);
  });

  it('早于所有快照时返回空', () => {
    expect(latestAnchor(account, '2026-11-19')).toBeNull();
  });

  it('同一天重复写入只保留最新一条', () => {
    const next = upsertAnchor(account, { ...newAnchor('2026-11-25', 8000, 'manual'), recordedAt: 9 });
    expect(next.anchors.filter((a) => a.date === '2026-11-25')).toHaveLength(1);
    expect(latestAnchor(next, '2026-11-25')!.remaining).toBe(8000);
  });

  it('写入后按日期升序', () => {
    const next = upsertAnchor(account, newAnchor('2026-11-21', 9500, 'manual'));
    const dates = next.anchors.map((a) => a.date);
    expect([...dates].sort()).toEqual(dates);
  });
});


describe('groupUsage：按维度聚合请求明细', () => {
  const rows = [
    { credit: 9.85, model: 'glm-5.3-flash', client: 'CodeBuddyIDE', agentPurpose: 'chat', appType: 'codebuddy', requestTime: '' },
    { credit: 2.0, model: 'glm-5.3-flash', client: 'CodeBuddyIDE', agentPurpose: '', appType: 'codebuddy', requestTime: '' },
    { credit: 90.0, model: 'deepseek-v4.1', client: 'VSCode', agentPurpose: 'agent', appType: 'codebuddy', requestTime: '' },
  ];
  it('按模型聚合且降序', () => {
    expect(groupUsage(rows, 'model')).toEqual([
      { name: 'deepseek-v4.1', count: 1, credit: 90, last: '' },
      { name: 'glm-5.3-flash', count: 2, credit: 11.85, last: '' },
    ]);
  });
  it('按客户端聚合', () => {
    expect(groupUsage(rows, 'client').map((g) => g.name)).toEqual(['VSCode', 'CodeBuddyIDE']);
  });
  it('空用途归为未标注', () => {
    expect(groupUsage(rows, 'agentPurpose').map((g) => [g.name, g.count])).toEqual([
      ['agent', 1],
      ['chat', 1],
      ['未标注', 1],
    ]);
  });
});

describe('maskName：姓名全部隐藏', () => {
  it('三字人名', () => expect(maskName('张三丰')).toBe('***'));
  it('两字人名', () => expect(maskName('张三')).toBe('**'));
  it('邮箱不泄露字符', () => expect(maskName('developer@example.com')).toBe('********'));
  it('空串', () => expect(maskName('')).toBe(''));
});

describe('maskCompany：公司留前两字', () => {
  it('长公司名', () => expect(maskCompany('深圳市示例科技有限公司')).toBe('深圳****'));
  it('短名全遮', () => expect(maskCompany('示例')).toBe('**'));
  it('空串', () => expect(maskCompany('')).toBe(''));
});

describe('toCsv', () => {
  it('逗号与引号需要转义', () => {
    const csv = toCsv([{ a: 'x,y', b: 'he said "hi"' }], ['a', 'b']);
    expect(csv).toBe('a,b\n"x,y","he said ""hi"""');
  });

  it('空值留空', () => {
    const csv = toCsv([{ a: '1' }], ['a', 'b']);
    expect(csv).toBe('a,b\n1,');
  });
});

describe('AppState 形态', () => {
  it('默认账号计入统计且周期为空快照', () => {
    const account = defaultAccount('uid-1');
    expect(account.tracked).toBe(true);
    expect(account.anchors).toHaveLength(0);
    expect(account.config.totalCredits).toBe(10000);
  });

  it('状态可序列化往返', () => {
    const state: AppState = {
      version: 1,
      activeUid: 'uid-1',
      accounts: { 'uid-1': defaultAccount('uid-1') },
    };
    const parsed = JSON.parse(JSON.stringify(state)) as AppState;
    expect(parsed.accounts['uid-1'].config.periodStart).toBe('2026-11-19');
  });
});

describe('历史周期归档', () => {
  const cycle: CycleConfig = { ...baseConfig, periodStart: '2026-12-19', periodEnd: '2027-01-19', totalCredits: 12000 };

  it('归档旧周期并按 periodStart 去重', () => {
    const anchors = [newAnchor('2026-12-01', 5000, 'auto')];
    const first = archiveCycle(undefined, baseConfig, anchors);
    expect(first).toHaveLength(1);
    expect(first[0].config.periodStart).toBe('2026-11-19');
    expect(first[0].anchors).toHaveLength(1);
    expect(first[0].estimatedTotal).toBeFalsy();
    const second = archiveCycle(first, baseConfig, [newAnchor('2026-12-02', 4000, 'auto')]);
    expect(second).toHaveLength(1);
    expect(second[0].anchors[0].date).toBe('2026-12-02');
  });

  it('用逐日历史重建周期快照：逐日累计、剩余递减', () => {
    const snap = snapshotFromHistory(baseConfig, {
      '2026-11-19': 100,
      '2026-11-20': 200,
    });
    expect(snap.config.periodStart).toBe('2026-11-19');
    expect(snap.estimatedTotal).toBe(true);
    expect(snap.anchors[0].remaining).toBe(9900);
    expect(snap.anchors[1].remaining).toBe(9700);
    // 周期末（12-18）时累计 = 300
    const last = snap.anchors[snap.anchors.length - 1];
    expect(last.date).toBe('2026-12-18');
    expect(last.remaining).toBe(9700);
  });

  it('回填历史周期：只补逐日历史覆盖到的周期', () => {
    const history = {
      '2026-11-19': 100,
      '2026-11-20': 200,
      '2026-12-19': 50,
      '2026-12-20': 60,
    };
    const cycles = backfillCycles(cycle, history, undefined);
    // 当前周期 12-19 起，往前补 11-19 ~ 12-19 一个周期
    expect(cycles).toHaveLength(1);
    expect(cycles[0].config.periodStart).toBe('2026-11-19');
    expect(cycles[0].config.periodEnd).toBe('2026-12-19');
    // 再跑一次不会重复补
    const again = backfillCycles(cycle, history, cycles);
    expect(again).toHaveLength(1);
  });

  it('历史只有当前周期内的数据时不回填上一周期', () => {
    const history = { '2026-12-20': 10, '2026-12-21': 20 };
    expect(backfillCycles(cycle, history, undefined)).toHaveLength(0);
  });

  it('中间有空周期时跳过该周期，继续往前找有数据的周期', () => {
    const history = { '2026-08-27': 100, '2026-12-20': 10 };
    const cycles = backfillCycles(cycle, history, undefined);
    // 11-19 / 10-19 / 09-19 周期都没有记录，只有 08-19 周期有
    expect(cycles.map((c) => c.config.periodStart)).toEqual(['2026-08-19']);
  });

  it('早期数据从月中开始时，该周期也回填（如 8-27 起有记录）', () => {
    // 当前周期 12-19 起，历史从 08-27 开始（落在 08-19 ~ 09-19 周期中段）
    const history = {
      '2026-08-27': 100,
      '2026-09-10': 200,
      '2026-10-05': 30,
      '2026-10-20': 50,
      '2026-11-20': 60,
      '2026-12-20': 10,
    };
    const cycles = backfillCycles(cycle, history, undefined);
    expect(cycles.map((c) => c.config.periodStart)).toEqual([
      '2026-08-19',
      '2026-09-19',
      '2026-10-19',
      '2026-11-19',
    ]);
    // 8-19 ~ 8-26 没有记录 → 累计 0，剩余 = 总额度
    const aug = cycles[0];
    expect(aug.anchors[0].date).toBe('2026-08-19');
    expect(aug.anchors[0].remaining).toBe(aug.config.totalCredits);
    const idx = aug.anchors.findIndex((a) => a.date === '2026-08-27');
    expect(aug.anchors[idx].remaining).toBe(aug.config.totalCredits - 100);
  });

  it('修正历史周期总额度：估算快照按新额度重算', () => {
    const cycles = backfillCycles(cycle, { '2026-11-19': 100 }, undefined);
    const updated = updateArchivedTotal(cycles, '2026-11-19', 20000, { '2026-11-19': 100 });
    expect(updated[0].config.totalCredits).toBe(20000);
    expect(updated[0].anchors[0].remaining).toBe(19900);
    expect(updated[0].estimatedTotal).toBe(true);
  });
});

describe('已确认的历史周期总额度', () => {
  it('KNOWN_CYCLE_TOTALS 覆盖 8~11 月四个周期', () => {
    expect(KNOWN_CYCLE_TOTALS['2026-08-19']).toBe(4000);
    expect(KNOWN_CYCLE_TOTALS['2026-09-19']).toBe(4000);
    expect(KNOWN_CYCLE_TOTALS['2026-10-19']).toBe(10000);
    expect(KNOWN_CYCLE_TOTALS['2026-11-19']).toBe(12000);
  });

  it('回填时已确认的周期直接用确认额度并标记 totalKnown', () => {
    const history = {
      '2026-08-27': 100,
      '2026-10-20': 50,
      '2026-11-20': 60,
      '2026-12-20': 10,
    };
    const cycles = backfillCycles({ ...baseConfig, periodStart: '2026-12-19', periodEnd: '2027-01-19', totalCredits: 12000 }, history, undefined);
    const aug = cycles.find((c) => c.config.periodStart === '2026-08-19')!;
    expect(aug.config.totalCredits).toBe(4000);
    expect(aug.totalKnown).toBe(true);
    const oct = cycles.find((c) => c.config.periodStart === '2026-10-19')!;
    expect(oct.config.totalCredits).toBe(10000);
    expect(oct.totalKnown).toBe(true);
    // 8-27 有 100 分 → 剩余 3900
    const idx = aug.anchors.findIndex((a) => a.date === '2026-08-27');
    expect(aug.anchors[idx].remaining).toBe(3900);
  });

  it('applyKnownCycleTotals 把已存在的估算周期校准成确认额度（幂等）', () => {
    const history = { '2026-11-19': 100 };
    const est = backfillCycles(
      { ...baseConfig, periodStart: '2026-12-19', periodEnd: '2027-01-19', totalCredits: 12000 },
      { ...history, '2026-11-20': 50, '2026-12-20': 10 },
      undefined,
    );
    const fixed = applyKnownCycleTotals(est, history)!;
    const nov = fixed.find((c) => c.config.periodStart === '2026-11-19')!;
    expect(nov.config.totalCredits).toBe(12000);
    expect(nov.totalKnown).toBe(true);
    expect(nov.anchors[0].remaining).toBe(11900);
    // 再跑一次返回同一引用（不重复重建）
    expect(applyKnownCycleTotals(fixed, history)).toBe(fixed);
  });
});
