import { useEffect, useMemo, useRef, useState } from 'react';
import type { UsageRow } from '../state';
import { watchCursor } from '../cursor';

type Range = 'today' | '7d' | 'cycle' | 'all';

const RANGE_LABEL: Record<Range, string> = {
  today: '今天',
  '7d': '7 天',
  cycle: '本周期',
  all: '全部',
};

const fmt = (n: number) =>
  n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 轴上的紧凑数字：1234 → 1.2k */
const axisNum = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

const todayISO = () => {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

interface Bucket {
  key: string;
  /** 悬停时显示的完整时间 */
  full: string;
  value: number;
  /** 横向相对位置 0~1（按真实时间，而不是数组下标） */
  pos: number;
  /** 单日累计视图：这一次请求的增量 */
  delta?: number;
}

/**
 * 单调三次插值（Fritsch–Carlson）：曲线平滑且不会过冲，
 * 避免 Catmull-Rom 在零点附近向下越界被裁剪成"断线"
 */
function smoothPath(pts: Array<{ x: number; y: number }>) {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return `M${pts[0].x},${pts[0].y}`;

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const h = pts[i + 1].x - pts[i].x || 1e-6;
    dx.push(h);
    slope.push((pts[i + 1].y - pts[i].y) / h);
  }

  const m: number[] = new Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  }
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / slope[i];
    const b = m[i + 1] / slope[i];
    const s2 = a * a + b * b;
    if (s2 > 9) {
      const tau = 3 / Math.sqrt(s2);
      m[i] = tau * a * slope[i];
      m[i + 1] = tau * b * slope[i];
    }
  }

  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i];
    const c1x = pts[i].x + h / 3;
    const c1y = pts[i].y + (m[i] * h) / 3;
    const c2x = pts[i + 1].x - h / 3;
    const c2y = pts[i + 1].y - (m[i + 1] * h) / 3;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${pts[
      i + 1
    ].x.toFixed(1)},${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

/**
 * 用量统计：周期切换 + 平滑趋势曲线（Y 轴刻度 + 悬停读数）+ 调用明细
 * 数据只来自请求明细（时间 / 模型 / 积分）
 */
export default function UsageStats({
  rows,
  focusDate,
  onFocusChange,
  cycleStart,
  cycleEnd,
  anchorDate,
  past = false,
}: {
  rows: UsageRow[];
  /** 从热力图选中的某一天；非空时覆盖周期选择 */
  focusDate: string | null;
  onFocusChange: (d: string | null) => void;
  /** 当前计费周期边界（周期起点 / 重置日，重置日不含） */
  cycleStart: string;
  cycleEnd: string;
  /** 「今天 / 7 天」的基准日（查看历史周期时为该周期最后一天） */
  anchorDate?: string;
  /** 查看的是历史周期：默认切到「本周期」 */
  past?: boolean;
}) {
  const baseDay = anchorDate ?? todayISO();
  const [range, setRange] = useState<Range>(past ? 'cycle' : 'today');
  const [open, setOpen] = useState(false);
  /** 明细视图：按日汇总 / 按次列出 */
  const [detailMode, setDetailMode] = useState<'day' | 'request'>('day');

  // 切入历史周期默认看「本周期」，切回当前周期恢复「今天」
  useEffect(() => {
    if (past) {
      setRange('cycle');
      setDetailMode('day');
    } else {
      setRange('today');
    }
  }, [past]);
  const [hover, setHover] = useState<number | null>(null);
  /** 图表按容器实际宽度绘制，避免等比缩放留白 */
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [chartW, setChartW] = useState(640);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setChartW(el.clientWidth));
    ro.observe(el);
    setChartW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  /** 实际生效的日期范围：热力图选中日优先 */
  const singleDay = focusDate ?? (range === 'today' ? baseDay : null);

  const filtered = useMemo(() => {
    if (singleDay) return rows.filter((r) => r.requestTime.slice(0, 10) === singleDay);
    if (range === 'cycle') {
      return rows.filter((r) => {
        const d = r.requestTime.slice(0, 10);
        return d >= cycleStart && d < cycleEnd;
      });
    }
    if (range === 'all') return rows;
    const today = new Date(`${baseDay}T00:00:00`);
    const from = new Date(today);
    from.setDate(from.getDate() - 6);
    const fromStr = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(
      from.getDate(),
    ).padStart(2, '0')}`;
    return rows.filter((r) => r.requestTime.slice(0, 10) >= fromStr);
  }, [rows, range, singleDay, cycleStart, cycleEnd]);

  const buckets = useMemo<Bucket[]>(() => {
    if (singleDay) {
      // 单日：累计消耗曲线。每次请求让曲线抬升，x 轴按真实时刻定位
      const sorted = [...filtered].sort((a, b) =>
        a.requestTime.localeCompare(b.requestTime),
      );
      const pts: Bucket[] = [{ key: 'start', full: '00:00', value: 0, pos: 0 }];
      let cum = 0;
      for (const r of sorted) {
        const h = Number(r.requestTime.slice(11, 13)) || 0;
        const m = Number(r.requestTime.slice(14, 16)) || 0;
        cum += r.credit;
        pts.push({
          key: `${r.requestTime}-${r.model}-${r.credit}`,
          full: r.requestTime.slice(11, 16),
          value: cum,
          pos: (h * 60 + m) / 1440,
          delta: r.credit,
        });
      }
      // 收尾到 24:00，让曲线延伸到当天结束
      pts.push({ key: 'end', full: '24:00', value: cum, pos: 1 });
      return pts;
    }
    const map = new Map<string, number>();
    for (const r of filtered) {
      const d = r.requestTime.slice(0, 10);
      map.set(d, (map.get(d) ?? 0) + r.credit);
    }
    const days = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const n = Math.max(1, days.length - 1);
    return days.map(([d, v], i) => ({
      key: d,
      full: d.slice(5),
      value: v,
      pos: days.length === 1 ? 0.5 : i / n,
    }));
  }, [filtered, singleDay]);

  /** X 轴刻度：单日固定 0/6/12/18/24，多日取首末日期 */
  const axisTicks = useMemo(() => {
    if (singleDay) {
      return [
        { pos: 0, label: '00' },
        { pos: 0.25, label: '06' },
        { pos: 0.5, label: '12' },
        { pos: 0.75, label: '18' },
        { pos: 1, label: '24' },
      ];
    }
    if (buckets.length === 0) return [];
    return [
      { pos: 0, label: buckets[0].full },
      { pos: 1, label: buckets[buckets.length - 1].full },
    ];
  }, [singleDay, buckets]);

  /** 按日汇总：日期 / 次数 / 积分 */
  const byDay = useMemo(() => {
    const map = new Map<string, { count: number; credit: number }>();
    for (const r of filtered) {
      const d = r.requestTime.slice(0, 10);
      const e = map.get(d) ?? { count: 0, credit: 0 };
      e.count += 1;
      e.credit += r.credit;
      map.set(d, e);
    }
    return [...map.entries()]
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [filtered]);

  const total = filtered.reduce((n, r) => n + r.credit, 0);
  const peakIdx = buckets.reduce(
    (best, b, i) => (b.value > buckets[best].value ? i : best),
    buckets.length ? 0 : -1,
  );
  const singleMax = singleDay
    ? filtered.reduce<UsageRow | null>(
        (best, r) => (best === null || r.credit > best.credit ? r : best),
        null,
      )
    : null;
  const peak = singleDay
    ? singleMax
      ? { full: singleMax.requestTime.slice(11, 16), value: singleMax.credit }
      : null
    : peakIdx >= 0
      ? { full: buckets[peakIdx].full, value: buckets[peakIdx].value }
      : null;
  const peakLabel = peak ? `${peak.full} · ${fmt(peak.value)} 分` : '—';

  // ── 几何 ──
  const W = Math.max(320, chartW);
  const H = 112;
  const padL = 40;
  const padR = 26;
  const padT = 10;
  const padB = 18;
  const plotH = H - padT - padB;
  const maxV = Math.max(...buckets.map((b) => b.value), 0.0001);
  const plotW = W - padL - padR;
  const xy = buckets.map((b) => ({
    x: padL + b.pos * plotW,
    y: padT + plotH * (1 - b.value / maxV),
  }));
  /** 单日柱宽：请求少时粗一些，多时收窄，最小 2.5px */
  const barW = Math.min(4, Math.max(1.5, (plotW / Math.max(1, xy.length)) * 0.3));
  const line = smoothPath(xy);
  const area =
    xy.length > 1
      ? `${line} L${xy[xy.length - 1].x.toFixed(1)},${padT + plotH} L${xy[0].x.toFixed(1)},${padT + plotH} Z`
      : '';

  /** Y 轴刻度：0 / 1/3 / 2/3 / 最大值，每档都标数值 */
  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: maxV * f,
    y: padT + plotH * (1 - f),
  }));

  /** 末端标签：单日显示当天累计总量 */
  const peakPos =
    peak && peak.value > 0 && xy[xy.length - 1]
      ? (() => {
          if (singleDay) {
            const p = xy[xy.length - 1];
            return { x: W - padR - 4, y: Math.max(p.y - 7, padT + 7), anchor: 'end' as const };
          }
          const p = xy[peakIdx];
          return {
            x: Math.min(Math.max(p.x, padL + 22), W - padR - 22),
            y: p.y - padT < 14 ? p.y + 15 : p.y - 7,
            anchor: 'middle' as const,
          };
        })()
      : null;

  /** 当前展示的时间范围文案 */
  const periodLabel = (() => {
    if (singleDay) return singleDay;
    const today = baseDay;
    if (range === '7d') {
      const d = new Date(`${today}T00:00:00`);
      d.setDate(d.getDate() - 6);
      return `${d.toISOString().slice(5, 10)} ~ ${today.slice(5)}`;
    }
    if (range === 'cycle') return `${cycleStart.slice(5)} ~ ${cycleEnd.slice(5)}`;
    return '全部记录';
  })();

  const hoverPt = hover !== null ? xy[hover] : null;
  const hoverBucket = hover !== null ? buckets[hover] : null;
  const tipW = 104;
  const tipX = hoverPt ? Math.min(Math.max(hoverPt.x - tipW / 2, 2), W - tipW - 2) : 0;
  const tipY = hoverPt ? Math.max(hoverPt.y - 34, 2) : 0;

  /** 给定客户端坐标 → 最近的数据点下标；不在绘图区内返回 null */
  const pickIndex = (clientX: number, clientY: number): number | null => {
    const svg = svgRef.current;
    if (!svg || xy.length === 0) return null;
    const r = svg.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    const x = ((clientX - r.left) / r.width) * W;
    const y = ((clientY - r.top) / r.height) * H;
    if (x < padL || x > W - padR || y < 0 || y > H) return null;
    let best = 0;
    let bestD = Infinity;
    xy.forEach((p, i) => {
      const d = Math.abs(p.x - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  // 窗口失焦时 WKWebView 收不到 mousemove：用原生光标位置兜底驱动悬停
  useEffect(() => {
    return watchCursor((pt) => {
      if (!pt) {
        setHover(null);
        return;
      }
      setHover(pickIndex(pt.x, pt.y));
    });
  }, [buckets, chartW]);

  return (
    <section className="card usage-stats">
      <div className="card-head">
        <div className="card-title-group">
          <span className="card-title">用量统计</span>
          <span className="card-note">{periodLabel}</span>
        </div>
        <div className="chips">
          {focusDate && (
            <button className="chip active" onClick={() => onFocusChange(null)}>
              {focusDate.slice(5)} ✕
            </button>
          )}
          {(Object.keys(RANGE_LABEL) as Range[]).map((r) => (
            <button
              key={r}
              className={`chip${!focusDate && range === r ? ' active' : ''}`}
              onClick={() => {
                onFocusChange(null);
                setRange(r);
                // 今天只有几行，按次更有意义；多天默认按日汇总
                setDetailMode(r === 'today' ? 'request' : 'day');
              }}
            >
              {r === 'today' && past ? '当天' : RANGE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>

      <div className="stat-row">
        <div className="stat">
          <span>总积分</span>
          <b>{fmt(total)}</b>
        </div>
        <div className="stat">
          <span>请求次数</span>
          <b>{filtered.length}</b>
        </div>
        <div className="stat">
          <span>平均每次</span>
          <b>{fmt(filtered.length ? total / filtered.length : 0)}</b>
        </div>
        <div className="stat">
          <span>{singleDay ? '最大单次' : '峰值日'}</span>
          <b className="stat-peak">{peakLabel}</b>
        </div>
      </div>

      <div className="trend-wrap" ref={wrapRef}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" role="img" aria-label="用量趋势">
          {/* Y 轴：每档刻度都标数值（1px 线对齐半像素，避免落在分数坐标上发虚） */}
          {yTicks.map((t) => {
            const gy = Math.round(t.y) + 0.5;
            return (
              <g key={t.value}>
                <line x1={padL} x2={W - padR} y1={gy} y2={gy} className="trend-grid" />
                <text x={padL - 6} y={gy + 3} className="trend-axis" textAnchor="end">
                  {axisNum(t.value)}
                </text>
              </g>
            );
          })}

          <defs>
            <clipPath id="usage-plot-clip">
              <rect x={padL} y={padT} width={W - padL - padR} height={plotH} />
            </clipPath>
          </defs>

          <g clipPath="url(#usage-plot-clip)">
            {area && <path d={area} className="trend-area" />}
            {line && <path d={line} className="trend-line" />}
            {hoverPt && <circle cx={hoverPt.x} cy={hoverPt.y} r={3} className="trend-dot" />}
          </g>

          {/* X 轴刻度 */}
          {axisTicks.map((t) => (
            <text
              key={t.label}
              x={Math.round(padL + t.pos * plotW)}
              y={H - 4}
              className="trend-axis"
              textAnchor="middle"
            >
              {t.label}
            </text>
          ))}

          {/* 峰值常显：圆点 + 数值 */}
          {peak && peak.value > 0 && peakPos && (
            <g>
              {!singleDay && peakIdx >= 0 && xy[peakIdx] && (
                <circle cx={xy[peakIdx].x} cy={xy[peakIdx].y} r={2.8} className="trend-peak" />
              )}
              <text
                x={peakPos.x}
                y={peakPos.y}
                className="trend-peak-label"
                textAnchor={peakPos.anchor}
              >
                {/* 单日标的是当天累计总量，多日标的是峰值日 */}
                {fmt(singleDay ? (buckets[buckets.length - 1]?.value ?? 0) : peak.value)}
              </text>
            </g>
          )}

          {/* 悬停：竖线 + 圆点 + 数值气泡 */}
          {hoverPt && hoverBucket && (
            <g className="trend-hover">
              <line
                x1={Math.round(hoverPt.x) + 0.5}
                x2={Math.round(hoverPt.x) + 0.5}
                y1={padT}
                y2={padT + plotH}
                className="trend-guide"
              />
              <rect x={tipX} y={tipY} width={tipW} height={26} rx={6} className="trend-tip" />
              <text x={tipX + tipW / 2} y={tipY + 11} className="trend-tip-time" textAnchor="middle">
                {hoverBucket.full}
              </text>
              <text
                x={tipX + tipW / 2}
                y={tipY + 21}
                className="trend-tip-value"
                textAnchor="middle"
              >
                {singleDay ? '累计 ' : ''}
                {fmt(hoverBucket.value)} 分
                {hoverBucket.delta ? ` (+${fmt(hoverBucket.delta)})` : ''}
              </text>
            </g>
          )}

          {/* 捕获鼠标 */}
          <rect
            x={0}
            y={0}
            width={W}
            height={H}
            fill="transparent"
            onMouseMove={(e) => {
              setHover(pickIndex(e.clientX, e.clientY));
            }}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
      </div>

      <div className="detail-head">
        <button className="detail-toggle" onClick={() => setOpen((v) => !v)}>
          明细（{detailMode === 'day' ? (byDay.length ? `${byDay.length} 天` : '0') : `${filtered.length} 次`}）
          <span className="detail-caret">{open ? '收起' : '展开'}</span>
        </button>
        <div className="chips">
          {(['day', 'request'] as const).map((m) => (
            <button
              key={m}
              className={`chip${detailMode === m ? ' active' : ''}`}
              onClick={() => {
                setDetailMode(m);
                // 切换视图时自动展开，否则收起状态下看不到任何变化
                setOpen(true);
              }}
            >
              {m === 'day' ? '按日' : '按次'}
            </button>
          ))}
        </div>
      </div>

      {open && (
        <div className="detail-list">
          {filtered.length === 0 && <div className="detail-empty">这个区间没有请求记录</div>}

          {detailMode === 'day' &&
            byDay.map((d) => (
              <div className="detail-row" key={d.date}>
                <span className="detail-time">{d.date.slice(5)}</span>
                <span className="detail-model">{d.count} 次</span>
                <b className="detail-credit">{fmt(d.credit)}</b>
              </div>
            ))}

          {detailMode === 'request' &&
            [...filtered]
              .sort((a, b) => b.requestTime.localeCompare(a.requestTime))
              .map((r, i) => (
                <div className="detail-row" key={`${r.requestTime}-${i}`}>
                  <span className="detail-time">{r.requestTime.slice(5, 16)}</span>
                  <span className="detail-model" title={r.model}>
                    {r.model}
                  </span>
                  <b className="detail-credit">{fmt(r.credit)}</b>
                </div>
              ))}
        </div>
      )}
    </section>
  );
}
