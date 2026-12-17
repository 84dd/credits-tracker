import { weekdayOf } from '../core/date';
import type { DayLine, ISODate } from '../core/types';
import type { Anchor } from '../state';

const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

const compact = (n: number) => Math.round(n).toLocaleString('zh-CN');

interface Props {
  lines: DayLine[];
  anchors: Anchor[];
  total: number;
  perWorkday: number;
  /** 追平节奏下的每日目标 = 基准 + 追平 */
  dailyTarget: number;
  asOf: ISODate;
  /** 点击某天时回调（用于让模型构成等区块跟随） */
  onSelectDate: (date: string) => void;
  /** 当前选中的日期（高亮） */
  selectedDate: string | null;
  onExport: () => void;
}

/** 当日消耗配色：绿=达追平线，黄=超基准未追平，红=未达基准，灰=零消耗，紫=休息日消耗 */
const usedClass = (used: number, isWorkday: boolean, per: number, target: number) => {
  if (used <= 0) return 'none';
  if (!isWorkday) return 'rest';
  if (used >= target - 0.005) return 'ok';
  if (used >= per - 0.005) return 'mid';
  return 'low';
};

/** 进度条统一量程：追平线的 1.25 倍（超过即满格，竖线固定在 80% 处） */
const BAR_SCALE = 1.25;

/** 两个月并排的日历：每格显示日期、当日消耗与达标进度条，余额收进悬停提示 */
export default function CalendarBoard({
  lines,
  anchors,
  total,
  perWorkday,
  dailyTarget,
  asOf,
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

  /** 进度条量程与目标竖线位置（百分比） */
  const barMax = Math.max(dailyTarget, perWorkday, 0.0001) * BAR_SCALE;
  const tickPct = Math.min(100, (dailyTarget / barMax) * 100);
  const fillPct = (v: number) => Math.min(100, (v / barMax) * 100);

  /** 区间文案（不含重置日） */
  const periodEnd = lines.length > 1 ? lines[lines.length - 2].date : lines[0].date;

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

          const monthDays = lines.filter((l) => l.date.startsWith(month) && l.inPeriod);
          const workdays = monthDays.filter((l) => l.isWorkday).length;
          const okDays = monthDays.filter(
            (l) => l.isWorkday && (usedByDate.get(l.date) ?? 0) >= dailyTarget - 0.005,
          ).length;

          return (
            <div className="cal-month" key={month}>
              <div className="cal-month-head">
                <span>
                  {y} 年 {m} 月
                </span>
                <span className="card-note">
                  工作日 {workdays} 天 · 达标 {okDays} 天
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
                  const isToday = date === asOf;

                  if (!line) {
                    return (
                      <div className="cal-cell out" key={date}>
                        <span className="cal-day muted">{day}</span>
                      </div>
                    );
                  }

                  const future = line.inPeriod && date > asOf;
                  const used = usedByDate.get(date) ?? 0;
                  const st = usedClass(used, line.isWorkday, perWorkday, dailyTarget);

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
                      title={
                        line.isResetDay
                          ? `${date} 重置日为 ${compact(line.targetRemaining)} 分`
                          : [`${date}`, `达标上限 ${line.targetRemaining.toFixed(2)} 分`]
                              .concat(
                                anchor
                                  ? [
                                      `期初 ${startByDate.get(date)?.toFixed(2) ?? '—'} 分`,
                                      `当日消耗 ${(usedByDate.get(date) ?? 0).toFixed(2)} 分`,
                                      `期末 ${anchor.remaining.toFixed(2)} 分`,
                                    ]
                                  : [],
                              )
                              .join(' · ')
                      }
                    >
                      <div className="cal-top">
                        <span className={`cal-day${isToday ? ' on' : ''}`}>{day}</span>
                        {isToday && <span className="cal-today-tag">今天</span>}
                      </div>

                      {line.isResetDay ? (
                        <span className="cal-reset">重置</span>
                      ) : future ? (
                        <span className="cal-future">待消耗</span>
                      ) : anchor ? (
                        line.isWorkday || used > 0 ? (
                          <span className={`cal-used ${st}`}>{used.toFixed(1)}</span>
                        ) : null
                      ) : (
                        <span className="cal-used none">—</span>
                      )}

                      {line.inPeriod &&
                        (line.isWorkday ? (
                          <div className="cal-bar">
                            {!future && used > 0 && (
                              <i
                                className={`cal-bar-fill ${st}`}
                                style={{ width: `${fillPct(used)}%` }}
                              />
                            )}
                            <b className="cal-bar-tick" style={{ left: `${tickPct}%` }} />
                          </div>
                        ) : !future && used > 0 ? (
                          <div className="cal-bar">
                            <i
                              className="cal-bar-fill rest"
                              style={{ width: `${fillPct(used)}%` }}
                            />
                          </div>
                        ) : null)}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="legend cal-legend">
        <span>
          <i className="swatch round" style={{ background: '#1D9E75' }} />≥ 追平线 {dailyTarget.toFixed(2)} 分
        </span>
        <span>
          <i className="swatch round" style={{ background: '#b7791f' }} />
          基准 {perWorkday.toFixed(2)} ~ 追平线
        </span>
        <span>
          <i className="swatch round" style={{ background: '#a32d2d' }} />
          未达基准 {perWorkday.toFixed(2)} 分
        </span>
        <span>
          <i className="swatch round" style={{ background: '#8b5cf6' }} />
          休息日消耗
        </span>
        <span className="cal-legend-note">格内：日期 / 当日消耗 · 竖线为追平线 · 悬停看余额</span>
      </div>
    </section>
  );
}
