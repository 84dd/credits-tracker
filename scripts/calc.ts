#!/usr/bin/env tsx
/**
 * calc.ts — 命令行版达标计算
 *
 * 用法：
 *   npm run calc -- --date 2026-11-27 --remaining 8811
 *   npm run calc -- --date 2026-11-26 --remaining 8750 --table
 *   npm run calc -- --date 2026-11-27 --remaining 8811 --holidays
 */

import { buildDailyLines, calcAsOf, calcCycle } from '../src/core/engine';
import { fmtNumber, weekdayCn } from '../src/core/date';
import type { CycleConfig, ISODate } from '../src/core/types';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback;
}

const flag = (name: string) => process.argv.includes(`--${name}`);

const today = new Date();
const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const date = arg('date', iso(today)) as ISODate;
const remaining = Number(arg('remaining'));
if (!Number.isFinite(remaining)) {
  console.error('缺少 --remaining（当前剩余积分）');
  process.exit(1);
}

const config: CycleConfig = {
  periodStart: arg('start', '2026-11-19') as ISODate,
  periodEnd: arg('end', '2026-12-19') as ISODate,
  totalCredits: Number(arg('total', '10000')),
  dailyHours: Number(arg('hours', '7.5')),
  workdayRule: flag('holidays') ? { mode: 'chinese' } : { mode: 'weekday' },
};

const t = calcCycle(config);
const s = calcAsOf(config, date, remaining);

console.log('');
console.log(`周期        ${config.periodStart} → ${config.periodEnd}（重置）`);
console.log(`工作日口径  ${config.workdayRule.mode === 'chinese' ? '法定节假日 + 调休' : '周一至周五'}`);
console.log(`工作日总数  ${t.totalWorkdays} 天`);
console.log(`每工作日    ${fmtNumber(t.perWorkday)} 分 / 每小时 ${fmtNumber(t.perHour)} 分`);
console.log('─'.repeat(52));
console.log(`算到        ${s.effectiveDate} ${weekdayCn(s.effectiveDate)} 结束`);
console.log(`已过工作日  ${s.elapsedWorkdays} 天`);
console.log(`应消耗      ${fmtNumber(s.shouldConsumed)} 分`);
console.log(`达标上限    ${fmtNumber(s.targetRemaining)} 分（剩余不高于此值才算达标）`);
console.log(`实际消耗    ${fmtNumber(s.actualConsumed)} 分`);
console.log(`落后积分    ${fmtNumber(s.behindCredits)} 分`);
console.log(`落后工作日  ${fmtNumber(s.behindWorkdays)} 天`);

const label =
  s.status === 'behind' ? '落后' : s.status === 'ahead' ? '超前消耗' : '刚好达标';
console.log(`结论        ${label}`);

if (s.catchUpPerDay > 0) {
  console.log(`追平建议    余下 ${s.remainingWorkdays} 个工作日，每天需多消耗 ${fmtNumber(s.catchUpPerDay)} 分`);
}
for (const f of s.flags) console.log(`提示        ${f}`);

if (flag('table')) {
  console.log('\n每日达标剩余线');
  console.log('─'.repeat(52));
  console.log('日期          星期  工作日   达标上限');
  for (const line of buildDailyLines(config)) {
    const mark = line.isResetDay ? '重置' : line.isWorkday ? ' 是 ' : ' —  ';
    console.log(
      `${line.date}  ${weekdayCn(line.date)}   ${mark}  ${fmtNumber(line.targetRemaining).padStart(9)}`,
    );
  }
}
console.log('');
