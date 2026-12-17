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

const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());

/** 模型配色：前 10 个模型各自一种颜色，其余合并为「其他」 */
const PALETTE = [
  '#378add',
  '#1d9e75',
  '#d97706',
  '#8b5cf6',
  '#e05252',
  '#0ea5e9',
  '#c026d3',
  '#65a30d',
  '#f59e0b',
  '#14b8a6',
];
const OTHER_COLOR = '#b3b0a8';
const MAX_SERIES = PALETTE.length;

/**
 * 单调三次插值（Fritsch–Carlson）：返回不含起点的 "C…" 片段，
 * 便于把两条边界拼成堆叠面积路径而不产生过冲
 */
function smoothSegments(pts: Array<{ x: number; y: number }>): string {
  const n = pts.length;
  if (n < 2) return '';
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
  let d = '';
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

interface Series {
  name: string;
  color: string;
  values: number[];
}

/**
 * 模型趋势图：按时间展示各模型的消耗（堆叠面积，每个模型一种颜色）
 * 多日范围按自然日堆叠；单日（今天 / 选中日期）按请求时刻累计堆叠
 */
export default function ModelTrend({
  rows,
  focusDate,
  onFocusChange,
  cycleStart,
  cycleEnd,
}: {
  rows: UsageRow[];
  /** 日历/热力图选中的某一天；非空时只看这一天 */
  focusDate: string | null;
  onFocusChange: (d: string | null) => void;
  cycleStart: string;
  cycleEnd: string;
}) {
  const [range, setRange] = useState<Range>('today');
  const [hover, setHover] = useState<number | null>(null);
  /** 图例点击隐藏的模型（仅在图表内生效） */
  const [hidden, setHidden] = useState<Set<string>>(new Set());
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

  const singleDay = focusDate ?? (range === 'today' ? todayISO() : null);

  /** 时间轴刻度与每个模型在各刻度上的取值 */
  const { xs, series } = useMemo(() => {
    const empty = { xs: [] as Array<{ pos: number; full: string }>, series: [] as Series[] };

    if (singleDay) {
      const list = rows
        .filter((r) => r.requestTime.slice(0, 10) === singleDay)
        .sort((a, b) => a.requestTime.localeCompare(b.requestTime));
      if (list.length === 0) return empty;

      const names = [...new Set(list.map((r) => r.model))];
      const totals = new Map<string, number>();
      for (const r of list) totals.set(r.model, (totals.get(r.model) ?? 0) + r.credit);
      names.sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));

      // 时间轴：0 点 → 每次请求时刻 → 24 点
      const points: Array<{ pos: number; full: string }> = [{ pos: 0, full: '00:00' }];
      for (const r of list) {
        const h = Number(r.requestTime.slice(11, 13)) || 0;
        const m = Number(r.requestTime.slice(14, 16)) || 0;
        points.push({ pos: (h * 60 + m) / 1440, full: r.requestTime.slice(11, 16) });
      }
      points.push({ pos: 1, full: '24:00' });

      // 每个模型在各时刻的累计值
      const series: Series[] = names.map((name, idx) => ({
        name,
        color: idx < MAX_SERIES ? PALETTE[idx] : OTHER_COLOR,
        values: new Array(points.length).fill(0),
      }));
      const indexOf = new Map(names.map((n, i) => [n, i]));
      let p = 1;
      for (const r of list) {
        const k = indexOf.get(r.model)!;
        // 从该时刻起的所有点都加上这笔累计
        for (let i = p; i < points.length; i++) series[k].values[i] += r.credit;
        p += 1;
      }
      // 合并超出配色的模型到「其他」
      const shown = series.slice(0, MAX_SERIES);
      const rest = series.slice(MAX_SERIES);
      if (rest.length > 0) {
        const merged: Series = {
          name: '其他',
          color: OTHER_COLOR,
          values: points.map((_, i) => rest.reduce((n, s) => n + s.values[i], 0)),
        };
        shown.push(merged);
      }
      return { xs: points, series: shown };
    }

    // 多日：先确定日期窗口
    const today = new Date(`${todayISO()}T00:00:00`);
    let from: Date;
    let to: Date = today;
    if (range === 'cycle') {
      from = new Date(`${cycleStart}T00:00:00`);
      to = new Date(`${cycleEnd}T00:00:00`);
      to.setDate(to.getDate() - 1);
    } else if (range === 'all') {
      if (rows.length === 0) return empty;
      const first = rows.reduce((a, b) => (a.requestTime < b.requestTime ? a : b)).requestTime.slice(0, 10);
      from = new Date(`${first}T00:00:00`);
    } else {
      from = new Date(today);
      from.setDate(from.getDate() - 6);
    }

    const days: string[] = [];
    const cur = new Date(from);
    while (cur <= to) {
      days.push(isoOf(cur));
      cur.setDate(cur.getDate() + 1);
    }
    if (days.length === 0) return empty;
    const dayIdx = new Map(days.map((d, i) => [d, i]));

    // 只统计窗口内的请求
    const inWindow = rows.filter((r) => {
      const d = r.requestTime.slice(0, 10);
      return d >= days[0] && d <= days[days.length - 1];
    });
    const totals = new Map<string, number>();
    for (const r of inWindow) totals.set(r.model, (totals.get(r.model) ?? 0) + r.credit);
    if (totals.size === 0) return empty;

    const names = [...totals.keys()].sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
    const shownNames = names.slice(0, MAX_SERIES);
    const mergedNames = new Set(names.slice(MAX_SERIES));

    const series: Series[] = shownNames.map((name, idx) => ({
      name,
      color: PALETTE[idx],
      values: new Array(days.length).fill(0),
    }));
    const otherIdx = mergedNames.size > 0 ? series.length : -1;
    if (otherIdx >= 0) {
      series.push({ name: '其他', color: OTHER_COLOR, values: new Array(days.length).fill(0) });
    }
    const indexOf = new Map(shownNames.map((n, i) => [n, i]));
    for (const r of inWindow) {
      const di = dayIdx.get(r.requestTime.slice(0, 10));
      if (di === undefined) continue;
      const si = indexOf.get(r.model) ?? otherIdx;
      if (si >= 0) series[si].values[di] += r.credit;
    }

    const xs = days.map((d, i) => ({
      pos: days.length === 1 ? 0.5 : i / (days.length - 1),
      full: d,
    }));
    return { xs, series };
  }, [rows, singleDay, range, cycleStart, cycleEnd]);

  /** 实际显示的模型（去掉图例里点掉的） */
  const visible = series.filter((s) => !hidden.has(s.name));

  // ── 几何 ──
  const W = Math.max(320, chartW);
  const H = 132;
  const padL = 40;
  const padR = 14;
  const padT = 10;
  const padB = 18;
  const plotH = H - padT - padB;
  const plotW = W - padL - padR;
  const baseY = padT + plotH;
  const visibleTotalAt = xs.map((_, i) => visible.reduce((n, s) => n + s.values[i], 0));
  const maxV = Math.max(...visibleTotalAt, 0.0001);
  const px = xs.map((x) => padL + x.pos * plotW);
  const yOf = (v: number) => padT + plotH * (1 - v / maxV);

  /** 堆叠边界：boundary(k) = 前 k+1 个可见模型的累计值曲线 */
  const boundary = (k: number) =>
    xs.map((_, i) => {
      let sum = 0;
      for (let s = 0; s <= k; s++) sum += visible[s].values[i];
      return { x: px[i], y: yOf(sum) };
    });

  const areas = visible.map((s, k) => {
    if (xs.length === 0) return { d: '', color: s.color, name: s.name };
    const top = boundary(k);
    const bottom =
      k === 0
        ? xs.map((_, i) => ({ x: px[i], y: baseY }))
        : boundary(k - 1);
    const d =
      `M${top[0].x.toFixed(1)},${top[0].y.toFixed(1)}` +
      smoothSegments(top) +
      ` L${bottom[bottom.length - 1].x.toFixed(1)},${bottom[bottom.length - 1].y.toFixed(1)}` +
      smoothSegments([...bottom].reverse()) +
      ' Z';
    return { d, color: s.color, name: s.name };
  });

  /** Y 轴刻度：0 / 1/3 / 2/3 / 最大值 */
  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: maxV * f,
    y: padT + plotH * (1 - f),
  }));

  /** X 轴刻度 */
  const xTicks = useMemo(() => {
    if (xs.length === 0) return [] as Array<{ x: number; label: string }>;
    if (singleDay) {
      return [0, 0.25, 0.5, 0.75, 1].map((pos) => ({
        x: padL + pos * plotW,
        label: ['00', '06', '12', '18', '24'][Math.round(pos * 4)],
      }));
    }
    if (xs.length === 1) return [{ x: padL + 0.5 * plotW, label: xs[0].full.slice(5) }];
    const idx = [0, Math.floor((xs.length - 1) / 2), xs.length - 1];
    return idx.map((i) => ({ x: px[i], label: xs[i].full.slice(5) }));
  }, [xs, singleDay, px, padL, plotW]);

  const periodLabel = (() => {
    if (singleDay) return singleDay;
    const today = todayISO();
    if (range === '7d') {
      const d = new Date(`${today}T00:00:00`);
      d.setDate(d.getDate() - 6);
      return `${isoOf(d).slice(5)} ~ ${today.slice(5)}`;
    }
    if (range === 'cycle') return `${cycleStart.slice(5)} ~ ${cycleEnd.slice(5)}`;
    return '全部记录';
  })();

  const isEmpty = xs.length === 0 || series.length === 0;
  /** 图例里把所有模型都点掉了 */
  const noVisible = !isEmpty && visible.length === 0;

  // ── 悬停读数（仅统计当前可见的模型） ──
  const hoverIdx = hover !== null && xs[hover] ? hover : null;

  /** 给定客户端坐标 → 最近的数据点下标；不在绘图区内返回 null */
  const pickIndex = (clientX: number, clientY: number): number | null => {
    const svg = svgRef.current;
    if (!svg || px.length === 0) return null;
    const r = svg.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    const x = ((clientX - r.left) / r.width) * W;
    const y = ((clientY - r.top) / r.height) * H;
    if (x < padL || x > W - padR || y < 0 || y > H) return null;
    let best = 0;
    let bestD = Infinity;
    px.forEach((p, i) => {
      const d = Math.abs(p - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  // 窗口失焦时 WKWebView 收不到 mousemove：用原生光标位置兜底驱动悬停
  useEffect(() => {
    if (isEmpty || noVisible) return;
    return watchCursor((pt) => {
      if (!pt) {
        setHover(null);
        return;
      }
      setHover(pickIndex(pt.x, pt.y));
    });
  }, [isEmpty, noVisible, xs, series, hidden, chartW]);
  const hoverItems =
    hoverIdx === null
      ? []
      : visible
          .map((s) => ({ name: s.name, color: s.color, value: s.values[hoverIdx] }))
          .filter((it) => it.value > 0.0001)
          .sort((a, b) => b.value - a.value);
  const tipItems = hoverItems.slice(0, 5);
  const tipW = 132;
  const tipH = 18 + (tipItems.length + 1) * 11 + 6;
  const tipX =
    hoverIdx === null ? 0 : Math.min(Math.max(px[hoverIdx] - tipW / 2, 2), W - tipW - 2);
  const tipY = 2;

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-title-group">
          <span className="card-title">模型趋势</span>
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
              }}
            >
              {RANGE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>

      <div className="trend-wrap" ref={wrapRef}>
        {isEmpty ? (
          <div className="detail-empty">这个区间没有请求记录</div>
        ) : noVisible ? (
          <div className="detail-empty">已隐藏全部模型，点击下方图例可恢复显示</div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="trend-svg"
            style={{ height: H }}
            role="img"
            aria-label="模型趋势"
          >
              {yTicks.map((t) => (
                <g key={t.value}>
                  <line x1={padL} x2={W - padR} y1={t.y} y2={t.y} className="trend-grid" />
                  <text x={padL - 6} y={t.y + 3} className="trend-axis" textAnchor="end">
                    {axisNum(t.value)}
                  </text>
                </g>
              ))}

              <defs>
                <clipPath id="model-trend-clip">
                  <rect x={padL} y={padT} width={plotW} height={plotH} />
                </clipPath>
              </defs>

              <g clipPath="url(#model-trend-clip)">
                {areas.map((a) => (
                  <path key={a.name} d={a.d} fill={a.color} fillOpacity={0.55} stroke={a.color} strokeWidth={0.8} />
                ))}
              </g>

              {xTicks.map((t) => (
                <text key={t.label} x={t.x} y={H - 4} className="trend-axis" textAnchor="middle">
                  {t.label}
                </text>
              ))}

              {hoverIdx !== null && (
                <g className="trend-hover">
                  <line
                    x1={px[hoverIdx]}
                    x2={px[hoverIdx]}
                    y1={padT}
                    y2={baseY}
                    className="trend-guide"
                  />
                  <rect x={tipX} y={tipY} width={tipW} height={tipH} rx={6} className="trend-tip" />
                  <text x={tipX + 8} y={tipY + 13} className="trend-tip-time">
                    {singleDay ? xs[hoverIdx].full : xs[hoverIdx].full.slice(5)}
                  </text>
                  <text
                    x={tipX + tipW - 8}
                    y={tipY + 13}
                    className="trend-tip-value"
                    textAnchor="end"
                  >
                    {fmt(visibleTotalAt[hoverIdx])}
                  </text>
                  {tipItems.map((it, i) => (
                    <g key={it.name}>
                      <circle cx={tipX + 10} cy={tipY + 24 + i * 11} r={2.6} fill={it.color} />
                      <text x={tipX + 17} y={tipY + 27 + i * 11} className="model-tip-name">
                        {it.name.length > 14 ? `${it.name.slice(0, 13)}…` : it.name}
                      </text>
                      <text
                        x={tipX + tipW - 8}
                        y={tipY + 27 + i * 11}
                        className="model-tip-value"
                        textAnchor="end"
                      >
                        {fmt(it.value)}
                      </text>
                    </g>
                  ))}
                </g>
              )}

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
        )}
      </div>

      {!isEmpty && (
        <div className="model-legend">
          {series.map((s) => {
            const off = hidden.has(s.name);
            return (
              <button
                type="button"
                className={`model-legend-item${off ? ' off' : ''}`}
                key={s.name}
                title={off ? `点击显示 ${s.name}` : `点击隐藏 ${s.name}`}
                onClick={() =>
                  setHidden((prev) => {
                    const next = new Set(prev);
                    if (next.has(s.name)) next.delete(s.name);
                    else next.add(s.name);
                    return next;
                  })
                }
              >
                <i style={{ background: off ? 'var(--border-strong)' : s.color }} />
                <span className="model-legend-name">{s.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
