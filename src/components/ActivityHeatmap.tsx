import { useEffect, useMemo, useRef, useState } from 'react';
import { weekdayCn } from '../core/date';
import HoverTip from './HoverTip';

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmt = (n: number) =>
  n.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 0 });

/**
 * GitHub 风格活跃度热力图：过去 53 周 × 7 天，颜色深浅表示当日消耗积分
 */
export default function ActivityHeatmap({
  history,
  selected,
  onSelect,
}: {
  history: Record<string, number>;
  /** 当前选中的日期 */
  selected: string | null;
  onSelect: (date: string) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(720);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const { days, weeks, levelOf, total, activeDays, monthLabels } = useMemo(() => {
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - 364);
    // 对齐到周一
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));

    const list: string[] = [];
    const cur = new Date(start);
    while (cur <= today) {
      list.push(iso(cur));
      cur.setDate(cur.getDate() + 1);
    }

    const values = list.map((d) => history[d] ?? 0);
    const max = Math.max(...values, 1);

    const labels: Array<{ col: number; label: string }> = [];
    for (let w = 0; w * 7 < list.length; w++) {
      const d = new Date(start);
      d.setDate(d.getDate() + w * 7);
      if (d.getDate() <= 7) labels.push({ col: w, label: `${d.getMonth() + 1}月` });
    }

    return {
      days: list,
      weeks: Math.ceil(list.length / 7),
      levelOf: (v: number) => (v <= 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((v / max) * 4)))),
      total: values.reduce((a, b) => a + b, 0),
      activeDays: values.filter((v) => v > 0).length,
      monthLabels: labels,
    };
  }, [history]);

  /** 当前悬停格（日期 + 数值 + 视口矩形） */
  const [hover, setHover] = useState<{ date: string; value: number; rect: DOMRect } | null>(null);

  // 页面滚动时关闭提示，避免停留在旧位置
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

  // 左侧星期标签占 14px，格子均分剩余宽度
  const gap = 2;
  const cell = Math.max(
    6,
    Math.floor((boxW - 14 - gap * (weeks - 1)) / Math.max(1, weeks)),
  );

  return (
    <section className="card heat-card">
      <div className="card-head">
        <span className="card-title">活跃度</span>
        <span className="card-note">
          过去一年共 {fmt(total)} 分 · {activeDays} 天有消耗
        </span>
      </div>

      <div className="heat-body" ref={bodyRef}>
        <div className="heat-weekdays" style={{ gridTemplateRows: `repeat(7, ${cell}px)` }}>
          <span>一</span>
          <span />
          <span>三</span>
          <span />
          <span>五</span>
          <span />
          <span />
        </div>
        <div className="heat-right">
          <div
            className="heat-months"
            style={{ gridTemplateColumns: `repeat(${weeks}, ${cell}px)` }}
          >
            {monthLabels.map((m) => (
              <span key={`${m.col}-${m.label}`} style={{ gridColumnStart: m.col + 1 }}>
                {m.label}
              </span>
            ))}
          </div>
          <div
            className="heat-grid"
            style={{
              gridTemplateColumns: `repeat(${weeks}, ${cell}px)`,
              gridTemplateRows: `repeat(7, ${cell}px)`,
            }}
          >
            {Array.from({ length: weeks * 7 }, (_, i) => {
              const date = days[i];
              if (!date)
                return (
                  <div key={i} className="heat-cell l0" style={{ width: cell, height: cell }} />
                );
              const v = history[date] ?? 0;
              return (
                <button
                  key={i}
                  className={`heat-cell l${levelOf(v)}${selected === date ? ' sel' : ''}`}
                  style={{ width: cell, height: cell }}
                  onMouseEnter={(e) =>
                    setHover({ date, value: v, rect: e.currentTarget.getBoundingClientRect() })
                  }
                  onMouseLeave={() => setHover((h) => (h?.date === date ? null : h))}
                  onClick={() => onSelect(date)}
                />
              );
            })}
          </div>
        </div>
      </div>

      <div className="heat-legend">
        <span>少</span>
        {[0, 1, 2, 3, 4].map((l) => (
          <i key={l} className={`heat-cell l${l}`} />
        ))}
        <span>多</span>
      </div>

      {hover && (
        <HoverTip anchor={hover.rect}>
          <div className="ht-head">
            <span className="ht-date">{hover.date}</span>
            <span className="ht-week">{weekdayCn(hover.date)}</span>
            <span className={`ht-badge ${hover.value > 0 ? 'ok' : 'future'}`}>
              {hover.value > 0 ? `${fmt(hover.value)} 分` : '无消耗'}
            </span>
          </div>
          <div className="ht-foot" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
            点击查看当天用量
          </div>
        </HoverTip>
      )}
    </section>
  );
}
