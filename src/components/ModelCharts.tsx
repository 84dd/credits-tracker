import { useMemo, useRef, useState } from 'react';
import type { UsageRow } from '../state';
import {
  buildChartData,
  fmt,
  axisNum,
  type ChartData,
  type ModelMeta,
} from '../modelCharts';
import { smoothSegments, smoothPath } from './svgPath';
import { useChartWidth, useChartHover } from './useChart';

type Range = 'today' | '7d' | 'cycle' | 'all';
type View =
  | 'trend'
  | 'line'
  | 'bar'
  | 'pie'
  | 'donut'
  | 'rank'
  | 'heat'
  | 'heatmap'
  | 'scatter';

const RANGE_LABEL: Record<Range, string> = {
  today: '今天',
  '7d': '7 天',
  cycle: '本周期',
  all: '全部',
};

const VIEWS: Array<{ key: View; label: string }> = [
  { key: 'trend', label: '趋势' },
  { key: 'line', label: '折线' },
  { key: 'bar', label: '柱状' },
  { key: 'pie', label: '饼图' },
  { key: 'donut', label: '占比' },
  { key: 'rank', label: '排行' },
  { key: 'heat', label: '时段' },
  { key: 'heatmap', label: '热力' },
  { key: 'scatter', label: '散点' },
];

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());

interface VisibleModel extends ModelMeta {
  /** 在 data.models 中的下标 */
  index: number;
}

/** 截断过长的模型名（按字符数） */
const clip = (s: string, n = 13) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 提示框中的模型读数行：最多 5 个，按值降序 */
function tipRows(
  data: ChartData,
  visible: VisibleModel[],
  valuesOf: (v: VisibleModel) => number,
): Array<{ name: string; color: string; value: number }> {
  return visible
    .map((v) => ({ name: v.name, color: v.color, value: valuesOf(v) }))
    .filter((it) => it.value > 0.0001)
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);
}

/** 各图表共用的浮动提示（SVG 内绘制） */
function TipBox({
  x,
  y,
  w,
  h,
  title,
  total,
  items,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  total: string;
  items: Array<{ name: string; color: string; value: number }>;
}) {
  return (
    <g className="trend-hover" pointerEvents="none">
      <rect x={x} y={y} width={w} height={h} rx={6} className="trend-tip" />
      <text x={x + 8} y={y + 13} className="trend-tip-time">
        {title}
      </text>
      <text x={x + w - 8} y={y + 13} className="trend-tip-value" textAnchor="end">
        {total}
      </text>
      {items.length === 0 ? (
        <text x={x + 8} y={y + 23} className="model-tip-name">
          无消耗
        </text>
      ) : (
        items.map((it, i) => (
          <g key={it.name}>
            <circle cx={x + 10} cy={y + 24 + i * 11} r={2.6} fill={it.color} />
            <text x={x + 17} y={y + 27 + i * 11} className="model-tip-name">
              {clip(it.name, 14)}
            </text>
            <text x={x + w - 8} y={y + 27 + i * 11} className="model-tip-value" textAnchor="end">
              {fmt(it.value)}
            </text>
          </g>
        ))
      )}
    </g>
  );
}

/** 趋势：堆叠面积图 */
function AreaChart({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const xs = data.trendXs;
  const W = Math.max(320, chartW);
  const H = 132;
  const padL = 40;
  const padR = 14;
  const padT = 10;
  const padB = 18;
  const plotH = H - padT - padB;
  const plotW = W - padL - padR;
  const baseY = padT + plotH;

  const series = visible.map((v) => ({
    name: v.name,
    color: v.color,
    values: data.trendValues[v.index],
  }));
  const totals = xs.map((_, i) => series.reduce((n, s) => n + s.values[i], 0));
  const maxV = Math.max(...totals, 0.0001);
  const px = xs.map((x) => padL + x.pos * plotW);
  const yOf = (v: number) => padT + plotH * (1 - v / maxV);

  const boundary = (k: number) =>
    xs.map((_, i) => {
      let sum = 0;
      for (let s = 0; s <= k; s++) sum += series[s].values[i];
      return { x: px[i], y: yOf(sum) };
    });

  const areas = series.map((s, k) => {
    if (xs.length === 0) return { d: '', color: s.color, name: s.name };
    const top = boundary(k);
    const bottom = k === 0 ? xs.map((_, i) => ({ x: px[i], y: baseY })) : boundary(k - 1);
    const d =
      `M${top[0].x.toFixed(1)},${top[0].y.toFixed(1)}` +
      smoothSegments(top) +
      ` L${bottom[bottom.length - 1].x.toFixed(1)},${bottom[bottom.length - 1].y.toFixed(1)}` +
      smoothSegments([...bottom].reverse()) +
      ' Z';
    return { d, color: s.color, name: s.name };
  });

  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: maxV * f,
    y: padT + plotH * (1 - f),
  }));

  const xTicks = (() => {
    if (xs.length === 0) return [] as Array<{ x: number; label: string }>;
    if (data.singleDay) {
      return [0, 0.25, 0.5, 0.75, 1].map((pos) => ({
        x: padL + pos * plotW,
        label: ['00', '06', '12', '18', '24'][Math.round(pos * 4)],
      }));
    }
    if (xs.length === 1) return [{ x: padL + 0.5 * plotW, label: xs[0].full.slice(5) }];
    const idx = [0, Math.floor((xs.length - 1) / 2), xs.length - 1];
    return idx.map((i) => ({ x: px[i], label: xs[i].full.slice(5) }));
  })();

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL, padR },
    (x) => {
      if (px.length === 0) return null;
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
    },
    [xs, data, visible, chartW],
  );

  const hoverIdx = hover !== null && xs[hover] ? hover : null;
  const items = hoverIdx === null ? [] : tipRows(data, visible, (v) => data.trendValues[v.index][hoverIdx]);
  const tipW = 132;
  const tipH = items.length === 0 ? 30 : 18 + (items.length + 1) * 11 + 6;
  const tipX = hoverIdx === null ? 0 : Math.min(Math.max(px[hoverIdx] - tipW / 2, 2), W - tipW - 2);

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型趋势">
      {yTicks.map((t) => {
        // 1px 虚线对齐半像素，避免落在分数坐标上被拆成两行半透明（发虚）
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
        <clipPath id="model-trend-clip">
          <rect x={padL} y={padT} width={plotW} height={plotH} />
        </clipPath>
      </defs>

      <g clipPath="url(#model-trend-clip)">
        {/* 不描细边：0.8px 深色描边在非 Retina 屏上会被光栅化成阶梯状锯齿，
            只保留填充让边缘由覆盖率抗锯齿平滑过渡 */}
        {areas.map((a) => (
          <path key={a.name} d={a.d} fill={a.color} fillOpacity={0.55} />
        ))}
      </g>

      {xTicks.map((t) => (
        <text key={t.label} x={Math.round(t.x)} y={H - 4} className="trend-axis" textAnchor="middle">
          {t.label}
        </text>
      ))}

      {hoverIdx !== null && (
        <g>
          <line
            x1={Math.round(px[hoverIdx]) + 0.5}
            x2={Math.round(px[hoverIdx]) + 0.5}
            y1={padT}
            y2={baseY}
            className="trend-guide"
          />
          <TipBox
            x={tipX}
            y={2}
            w={tipW}
            h={tipH}
            title={data.singleDay ? xs[hoverIdx].full : xs[hoverIdx].full.slice(5)}
            total={fmt(totals[hoverIdx])}
            items={items}
          />
        </g>
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/** 折线：每个模型一条线，按小时 / 按天 */
function LineChart({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const { bins } = data;
  const W = Math.max(320, chartW);
  const H = 148;
  const padL = 40;
  const padR = 14;
  const padT = 10;
  const padB = 20;
  const plotH = H - padT - padB;
  const plotW = W - padL - padR;
  const baseY = padT + plotH;
  const n = bins.length;
  const slot = plotW / Math.max(1, n);
  /** 数据点落在桶中心，与柱状图对齐 */
  const cx = (i: number) => padL + (i + 0.5) * slot;

  const series = visible.map((v) => ({
    name: v.name,
    color: v.color,
    values: data.binValues[v.index],
  }));
  const maxV = series.reduce(
    (m, s) => s.values.reduce((mm, val) => (val > mm ? val : mm), m),
    0.0001,
  );
  const py = (v: number) => padT + plotH * (1 - v / maxV);

  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: maxV * f,
    y: padT + plotH * (1 - f),
  }));

  const xTicks = (() => {
    if (n === 0) return [] as Array<{ x: number; label: string }>;
    if (data.singleDay) {
      return [0, 6, 12, 18].map((h) => ({ x: cx(h), label: bins[h].label }));
    }
    if (n <= 10) return bins.map((b, i) => ({ x: cx(i), label: b.label }));
    const idx = [0, Math.floor((n - 1) / 2), n - 1];
    return idx.map((i) => ({ x: cx(i), label: bins[i].label }));
  })();

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL, padR },
    (x) => {
      if (n === 0) return null;
      const i = Math.floor((x - padL) / slot);
      return Math.min(n - 1, Math.max(0, i));
    },
    [bins, data, visible, chartW],
  );

  const hoverIdx = hover !== null && bins[hover] ? hover : null;
  const totals = hoverIdx === null
    ? 0
    : visible.reduce((sum, v) => sum + data.binValues[v.index][hoverIdx], 0);
  const items = hoverIdx === null ? [] : tipRows(data, visible, (v) => data.binValues[v.index][hoverIdx]);
  const tipW = 132;
  const tipH = items.length === 0 ? 30 : 18 + (items.length + 1) * 11 + 6;
  const tipX =
    hoverIdx === null ? 0 : Math.min(Math.max(cx(hoverIdx) - tipW / 2, 2), W - tipW - 2);

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型折线图">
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
        <clipPath id="model-line-clip">
          <rect x={padL} y={padT} width={plotW} height={plotH} />
        </clipPath>
      </defs>

      <g clipPath="url(#model-line-clip)">
        {series.map((s) => {
          const pts = s.values.map((val, i) => ({ x: cx(i), y: py(val) }));
          const d = smoothPath(pts);
          if (!d) return null;
          return (
            <g key={s.name}>
              {n > 1 && (
                <path
                  d={d}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={1.6}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {n > 1 &&
                n <= 14 &&
                pts.map((p, i) => (
                  <circle key={i} cx={p.x} cy={p.y} r={1.8} fill={s.color} fillOpacity={0.9} />
                ))}
              {n === 1 && <circle cx={pts[0].x} cy={pts[0].y} r={2.6} fill={s.color} />}
            </g>
          );
        })}
      </g>

      <line
        x1={padL}
        x2={W - padR}
        y1={Math.round(baseY) + 0.5}
        y2={Math.round(baseY) + 0.5}
        className="trend-grid"
      />

      {xTicks.map((t) => (
        <text key={t.label} x={Math.round(t.x)} y={H - 5} className="trend-axis" textAnchor="middle">
          {t.label}
        </text>
      ))}

      {hoverIdx !== null && (
        <g>
          <line
            x1={Math.round(cx(hoverIdx)) + 0.5}
            x2={Math.round(cx(hoverIdx)) + 0.5}
            y1={padT}
            y2={baseY}
            className="trend-guide"
          />
          <TipBox
            x={tipX}
            y={2}
            w={tipW}
            h={tipH}
            title={bins[hoverIdx].full}
            total={fmt(totals)}
            items={items}
          />
        </g>
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/** 柱状：按小时 / 按天堆叠 */
function BarChart({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const { bins } = data;
  const W = Math.max(320, chartW);
  const H = 132;
  const padL = 40;
  const padR = 14;
  const padT = 10;
  const padB = 18;
  const plotH = H - padT - padB;
  const plotW = W - padL - padR;
  const baseY = padT + plotH;
  const n = bins.length;
  const slot = plotW / Math.max(1, n);
  const barW = Math.max(2, Math.min(26, slot * 0.62));

  const totals = bins.map((_, i) =>
    visible.reduce((sum, v) => sum + data.binValues[v.index][i], 0),
  );
  const maxV = Math.max(...totals, 0.0001);
  const yOf = (v: number) => padT + plotH * (1 - v / maxV);
  /** 取整到整像素：柱体边界落在整数像素上，避免 1x 屏被光栅化出半透明毛边 */
  const yPix = (v: number) => Math.round(yOf(v));
  /** 柱子的横向像素边界：左右边都取整，宽度为整数 */
  const barWidth = Math.max(1, Math.round(barW));
  const barLeft = (i: number) => Math.round(padL + i * slot + (slot - barWidth) / 2);
  /** 悬停高亮列取整对齐 */
  const colX = (i: number) => Math.round(padL + i * slot);
  const colW = (i: number) =>
    Math.round(padL + (i + 1) * slot) - Math.round(padL + i * slot);

  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: maxV * f,
    y: padT + plotH * (1 - f),
  }));

  const xTicks = (() => {
    if (n === 0) return [] as Array<{ x: number; label: string }>;
    if (data.singleDay) {
      // 24 小时：每 6 小时标一次
      return [0, 6, 12, 18].map((h) => ({
        x: padL + (h + 0.5) * slot,
        label: bins[h].label,
      }));
    }
    if (n <= 10) return bins.map((b, i) => ({ x: padL + (i + 0.5) * slot, label: b.label }));
    const idx = [0, Math.floor((n - 1) / 2), n - 1];
    return idx.map((i) => ({ x: padL + (i + 0.5) * slot, label: bins[i].label }));
  })();

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL, padR },
    (x) => {
      if (n === 0) return null;
      const i = Math.floor((x - padL) / slot);
      return Math.min(n - 1, Math.max(0, i));
    },
    [bins, data, visible, chartW],
  );

  const hoverIdx = hover !== null && bins[hover] ? hover : null;
  const items = hoverIdx === null ? [] : tipRows(data, visible, (v) => data.binValues[v.index][hoverIdx]);
  const tipW = 132;
  const tipH = items.length === 0 ? 30 : 18 + (items.length + 1) * 11 + 6;
  const tipX =
    hoverIdx === null
      ? 0
      : Math.min(Math.max(padL + (hoverIdx + 0.5) * slot - tipW / 2, 2), W - tipW - 2);

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型柱状图">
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

      {hoverIdx !== null && (
        <rect
          x={colX(hoverIdx)}
          y={padT}
          width={colW(hoverIdx)}
          height={plotH}
          className="bar-hover-col"
        />
      )}

      {bins.map((bin, i) => {
        let cum = 0;
        const x = barLeft(i);
        return (
          <g key={bin.full}>
            {visible.map((v) => {
              const val = data.binValues[v.index][i];
              const yBottom = yPix(cum);
              const yTop = yPix(cum + val);
              cum += val;
              if (val <= 0) return null;
              return (
                <rect
                  key={v.name}
                  x={x}
                  y={yTop}
                  width={barWidth}
                  height={Math.max(1, yBottom - yTop)}
                  fill={v.color}
                  fillOpacity={hoverIdx === null || hoverIdx === i ? 0.82 : 0.45}
                />
              );
            })}
          </g>
        );
      })}

      <line x1={padL} x2={W - padR} y1={Math.round(baseY) + 0.5} y2={Math.round(baseY) + 0.5} className="trend-grid" />

      {xTicks.map((t) => (
        <text key={t.label} x={Math.round(t.x)} y={H - 4} className="trend-axis" textAnchor="middle">
          {t.label}
        </text>
      ))}

      {hoverIdx !== null && (
        <TipBox
          x={tipX}
          y={2}
          w={tipW}
          h={tipH}
          title={bins[hoverIdx].full}
          total={fmt(totals[hoverIdx])}
          items={items}
        />
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/** 占比：环形图 + 右侧明细 */
function DonutView({
  data,
  visible,
}: {
  data: ChartData;
  visible: VisibleModel[];
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = 200;
  const H = 168;
  const cx = 100;
  const cy = 84;
  const ro = 64;
  const ri = 40;

  const slices = visible
    .map((v) => {
      const a = data.aggs[v.index];
      return { name: v.name, color: v.color, credit: a.credit, count: a.count };
    })
    .filter((s) => s.credit > 0);
  const total = slices.reduce((n, s) => n + s.credit, 0);
  const totalCount = slices.reduce((n, s) => n + s.count, 0);

  let acc = 0;
  const segs = slices.map((s) => {
    const share = total > 0 ? s.credit / total : 0;
    const start = acc;
    acc += share * 360;
    return { ...s, share, start, end: acc };
  });

  const polar = (r: number, deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const slicePath = (start: number, end: number) => {
    const sweep = end - start;
    const large = sweep > 180 ? 1 : 0;
    const o0 = polar(ro, start);
    const o1 = polar(ro, end);
    const i1 = polar(ri, end);
    const i0 = polar(ri, start);
    return (
      `M${o0.x.toFixed(2)},${o0.y.toFixed(2)}` +
      ` A${ro},${ro} 0 ${large} 1 ${o1.x.toFixed(2)},${o1.y.toFixed(2)}` +
      ` L${i1.x.toFixed(2)},${i1.y.toFixed(2)}` +
      ` A${ri},${ri} 0 ${large} 0 ${i0.x.toFixed(2)},${i0.y.toFixed(2)} Z`
    );
  };

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL: 0, padR: 0 },
    (x, y) => {
      if (segs.length === 0) return null;
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r < ri - 2 || r > ro + 2) return null;
      const ang = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
      const i = segs.findIndex((s) => ang >= s.start && ang < s.end);
      return i >= 0 ? i : null;
    },
    [data, visible],
  );

  const active = hover !== null ? segs[hover] : null;
  const hoverSlice = hover !== null && segs[hover] ? hover : null;

  return (
    <div className="donut-wrap">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="donut-svg"
        style={{ width: W, height: H }}
        role="img"
        aria-label="模型占比"
      >
        {segs.length === 1 ? (
          <circle
            cx={cx}
            cy={cy}
            r={(ro + ri) / 2}
            fill="none"
            stroke={segs[0].color}
            strokeWidth={ro - ri}
          />
        ) : (
          segs.map((s, i) => (
            <path
              key={s.name}
              d={slicePath(s.start, s.end)}
              fill={s.color}
              fillOpacity={hoverSlice === null || hoverSlice === i ? 0.95 : 0.3}
              stroke="var(--surface)"
              strokeWidth={1.5}
            />
          ))
        )}

        {active ? (
          <>
            <text x={cx} y={cy - 12} className="donut-center-name" textAnchor="middle">
              {clip(active.name, 9)}
            </text>
            <text x={cx} y={cy + 6} className="donut-center-value" textAnchor="middle">
              {fmt(active.credit)}
            </text>
            <text x={cx} y={cy + 21} className="donut-center-sub" textAnchor="middle">
              {(active.share * 100).toFixed(1)}% · {active.count} 次
            </text>
          </>
        ) : (
          <>
            <text x={cx} y={cy - 12} className="donut-center-sub" textAnchor="middle">
              总积分
            </text>
            <text x={cx} y={cy + 7} className="donut-center-value" textAnchor="middle">
              {fmt(total)}
            </text>
            <text x={cx} y={cy + 22} className="donut-center-sub" textAnchor="middle">
              {totalCount} 次 · {segs.length} 个模型
            </text>
          </>
        )}

        <rect
          x={0}
          y={0}
          width={W}
          height={H}
          fill="transparent"
          onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
          onMouseLeave={() => setHover(null)}
        />
      </svg>

      <div className="donut-list">
        {segs.map((s, i) => (
          <div
            key={s.name}
            className={`donut-row${hoverSlice === i ? ' on' : ''}`}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            <i style={{ background: s.color }} />
            <span className="donut-name" title={s.name}>
              {s.name}
            </span>
            <span className="donut-credit">{fmt(s.credit)}</span>
            <span className="donut-pct">{(s.share * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 饼图：整圆切片（无中空）+ 右侧明细 */
function PieView({
  data,
  visible,
}: {
  data: ChartData;
  visible: VisibleModel[];
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = 200;
  const H = 168;
  const cx = 100;
  const cy = 84;
  const r = 66;

  const slices = visible
    .map((v) => {
      const a = data.aggs[v.index];
      return { name: v.name, color: v.color, credit: a.credit, count: a.count };
    })
    .filter((s) => s.credit > 0);
  const total = slices.reduce((n, s) => n + s.credit, 0);
  const totalCount = slices.reduce((n, s) => n + s.count, 0);

  let acc = 0;
  const segs = slices.map((s) => {
    const share = total > 0 ? s.credit / total : 0;
    const start = acc;
    acc += share * 360;
    return { ...s, share, start, end: acc };
  });

  const polar = (rad: number, deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return { x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) };
  };

  const slicePath = (start: number, end: number) => {
    const sweep = end - start;
    const large = sweep > 180 ? 1 : 0;
    const p0 = polar(r, start);
    const p1 = polar(r, end);
    return (
      `M${cx},${cy} L${p0.x.toFixed(2)},${p0.y.toFixed(2)}` +
      ` A${r},${r} 0 ${large} 1 ${p1.x.toFixed(2)},${p1.y.toFixed(2)} Z`
    );
  };

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL: 0, padR: 0 },
    (x, y) => {
      if (segs.length === 0) return null;
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r + 2) return null;
      const ang = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360;
      const i = segs.findIndex((s) => ang >= s.start && ang < s.end);
      return i >= 0 ? i : null;
    },
    [data, visible],
  );

  const hoverSlice = hover !== null && segs[hover] ? hover : null;
  const active = hoverSlice !== null ? segs[hoverSlice] : null;

  return (
    <div className="donut-wrap">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="donut-svg"
        style={{ width: W, height: H }}
        role="img"
        aria-label="模型饼图"
      >
        {segs.length === 1 ? (
          <circle cx={cx} cy={cy} r={r} fill={segs[0].color} fillOpacity={0.95} />
        ) : (
          segs.map((s, i) => (
            <path
              key={s.name}
              d={slicePath(s.start, s.end)}
              fill={s.color}
              fillOpacity={hoverSlice === null || hoverSlice === i ? 0.95 : 0.32}
              stroke="var(--surface)"
              strokeWidth={1.5}
            />
          ))
        )}

        {/* 切片内标注百分比（大块常显整数，小切片悬停时显示一位小数） */}
        {segs.map((s, i) => {
          const isActive = hoverSlice === i;
          if (s.share < 0.08 && !isActive) return null;
          const p = polar(r * 0.62, (s.start + s.end) / 2);
          return (
            <text
              key={s.name}
              x={p.x}
              y={p.y + 3}
              className="pie-pct"
              textAnchor="middle"
              opacity={hoverSlice === null || isActive ? 1 : 0.45}
              pointerEvents="none"
            >
              {s.share >= 0.08 ? `${Math.round(s.share * 100)}%` : `${(s.share * 100).toFixed(1)}%`}
            </text>
          );
        })}

        <rect
          x={0}
          y={0}
          width={W}
          height={H}
          fill="transparent"
          onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
          onMouseLeave={() => setHover(null)}
        />
      </svg>

      <div className="pie-side">
        {active ? (
          <div className="pie-active">
            <i style={{ background: active.color }} />
            <span className="donut-name" title={active.name}>
              {clip(active.name, 14)}
            </span>
            <span className="donut-credit">{fmt(active.credit)}</span>
            <span className="donut-pct">{(active.share * 100).toFixed(1)}%</span>
          </div>
        ) : (
          <div className="pie-active pie-sum">
            <span className="donut-name">合计</span>
            <span className="donut-credit">{fmt(total)}</span>
            <span className="donut-pct">{totalCount} 次</span>
          </div>
        )}
        <div className="donut-list">
          {segs.map((s, i) => (
            <div
              key={s.name}
              className={`donut-row${hoverSlice === i ? ' on' : ''}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <i style={{ background: s.color }} />
              <span className="donut-name" title={s.name}>
                {s.name}
              </span>
              <span className="donut-credit">{fmt(s.credit)}</span>
              <span className="donut-pct">{(s.share * 100).toFixed(1)}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 排行：横向条形 */
function RankView({ data, visible }: { data: ChartData; visible: VisibleModel[] }) {
  const rows = visible.map((v) => data.aggs[v.index]);
  const max = Math.max(...rows.map((r) => r.credit), 0.0001);
  return (
    <div className="rank-list">
      {rows.map((r, i) => (
        <div className="rank-row" key={r.name}>
          <span className="rank-no">{i + 1}</span>
          <i className="rank-dot" style={{ background: visible[i].color }} />
          <div className="rank-main">
            <div className="rank-top">
              <span className="rank-name" title={r.name}>
                {r.name}
              </span>
              <span className="rank-values">
                <b>{fmt(r.credit)}</b> 分 · {(r.share * 100).toFixed(1)}%
              </span>
            </div>
            <div className="rank-bar">
              <i
                style={{
                  width: `${Math.max(1.5, (r.credit / max) * 100)}%`,
                  background: visible[i].color,
                }}
              />
            </div>
            <div className="rank-sub">
              {r.count} 次 · 平均 {fmt(r.avg)} 分/次
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** 时段：模型 × 24 小时热力矩阵 */
function HourHeat({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = Math.max(320, chartW);
  const labelW = 120;
  const rightPad = 6;
  const cellW = (W - labelW - rightPad) / 24;
  const cellH = 16;
  const top = 14;
  const rows = visible.length;
  const H = top + rows * cellH + 2;

  let max = 0.0001;
  for (const v of visible) {
    for (const h of data.aggs[v.index].hours) if (h > max) max = h;
  }

  // 24 列的整数像素边界：格子落在整像素上，1x 屏不会出现半透明毛边
  const colEdges = Array.from({ length: 25 }, (_, h) => Math.round(labelW + h * cellW));
  const colW = (h: number) => colEdges[h + 1] - colEdges[h];

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL: labelW, padR: rightPad },
    (x, y) => {
      if (rows === 0) return null;
      let col = Math.floor((x - labelW) / cellW);
      col = Math.min(23, Math.max(0, col));
      const row = Math.floor((y - top) / cellH);
      if (col < 0 || col > 23 || row < 0 || row >= rows) return null;
      return row * 24 + col;
    },
    [data, visible, chartW],
  );

  const hoverRow = hover !== null ? Math.floor(hover / 24) : null;
  const hoverCol = hover !== null ? hover % 24 : null;
  const hoverModel = hoverRow !== null ? visible[hoverRow] : null;
  const hoverAgg = hoverModel ? data.aggs[hoverModel.index] : null;
  const tipW = 148;
  const tipH = 32;
  // 悬停在格子右侧显示提示；靠右放不下时改到左侧
  const cellX = hoverCol === null ? 0 : labelW + (hoverCol + 0.5) * cellW;
  const cellY = hoverRow === null ? 0 : top + hoverRow * cellH;
  const tipX =
    hoverCol === null
      ? 0
      : cellX + cellW / 2 + 6 + tipW > W - 2
        ? Math.max(2, cellX - cellW / 2 - 6 - tipW)
        : cellX + cellW / 2 + 6;
  const tipY = hoverRow === null ? 0 : Math.min(Math.max(cellY + cellH / 2 - tipH / 2, 2), H - tipH - 2);

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型时段分布">
      {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
        <text
          key={h}
          x={Math.round((colEdges[h] + colEdges[h + 1]) / 2)}
          y={10}
          className="trend-axis"
          textAnchor="middle"
        >
          {pad(h)}
        </text>
      ))}

      {visible.map((v, r) => {
        const agg = data.aggs[v.index];
        return (
          <g key={v.name}>
            <text x={labelW - 8} y={top + r * cellH + 11} className="heat-row-label" textAnchor="end">
              {clip(v.name, 14)}
            </text>
            {agg.hours.map((val, h) => {
              const active = hoverRow === r && hoverCol === h;
              const ratio = val > 0 ? Math.min(1, val / max) : 0;
              return (
                <rect
                  key={h}
                  x={colEdges[h] + 1}
                  y={top + r * cellH + 1}
                  width={Math.max(1, colW(h) - 2)}
                  height={cellH - 2}
                  rx={2}
                  fill={val > 0 ? v.color : 'var(--surface-2)'}
                  fillOpacity={val > 0 ? 0.22 + 0.78 * ratio : 0.55}
                  stroke={active ? 'var(--text-1)' : 'none'}
                  strokeWidth={active ? 1 : 0}
                />
              );
            })}
          </g>
        );
      })}

      {hoverModel && hoverAgg && hoverCol !== null && (
        <g className="trend-hover" pointerEvents="none">
          <rect x={tipX} y={tipY} width={tipW} height={tipH} rx={6} className="trend-tip" />
          <text x={tipX + 8} y={tipY + 12} className="trend-tip-time">
            {clip(hoverModel.name, 12)} · {pad(hoverCol)}:00–{pad((hoverCol + 1) % 24)}:00
          </text>
          <text x={tipX + 8} y={tipY + 25} className="trend-tip-value">
            {fmt(hoverAgg.hours[hoverCol])} 分 · {hoverAgg.hourCounts[hoverCol]} 次
          </text>
        </g>
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/**
 * 热力：星期 × 24 小时 的消耗强度方格
 * 每格颜色 = 该时段消耗最多的模型（可见模型里），深浅 = 积分占比
 */
function WeekHeat({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = Math.max(320, chartW);
  const labelW = 28;
  const rightPad = 8;
  const top = 16;
  const bottom = 2;
  const cellW = (W - labelW - rightPad) / 24;
  const cellH = 17;
  const H = top + 7 * cellH + bottom;

  // 每格：可见模型按积分汇总，取消耗最大的模型决定色相
  const cells = Array.from({ length: 7 }, (_, d) =>
    Array.from({ length: 24 }, (_, h) => {
      let credit = 0;
      let count = 0;
      let topModel: VisibleModel | null = null;
      let topCredit = 0;
      for (const v of visible) {
        const a = data.aggs[v.index];
        const c = a.weekdayHours[d][h];
        if (c > 0) {
          credit += c;
          count += a.weekdayHourCounts[d][h];
          if (c > topCredit) {
            topCredit = c;
            topModel = v;
          }
        }
      }
      return { credit, count, topModel, topCredit };
    }),
  );
  let max = 0.0001;
  for (const row of cells) for (const c of row) if (c.credit > max) max = c.credit;

  // 24 列的整数像素边界：格子落在整像素上，1x 屏不会出现半透明毛边
  const colEdges = Array.from({ length: 25 }, (_, h) => Math.round(labelW + h * cellW));
  const colW = (h: number) => colEdges[h + 1] - colEdges[h];

  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL: labelW, padR: rightPad },
    (x, y) => {
      const h = Math.floor((x - labelW) / cellW);
      const d = Math.floor((y - top) / cellH);
      if (h < 0 || h > 23 || d < 0 || d > 6) return null;
      return d * 24 + h;
    },
    [data, visible, chartW],
  );

  const hoverD = hover !== null ? Math.floor(hover / 24) : null;
  const hoverH = hover !== null ? hover % 24 : null;
  const hoverCell = hoverD !== null && hoverH !== null ? cells[hoverD][hoverH] : null;
  const tipW = 178;
  const tipH = hoverCell && hoverCell.topModel ? 47 : 30;
  const tipX =
    hoverH === null
      ? 0
      : Math.min(
          Math.max(labelW + (hoverH + 0.5) * cellW - tipW / 2, 2),
          W - tipW - 2,
        );
  const tipY =
    hoverD === null
      ? 0
      : top + hoverD * cellH + cellH + 4 + tipH > H
        ? Math.max(2, top + hoverD * cellH - tipH - 4)
        : top + hoverD * cellH + cellH + 4;

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型热力图">
      {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
        <text
          key={h}
          x={Math.round((colEdges[h] + colEdges[h + 1]) / 2)}
          y={10}
          className="trend-axis"
          textAnchor="middle"
        >
          {pad(h)}
        </text>
      ))}

      {WEEKDAYS.map((wd, d) => (
        <text
          key={wd}
          x={labelW - 7}
          y={top + d * cellH + 12}
          className="heat-row-label"
          textAnchor="end"
        >
          {wd}
        </text>
      ))}

      {cells.map((row, d) =>
        row.map((c, h) => {
          const active = hoverD === d && hoverH === h;
          const ratio = c.credit > 0 ? Math.min(1, c.credit / max) : 0;
          return (
            <rect
              key={`${d}-${h}`}
              x={colEdges[h] + 1}
              y={top + d * cellH + 1}
              width={Math.max(1, colW(h) - 2)}
              height={cellH - 2}
              rx={2}
              fill={c.topModel ? c.topModel.color : 'var(--surface-2)'}
              fillOpacity={c.topModel ? 0.16 + 0.78 * ratio : 0.55}
              stroke={active ? 'var(--text-1)' : 'none'}
              strokeWidth={active ? 1 : 0}
            />
          );
        }),
      )}

      {hoverCell && hoverD !== null && hoverH !== null && (
        <g className="trend-hover" pointerEvents="none">
          <rect x={tipX} y={tipY} width={tipW} height={tipH} rx={6} className="trend-tip" />
          <text x={tipX + 8} y={tipY + 13} className="trend-tip-time">
            周{WEEKDAYS[hoverD]} {pad(hoverH)}:00–{pad((hoverH + 1) % 24)}:00
          </text>
          {hoverCell.topModel ? (
            <>
              <text x={tipX + 8} y={tipY + 27} className="trend-tip-value">
                {fmt(hoverCell.credit)} 分 · {hoverCell.count} 次
              </text>
              <text x={tipX + 8} y={tipY + 40} className="trend-tip-time">
                主要：{clip(hoverCell.topModel.name, 13)} · {fmt(hoverCell.topCredit)} 分
              </text>
            </>
          ) : (
            <text x={tipX + 8} y={tipY + 25} className="trend-tip-value">
              无消耗
            </text>
          )}
        </g>
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/**
 * 散点：每条请求一个点
 * 横轴 = 时刻（单日 00–24）或日期（多日各天），纵轴 = 单次积分，颜色 = 模型
 */
function ScatterView({
  data,
  visible,
  chartW,
}: {
  data: ChartData;
  visible: VisibleModel[];
  chartW: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = Math.max(320, chartW);
  const H = 148;
  const padL = 40;
  const padR = 14;
  const padT = 12;
  const padB = 20;
  const plotH = H - padT - padB;
  const plotW = W - padL - padR;
  const baseY = padT + plotH;

  // 只画可见模型的点
  const visibleIdx = new Set(visible.map((v) => v.index));
  const pts = data.points.filter((p) => visibleIdx.has(p.model));
  const maxV = pts.reduce((m, p) => (p.y > m ? p.y : m), 0.0001);
  /** 纵轴取整到"好看"的刻度上界：1/2/5 × 10^k */
  const niceMax = (() => {
    const raw = maxV * 1.08;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const f = raw / pow;
    const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return step * pow;
  })();

  const px = (p: { x: number }) => padL + p.x * plotW;
  const py = (y: number) => padT + plotH * (1 - y / niceMax);

  const yTicks = [0, 1 / 3, 2 / 3, 1].map((f) => ({
    value: niceMax * f,
    y: padT + plotH * (1 - f),
  }));

  const xTicks = (() => {
    if (data.singleDay) {
      return [0, 0.25, 0.5, 0.75, 1].map((pos) => ({
        x: padL + pos * plotW,
        label: ['00', '06', '12', '18', '24'][Math.round(pos * 4)],
      }));
    }
    const n = data.bins.length;
    if (n === 0) return [] as Array<{ x: number; label: string }>;
    if (n === 1) return [{ x: padL + 0.5 * plotW, label: data.bins[0].label }];
    if (n <= 7) {
      return data.bins.map((b, i) => ({ x: padL + ((i + 0.5) / n) * plotW, label: b.label }));
    }
    const idx = [0, Math.floor((n - 1) / 2), n - 1];
    return idx.map((i) => ({ x: padL + ((i + 0.5) / n) * plotW, label: data.bins[i].label }));
  })();

  // 命中：取离指针最近的可见点（限 12px 内）
  const { hover, setHover, pick } = useChartHover(
    svgRef,
    { W, H, padL, padR },
    (x, y) => {
      let best = -1;
      let bestD = 14;
      pts.forEach((p, i) => {
        const dx = px(p) - x;
        const dy = py(p.y) - y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return best >= 0 ? best : null;
    },
    [data, visible, chartW],
  );

  const hoverPt = hover !== null && pts[hover] ? pts[hover] : null;
  const hoverModel = hoverPt ? data.models[hoverPt.model] : null;
  const tipW = 138;
  const tipH = 34;
  const tipX = hoverPt
    ? Math.min(Math.max(px(hoverPt) - tipW / 2, 2), W - tipW - 2)
    : 0;
  const tipY = hoverPt
    ? py(hoverPt.y) - tipH - 8 < 2
      ? py(hoverPt.y) + 10
      : py(hoverPt.y) - tipH - 8
    : 0;

  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="trend-svg" style={{ height: H }} role="img" aria-label="模型散点图">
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

      {/* 多日：日期分界线（浅色竖虚线） */}
      {!data.singleDay &&
        data.bins.length > 1 &&
        data.bins.slice(1).map((b, i) => {
          const gx = Math.round(padL + ((i + 1) / data.bins.length) * plotW) + 0.5;
          return (
            <line
              key={b.full}
              x1={gx}
              x2={gx}
              y1={padT}
              y2={baseY}
              className="trend-grid"
              opacity={0.6}
            />
          );
        })}

      <line
        x1={padL}
        x2={W - padR}
        y1={Math.round(baseY) + 0.5}
        y2={Math.round(baseY) + 0.5}
        className="trend-grid"
      />

      {/* 散点：先画非悬停点，悬停点最后画并加描边，保证在最上层 */}
      {pts.map((p, i) => {
        if (i === hover) return null;
        const m = data.models[p.model];
        return (
          <circle
            key={p.time + i}
            cx={px(p)}
            cy={py(p.y)}
            r={2.6}
            fill={m.color}
            fillOpacity={0.82}
          />
        );
      })}
      {hoverPt && hoverModel && (
        <circle
          cx={px(hoverPt)}
          cy={py(hoverPt.y)}
          r={4}
          fill={hoverModel.color}
          stroke="var(--surface)"
          strokeWidth={1.5}
        />
      )}

      {xTicks.map((t) => (
        <text key={t.label} x={Math.round(t.x)} y={H - 5} className="trend-axis" textAnchor="middle">
          {t.label}
        </text>
      ))}

      {hoverPt && hoverModel && (
        <g className="trend-hover" pointerEvents="none">
          <rect x={tipX} y={tipY} width={tipW} height={tipH} rx={6} className="trend-tip" />
          <text x={tipX + 8} y={tipY + 12} className="trend-tip-time">
            {clip(hoverModel.name, 15)} · {hoverPt.label}
          </text>
          <text x={tipX + 8} y={tipY + 26} className="trend-tip-value">
            {fmt(hoverPt.y)} 分
          </text>
        </g>
      )}

      <rect
        x={0}
        y={0}
        width={W}
        height={H}
        fill="transparent"
        onMouseMove={(e) => setHover(pick(e.clientX, e.clientY))}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
}

/**
 * 模型统计图表：同一份区间数据切换多种表现方式
 * 趋势（堆叠面积）/ 折线（每模型一条线）/ 柱状（按小时或按天堆叠）/ 饼图（实心切片）/
 * 占比（环形）/ 排行（横向条）/ 时段（模型×小时热力）/ 热力（星期×小时）/ 散点（单次请求）
 */
export default function ModelCharts({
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
  const [view, setView] = useState<View>('trend');
  /** 图例点击隐藏的模型（对所有视图生效） */
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const { wrapRef, chartW } = useChartWidth();

  const singleDay = focusDate ?? (range === 'today' ? todayISO() : null);

  const days = useMemo(() => {
    if (singleDay) return [] as string[];
    const today = new Date(`${todayISO()}T00:00:00`);
    let from: Date;
    let to: Date = today;
    if (range === 'cycle') {
      from = new Date(`${cycleStart}T00:00:00`);
      to = new Date(`${cycleEnd}T00:00:00`);
      to.setDate(to.getDate() - 1);
    } else if (range === 'all') {
      if (rows.length === 0) return [] as string[];
      const first = rows.reduce((a, b) => (a.requestTime < b.requestTime ? a : b)).requestTime.slice(0, 10);
      from = new Date(`${first}T00:00:00`);
    } else {
      from = new Date(today);
      from.setDate(from.getDate() - 6);
    }
    const list: string[] = [];
    const cur = new Date(from);
    while (cur <= to) {
      list.push(isoOf(cur));
      cur.setDate(cur.getDate() + 1);
    }
    return list;
  }, [rows, range, singleDay, cycleStart, cycleEnd]);

  const data = useMemo(() => buildChartData(rows, singleDay, days), [rows, singleDay, days]);

  const visible = useMemo<VisibleModel[]>(
    () =>
      data.models
        .map((m, index) => ({ ...m, index }))
        .filter((m) => !hidden.has(m.name)),
    [data, hidden],
  );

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

  const isEmpty = data.models.length === 0;
  const noVisible = !isEmpty && visible.length === 0;

  return (
    <section className="card">
      <div className="card-head">
        <div className="card-title-group">
          <span className="card-title">模型统计</span>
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

      <div className="view-tabs" role="tablist" aria-label="图表视图">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            role="tab"
            aria-selected={view === v.key}
            className={`chip${view === v.key ? ' active' : ''}`}
            onClick={() => setView(v.key)}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="trend-wrap" ref={wrapRef}>
        {isEmpty ? (
          <div className="detail-empty">这个区间没有请求记录</div>
        ) : noVisible ? (
          <div className="detail-empty">已隐藏全部模型，点击下方图例可恢复显示</div>
        ) : view === 'trend' ? (
          <AreaChart data={data} visible={visible} chartW={chartW} />
        ) : view === 'line' ? (
          <LineChart data={data} visible={visible} chartW={chartW} />
        ) : view === 'bar' ? (
          <BarChart data={data} visible={visible} chartW={chartW} />
        ) : view === 'pie' ? (
          <PieView data={data} visible={visible} />
        ) : view === 'donut' ? (
          <DonutView data={data} visible={visible} />
        ) : view === 'rank' ? (
          <RankView data={data} visible={visible} />
        ) : view === 'heat' ? (
          <HourHeat data={data} visible={visible} chartW={chartW} />
        ) : view === 'heatmap' ? (
          <WeekHeat data={data} visible={visible} chartW={chartW} />
        ) : (
          <ScatterView data={data} visible={visible} chartW={chartW} />
        )}
      </div>

      {!isEmpty && (
        <div className="model-legend">
          {data.models.map((s) => {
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
