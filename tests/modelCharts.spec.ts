import { describe, expect, it } from 'vitest';
import { buildChartData, MAX_SERIES, OTHER_COLOR } from '../src/modelCharts';
import type { UsageRow } from '../src/state';

function row(date: string, time: string, model: string, credit: number): UsageRow {
  return {
    credit,
    model,
    client: 'cli',
    agentPurpose: '',
    appType: 'code',
    requestTime: `${date} ${time}:00`,
  };
}

describe('buildChartData 单日', () => {
  const rows = [
    row('2026-12-17', '09:15', 'a', 2),
    row('2026-12-17', '10:30', 'b', 3),
    row('2026-12-17', '10:45', 'a', 1),
    row('2026-12-16', '08:00', 'c', 100),
  ];

  it('分桶为 24 小时，只统计当天', () => {
    const d = buildChartData(rows, '2026-12-17', []);
    expect(d.bins.length).toBe(24);
    expect(d.bins[9].label).toBe('09');
    expect(d.bins[9].full).toBe('09:00–10:00');
    // a 与 b 同为 3 分，平局按名字序
    expect(d.models.map((m) => m.name)).toEqual(['a', 'b']);
  });

  it('趋势点 = 00:00 + 每次请求时刻 + 24:00，累计值不下降', () => {
    const d = buildChartData(rows, '2026-12-17', []);
    expect(d.trendXs.length).toBe(5);
    expect(d.trendXs[0].full).toBe('00:00');
    expect(d.trendXs[4].full).toBe('24:00');
    const ai = d.models.findIndex((m) => m.name === 'a');
    const bi = d.models.findIndex((m) => m.name === 'b');
    expect(d.trendValues[ai][4]).toBe(3);
    expect(d.trendValues[bi][4]).toBe(3);
    expect(d.trendValues[ai][0]).toBe(0);
    for (let i = 1; i < d.trendValues[ai].length; i++) {
      expect(d.trendValues[ai][i]).toBeGreaterThanOrEqual(d.trendValues[ai][i - 1]);
    }
  });

  it('分桶值、聚合值、占比一致', () => {
    const d = buildChartData(rows, '2026-12-17', []);
    const ai = d.models.findIndex((m) => m.name === 'a');
    expect(d.binValues[ai][9]).toBe(2);
    expect(d.binValues[ai][10]).toBe(1);
    expect(d.aggs[ai].credit).toBe(3);
    expect(d.aggs[ai].count).toBe(2);
    expect(d.aggs[ai].avg).toBe(1.5);
    expect(d.aggs[ai].share).toBeCloseTo(0.5);
    expect(d.aggs[ai].hours[9]).toBe(2);
    expect(d.aggs[ai].hourCounts[10]).toBe(1);
    expect(d.totalCredit).toBe(6);
    expect(d.totalCount).toBe(3);
  });

  it('超过 10 个模型时其余合并为「其他」', () => {
    const many: UsageRow[] = [];
    for (let i = 0; i < 12; i++) many.push(row('2026-12-17', `${String(i + 1).padStart(2, '0')}:00`, `m${i}`, i + 1));
    const d = buildChartData(many, '2026-12-17', []);
    expect(d.models.length).toBe(MAX_SERIES + 1);
    const otherIdx = d.models.length - 1;
    expect(d.models[otherIdx].name).toBe('其他');
    expect(d.models[otherIdx].color).toBe(OTHER_COLOR);
    // m0=1、m1=2 被折叠
    expect(d.aggs[otherIdx].credit).toBe(3);
    expect(d.aggs[otherIdx].count).toBe(2);
    expect(d.binValues[otherIdx][1]).toBe(1);
    expect(d.binValues[otherIdx][2]).toBe(2);
  });

  it('当天无记录返回空', () => {
    const d = buildChartData(rows, '2026-12-01', []);
    expect(d.models).toEqual([]);
    expect(d.trendXs).toEqual([]);
    expect(d.points).toEqual([]);
  });

  it('散点：每条请求一个点，x 为当天时刻占比、y 为单次积分', () => {
    const d = buildChartData(rows, '2026-12-17', []);
    expect(d.points.length).toBe(3);
    const ai = d.models.findIndex((m) => m.name === 'a');
    const bi = d.models.findIndex((m) => m.name === 'b');
    const p0 = d.points[0];
    expect(p0.model).toBe(ai);
    expect(p0.y).toBe(2);
    expect(p0.label).toBe('09:15');
    expect(p0.x).toBeCloseTo((9 * 60 + 15) / 1440);
    expect(d.points[1].model).toBe(bi);
    expect(d.points[1].label).toBe('10:30');
    expect(d.points[2].model).toBe(ai);
    expect(d.points[2].y).toBe(1);
  });

  it('热力矩阵：单日的所有请求落在该星期这一行，行列合计与模型聚合一致', () => {
    const d = buildChartData(rows, '2026-12-17', []);
    // 2026-12-17 是周四（下标 3）
    const ai = d.models.findIndex((m) => m.name === 'a');
    const agg = d.aggs[ai];
    expect(agg.weekdayHours.length).toBe(7);
    expect(agg.weekdayHours.every((r) => r.length === 24)).toBe(true);
    expect(agg.weekdayHours[3][9]).toBe(2);
    expect(agg.weekdayHours[3][10]).toBe(1);
    expect(agg.weekdayHourCounts[3][9]).toBe(1);
    expect(agg.weekdayHourCounts[3][10]).toBe(1);
    // 其余星期为 0
    for (let wd = 0; wd < 7; wd++) {
      if (wd === 3) continue;
      expect(agg.weekdayHours[wd].every((v) => v === 0)).toBe(true);
    }
    // 每行合计 = 该模型的 hours
    for (let h = 0; h < 24; h++) {
      const colSum = agg.weekdayHours.reduce((n, r) => n + r[h], 0);
      expect(colSum).toBe(agg.hours[h]);
    }
  });
});

describe('buildChartData 多日', () => {
  const rows = [
    row('2026-12-15', '09:00', 'a', 5),
    row('2026-12-17', '10:00', 'a', 2),
    row('2026-12-17', '11:00', 'b', 4),
    row('2026-12-10', '09:00', 'z', 99),
  ];
  const days = ['2026-12-15', '2026-12-16', '2026-12-17'];

  it('分桶为各天并补零，趋势值等于每日值', () => {
    const d = buildChartData(rows, null, days);
    expect(d.bins.map((b) => b.label)).toEqual(['12-15', '12-16', '12-17']);
    expect(d.bins.map((b) => b.full)).toEqual(days);
    const ai = d.models.findIndex((m) => m.name === 'a');
    expect(d.binValues[ai]).toEqual([5, 0, 2]);
    expect(d.trendValues[ai]).toEqual([5, 0, 2]);
    expect(d.trendXs.map((x) => x.full)).toEqual(days);
    expect(d.trendXs[0].pos).toBe(0);
    expect(d.trendXs[2].pos).toBe(1);
  });

  it('窗口外数据不计入；聚合按小时统计', () => {
    const d = buildChartData(rows, null, days);
    expect(d.totalCredit).toBe(11);
    expect(d.totalCount).toBe(3);
    expect(d.models.map((m) => m.name)).toEqual(['a', 'b']);
    const ai = d.models.findIndex((m) => m.name === 'a');
    expect(d.aggs[ai].credit).toBe(7);
    expect(d.aggs[ai].count).toBe(2);
    expect(d.aggs[ai].hours[9]).toBe(5);
    expect(d.aggs[ai].hours[10]).toBe(2);
  });

  it('单日窗口只有一个点时 pos=0.5', () => {
    const d = buildChartData(rows, null, ['2026-12-15']);
    expect(d.trendXs.length).toBe(1);
    expect(d.trendXs[0].pos).toBe(0.5);
  });

  it('窗口内无记录返回空', () => {
    const d = buildChartData(rows, null, ['2026-12-01']);
    expect(d.models).toEqual([]);
    expect(d.bins).toEqual([]);
    expect(d.points).toEqual([]);
  });

  it('散点：多日横坐标按日期槽内真实时刻分布', () => {
    const d = buildChartData(rows, null, days);
    expect(d.points.length).toBe(3);
    // 12-15 09:00 → 第 0 天槽内 (9*60)/1440
    const p0 = d.points.find((p) => p.label === '12-15 09:00');
    expect(p0).toBeTruthy();
    expect(p0!.x).toBeCloseTo((0 + (9 * 60) / 1440) / 3);
    expect(p0!.y).toBe(5);
    const p2 = d.points.find((p) => p.label === '12-17 11:00');
    expect(p2!.x).toBeCloseTo((2 + (11 * 60) / 1440) / 3);
  });

  it('热力矩阵：多日按各自星期归行', () => {
    const d = buildChartData(rows, null, days);
    const ai = d.models.findIndex((m) => m.name === 'a');
    const agg = d.aggs[ai];
    // 2026-12-15 周二（1），2026-12-17 周四（3）
    expect(agg.weekdayHours[1][9]).toBe(5);
    expect(agg.weekdayHours[3][10]).toBe(2);
    expect(agg.weekdayHourCounts[1][9]).toBe(1);
    expect(agg.weekdayHourCounts[3][10]).toBe(1);
    // 未出现过的星期保持全零
    expect(agg.weekdayHours[0].every((v) => v === 0)).toBe(true);
  });
});
