import { useEffect, useState } from 'react';
import { weekdayCn, weekdayOf } from '../core/date';
import type { DayLine, ISODate } from '../core/types';
import type { Anchor } from '../state';
import HoverTip from './HoverTip';

const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

const compact = (n: number) => Math.round(n).toLocaleString('zh-CN');

const GREEN = '#1d9e75';
const RED = '#a32d2d';
const PURPLE = '#8b5cf6';

interface Props {
  lines: DayLine[];
  anchors: Anchor[];
  total: number;
  /** 追平节奏下的每日目标 = 基准 + 追平 */
  dailyTarget: number;
  asOf: ISODate;
  /** 真实今天（YYYY-MM-DD）；只有计算日期就是今天时才标「今天」 */
  today?: string;
  /** 查看的是历史周期：不标记「今天」（避免把周期最后一天误标成今天） */
  past?: boolean;
  /** 周期已结束：最后一天不再显示「待消耗」，按实际数据展示 */
  ended?: boolean;
  /** 点击某天时回调（用于让模型构成等区块跟随） */
  onSelectDate: (date: string) => void;
  /** 当前选中的日期（高亮） */
  selectedDate: string | null;
  onExport: () => void;
}

/** 发散色阶：以每日目标为原点，越红越落后、越绿越超前，浅色 = 接近目标 */
function cellColors(
  used: number,
  ratio: number,
  isWorkday: boolean,
): { bg: string; fg: string; sub: string; dark: boolean } {
  if (!isWorkday) {
    return used > 0
      ? { bg: 'rgba(139, 92, 246, 0.14)', fg: PURPLE, sub: PURPLE, dark: false }
      : { bg: 'rgba(0, 0, 0, 0.018)', fg: 'var(--text-3)', sub: 'var(--text-3)', dark: false };
  }
  if (used <= 0) {
    // 零消耗单独用中性灰：不是「落后最深」，而是「这天没有记录」
    return { bg: 'rgba(0, 0, 0, 0.03)', fg: 'var(--text-3)', sub: 'var(--text-3)', dark: false };
  }
  if (ratio >= 1) {
    // 达标：1 倍时浅绿，2 倍及以上最深
    const a = 0.16 + 0.44 * Math.min(1, ratio - 1);
    const dark = a >= 0.42;
    return {
      bg: `rgba(29, 158, 117, ${a.toFixed(2)})`,
      fg: dark ? '#ffffff' : '#166b50',
      sub: dark ? 'rgba(255, 255, 255, 0.82)' : 'rgba(22, 107, 80, 0.85)',
      dark,
    };
  }
  // 未达：越接近 0 越红，接近目标时很浅
  const deficit = 1 - ratio;
  const a = 0.06 + 0.38 * deficit;
  const dark = a >= 0.36;
  return {
    bg: `rgba(163, 45, 45, ${a.toFixed(2)})`,
    fg: dark ? '#ffffff' : '#8f2a2a',
    sub: dark ? 'rgba(255, 255, 255, 0.8)' : 'rgba(143, 42, 42, 0.8)',
    dark,
  };
}

/** 两个月并排的日历：每格用发散色阶表示当天消耗相对每日目标的达成度 */
export default function CalendarBoard({
  lines,
  anchors,
  total,
  dailyTarget,
  asOf,
  today: realToday,
  past = false,
  ended = false,
  onSelectDate,
  selectedDate,
  onExport,
}: Props) {
  if (lines.length === 0) return null;

  const byDate = new Map(lines.map((l) => [l.date, l]));
  const byAnchor = new Map(anchors.map((a) => [a.date, a]));
  const months = Array.from(new Set(lines.map((l) => l.date.slice(0, 7))));

  const sorted = [...anchors].sort((a, b) => a.date.localeCompare(b.date));
  const usedByDate = new Map<string, number>();
  /** 当天开始前的余额（前一日结束时的剩余） */
  const startByDate = new Map<string, number>();
  sorted.forEach((a, i) => {
    const prev = i === 0 ? total : sorted[i - 1].remaining;
    startByDate.set(a.date, prev);
    usedByDate.set(a.date, Math.max(0, prev - a.remaining));
  });

  const target = Math.max(dailyTarget, 0.0001);

  /** 区间文案（不含重置日） */
  const periodEnd = lines.length > 1 ? lines[lines.length - 2].date : lines[0].date;

  /** 当前悬停的格子（日期 + 视口矩形），用于渲染美化提示 */
  const [hover, setHover] = useState<{ date: string; rect: DOMRect } | null>(null);

  // 页面滚动时关闭提示，避免提示框停留在旧位置
  useEffect(() => {
    if (!hover) return;
    const close = () => setHover(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [hover]);

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-title-group">
          <span className="card-title">每日明细</span>
          <span className="card-note">
            {lines[0].date.slice(5)} ~ {periodEnd.slice(5)} · 每日目标 {dailyTarget.toFixed(2)} 分
          </span>
        </div>
        <button className="link" onClick={onExport}>
          导出 CSV
        </button>
      </div>

      <div className="cal-board">
        {months.map((month) => {
          const [y, m] = month.split('-').map(Number);
          const firstWeekday = weekdayOf(`${month}-01`);
          const dayCount = new Date(Date.UTC(y, m, 0)).getUTCDate();
          const blanks = Array.from({ length: firstWeekday - 1 }, (_, i) => i);

          /** 本周期内当月的工作日总数（含未来） */
          const monthWorkdays = lines.filter(
            (l) => l.date.startsWith(month) && l.inPeriod && l.isWorkday,
          ).length;
          /** 截至 asOf 的当月累计：实际消耗 vs 已过工作日目标 */
          const elapsed = lines.filter(
            (l) => l.date.startsWith(month) && l.inPeriod && l.isWorkday && l.date <= asOf,
          );
          const monthUsed = lines
            .filter((l) => l.date.startsWith(month) && l.inPeriod && l.date <= asOf)
            .reduce((n, l) => n + (usedByDate.get(l.date) ?? 0), 0);
          const monthTarget = elapsed.length * target;

          return (
            <div className="cal-month" key={month}>
              <div className="cal-month-head">
                <span>
                  {y} 年 {m} 月
                </span>
                <span className="card-note cal-month-note">
                  <span className="cal-month-wd">工作日 {monthWorkdays} 天</span>
                  <span>
                    {monthTarget > 0
                      ? `累计 ${compact(monthUsed)} / 目标 ${compact(monthTarget)} · 达成 ${Math.round((monthUsed / monthTarget) * 100)}%`
                      : '尚未开始'}
                  </span>
                </span>
              </div>

              <div className="cal-grid">
                {WEEK.map((w) => (
                  <div className="cal-week" key={w}>
                    {w}
                  </div>
                ))}
                {blanks.map((b) => (
                  <div className="cal-cell blank" key={`b${b}`} />
                ))}

                {Array.from({ length: dayCount }, (_, i) => {
                  const day = i + 1;
                  const date = `${month}-${String(day).padStart(2, '0')}`;
                  const line = byDate.get(date);
                  const anchor = byAnchor.get(date);
                  const isToday =
                    !past && date === asOf && (!realToday || realToday === asOf);

                  if (!line) {
                    return (
                      <div className="cal-cell out" key={date}>
                        <span className="cal-day muted">{day}</span>
                      </div>
                    );
                  }

                  const future = line.inPeriod && !ended && date > asOf;
                  const used = usedByDate.get(date) ?? 0;
                  const ratio = used / target;
                  const graded = line.inPeriod && !future && !line.isResetDay && anchor !== undefined;
                  const col = graded ? cellColors(used, ratio, line.isWorkday) : null;

                  const classes = [
                    'cal-cell',
                    line.isResetDay ? 'reset' : line.isWorkday ? 'work' : 'rest',
                    isToday ? 'today' : '',
                    selectedDate === date ? 'selected' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <div
                      className={classes}
                      key={date}
                      onClick={() => onSelectDate(date)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') onSelectDate(date);
                      }}
                      style={col ? { background: col.bg } : undefined}
                      onMouseEnter={(e) =>
                        setHover({ date, rect: e.currentTarget.getBoundingClientRect() })
                      }
                      onMouseLeave={() => setHover((h) => (h?.date === date ? null : h))}
                    >
                      <div className="cal-top">
                        <span
                          className={`cal-day${isToday ? ' on' : ''}`}
                          style={col?.dark ? { color: 'rgba(255, 255, 255, 0.85)' } : undefined}
                        >
                          {day}
                        </span>
                        {isToday && (
                          <span
                            className="cal-today-tag"
                            style={col?.dark ? { color: 'rgba(255, 255, 255, 0.9)' } : undefined}
                          >
                            今天
                          </span>
                        )}
                      </div>

                      {line.isResetDay ? (
                        <span className="cal-reset">重置</span>
                      ) : future ? (
                        <span className="cal-future">待消耗</span>
                      ) : anchor ? (
                        line.isWorkday ? (
                          <>
                            <span className="cal-used" style={{ color: col?.fg }}>
                              {used.toFixed(1)}
                            </span>
                            <span className="cal-pct" style={{ color: col?.sub }}>
                              {Math.round(ratio * 100)}%
                            </span>
                          </>
                        ) : used > 0 ? (
                          <span className="cal-used" style={{ color: col?.fg }}>
                            {used.toFixed(1)}
                          </span>
                        ) : null
                      ) : (
                        <span className="cal-used none">—</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {hover && (() => {
        const line = byDate.get(hover.date);
        const anchor = byAnchor.get(hover.date);
        if (!line) return null;
        const used = usedByDate.get(hover.date) ?? 0;
        const ratio = used / target;
        const isFuture = line.inPeriod && hover.date > asOf;
        return (
          <HoverTip anchor={hover.rect}>
            <div className="ht-head">
              <span className="ht-date">{hover.date}</span>
              <span className="ht-week">{weekdayCn(hover.date)}</span>
              {line.isResetDay ? (
                <span className="ht-badge reset">重置日</span>
              ) : isFuture ? (
                <span className="ht-badge future">待消耗</span>
              ) : line.isWorkday ? (
                <span className={`ht-badge ${ratio >= 1 ? 'ok' : 'low'}`}>
                  {ratio >= 1 ? `超前 ${Math.round((ratio - 1) * 100)}%` : `落后 ${Math.round((1 - ratio) * 100)}%`}
                </span>
              ) : (
                <span className="ht-badge rest">休息日</span>
              )}
            </div>
            {line.isResetDay ? (
              <div className="ht-row">
                <span>重置为新周期</span>
                <b>{compact(line.targetRemaining)} 分</b>
              </div>
            ) : isFuture ? (
              <div className="ht-grid">
                <span>达标上限</span>
                <b>{line.targetRemaining.toFixed(2)} 分</b>
                <span>每日目标</span>
                <b>{dailyTarget.toFixed(2)} 分</b>
              </div>
            ) : (
              <>
                <div className="ht-grid">
                  <span>当日消耗</span>
                  <b>{anchor ? `${used.toFixed(2)} 分` : '—'}</b>
                  <span>达标上限</span>
                  <b>{line.targetRemaining.toFixed(2)} 分</b>
                  {anchor && (
                    <>
                      <span>期初余额</span>
                      <b>{startByDate.get(hover.date)?.toFixed(2) ?? '—'} 分</b>
                      <span>期末余额</span>
                      <b>{anchor.remaining.toFixed(2)} 分</b>
                    </>
                  )}
                </div>
                {anchor && line.isWorkday && (
                  <div className="ht-foot">
                    距每日目标 {dailyTarget.toFixed(2)} 分
                    {used >= dailyTarget
                      ? ` 超出 ${(used - dailyTarget).toFixed(2)} 分`
                      : ` 还差 ${(dailyTarget - used).toFixed(2)} 分`}
                  </div>
                )}
              </>
            )}
          </HoverTip>
        );
      })()}

      <div className="legend cal-legend">
        <span className="cal-scale-wrap">
          <span>落后</span>
          <span className="cal-scale">
            {[0.44, 0.34, 0.24, 0.14, 0.06, 0.16, 0.3, 0.44, 0.6].map((a, i) => (
              <i
                key={i}
                style={{
                  background:
                    i < 5
                      ? `rgba(163, 45, 45, ${a})`
                      : `rgba(29, 158, 117, ${a})`,
                }}
              />
            ))}
          </span>
          <span>超前</span>
        </span>
        <span>
          <i
            className="swatch round"
            style={{ background: 'rgba(0, 0, 0, 0.03)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          />
          零消耗
        </span>
        <span>
          <i className="swatch round" style={{ background: PURPLE }} />
          休息日消耗
        </span>
        <span className="cal-legend-note">
          色深 = 距每日目标 {dailyTarget.toFixed(2)} 分的距离 · 悬停看余额
        </span>
      </div>
    </section>
  );
}
