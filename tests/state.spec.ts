import { describe, expect, it } from 'vitest';
import {
  addMonths,
  defaultAccount,
  extractCredits,
  groupUsage,
  hasCreditsContext,
  latestAnchor,
  maskName,
  maskCompany,
  newAnchor,
  rollCycle,
  toCsv,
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

describe('hasCreditsContext：剪贴板语境分级', () => {
  it('账单页明确语境 → 可信', () => {
    expect(hasCreditsContext('累积剩余 8,739.04')).toBe(true);
    expect(hasCreditsContext('月度限额 总量: 10,000 剩余: 8,739.04')).toBe(true);
    expect(hasCreditsContext('CodeBuddy credits: 441.09')).toBe(true);
    expect(hasCreditsContext('剩余积分 43.00')).toBe(true);
  });
  it('弱语境（裸数字、其他应用的余额）→ 需确认', () => {
    expect(hasCreditsContext('43.00')).toBe(false);
    expect(hasCreditsContext('余额 43.00')).toBe(false);
    expect(hasCreditsContext('剩余 43.00')).toBe(false);
    expect(hasCreditsContext('')).toBe(false);
  });
});

describe('extractCredits：从剪贴板文本里认数字', () => {
  it('累积剩余', () => expect(extractCredits('累积剩余 8,739.04', 10000)).toBe(8739.04));
  it('取「剩余」后面的数，而不是总量', () =>
    expect(extractCredits('月度限额 总量: 10,000 剩余: 8,739.04', 10000)).toBe(8739.04));
  it('纯数字', () => expect(extractCredits('8739.04', 10000)).toBe(8739.04));
  it('千分位整数', () => expect(extractCredits('剩余 8,000', 10000)).toBe(8000));
  it('无关文本返回 null', () => expect(extractCredits('今天天气不错', 10000)).toBeNull());
  it('超出额度 1.5 倍的数字被丢弃', () => expect(extractCredits('99999', 10000)).toBeNull());
  it('空串返回 null', () => expect(extractCredits('', 10000)).toBeNull());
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
