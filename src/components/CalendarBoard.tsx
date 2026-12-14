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
  /** 截至 asOf 的实际剩余（未来日期由此推算，而不是沿用计划线） */
  actualRemaining: number;
  asOf: ISODate;
  /** 点击某天时回调（用于让模型构成等区块跟随） */
  onSelectDate: (date: string) => void;
  /** 当前选中的日期（高亮） */
  selectedDate: string | null;
  onExport: () => void;
}

/** 当日消耗配色：绿=达追平线，黄=超基准未追平，红/灰=未达基准 */
const usedClass = (used: number, isWorkday: boolean, per: number, target: number) => {
  if (used <= 0) return '';
  const th = isWorkday ? per : 0;
  if (used >= target - 0.005) return 'ok';
  if (used >= th - 0.005) return 'mid';
  return '';
};

/** 当天消耗：用相邻两天剩余相减得出 */
const usedText = (n: number) => `-${n.toFixed(1)}`;

/** 两个月并排的日历：每格显示当天日期、期初余额、当日消耗 */
export default function CalendarBoard({
  lines,
  anchors,
  total,
  perWorkday,
  dailyTarget,
  actualRemaining,
  asOf,
  onSelectDate,
  selectedDate,
  onExport,
}: Props) {
  if (lines.length === 0) return null;

  const byDate = new Map(lines.map((l) => [l.date, l]));
  const byAnchor = new Map(anchors.map((a) => [a.date, a]));
  const months = Array.from(new Set(lines.map((l) => l.date.slice(0, 7))));

  /** asOf 之后还剩多少个工作日（含未来所有工作日） */
  const futureWorkdays = lines.filter((l) => l.isWorkday && l.date > asOf).length;

  const sorted = [...anchors].sort((a, b) => a.date.localeCompare(b.date));
  const usedByDate = new Map<string, number>();
  /** 当天开始前的余额（前一日结束时的剩余） */
  const startByDate = new Map<string, number>();
  sorted.forEach((a, i) => {
    const prev = i === 0 ? total : sorted[i - 1].remaining;
    startByDate.set(a.date, prev);
    usedByDate.set(a.date, Math.max(0, prev - a.remaining));
  });

  return (
    <section className="card">
      <div className="card-head">
        <span className="card-title">每日明细</span>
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

          return (
            <div className="cal-month" key={month}>
              <div className="cal-month-head">
                <span>
                  {y} 年 {m} 月
                </span>
                <span className="card-note">
                  工作日 {lines.filter((l) => l.date.startsWith(month) && l.isWorkday).length} 天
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
                      <span className="cal-day">{day}</span>
                      {line.isResetDay ? (
                        <span className="cal-reset">重置</span>
                      ) : anchor ? (
                        <span className="cal-start">{compact(startByDate.get(date) ?? 0)}</span>
                      ) : (
                        <span className="cal-target">
                          {compact(
                            Math.max(
                              0,
                              actualRemaining -
                                (actualRemaining / Math.max(1, futureWorkdays)) *
                                  lines.filter((l) => l.isWorkday && l.date > asOf && l.date < date).length,
                            ),
                          )}
                        </span>
                      )}
                      {anchor && (
                        <span
                          className={`cal-used ${usedClass(
                            usedByDate.get(date) ?? 0,
                            line.isWorkday,
                            perWorkday,
                            dailyTarget,
                          )}`}
                        >
                          {usedByDate.get(date) ? usedText(usedByDate.get(date)!) : '-0'}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="legend" style={{ marginTop: 12 }}>
        <span>
          <i className="swatch round" style={{ background: '#1D9E75' }} />
          ≥ 追平线 {dailyTarget.toFixed(2)} 分
        </span>
        <span>
          <i className="swatch round" style={{ background: '#b7791f' }} />
          基准 ~ 追平线
        </span>
        <span>
          <i className="swatch round" style={{ background: 'red' }} />
          未达基准 {perWorkday.toFixed(2)} 分
        </span>
        <span className="muted">
          格内自上而下：日期 / 期初余额 / 当日消耗 · 未来日期按追平节奏推算
        </span>
      </div>
    </section>
  );
}
