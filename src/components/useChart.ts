import { useEffect, useRef, useState, type RefObject } from 'react';
import { watchCursor } from '../cursor';

/** 让 svg 按容器实际宽度绘制，避免等比缩放留白（容器必须始终渲染） */
export function useChartWidth(initial = 640) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [chartW, setChartW] = useState(initial);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setChartW(el.clientWidth));
    ro.observe(el);
    setChartW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return { wrapRef, chartW };
}

/**
 * 图表悬停：聚焦时走原生 onMouseMove，失焦时用原生光标轮询兜底
 * （WKWebView 非 key window 不派发 mousemove）。
 * hit(x, y) 接收 svg 坐标系里的点，返回命中下标或 null。
 */
export function useChartHover<T extends Element>(
  svgRef: RefObject<T | null>,
  dims: { W: number; H: number; padL: number; padR: number },
  hit: (x: number, y: number) => number | null,
  deps: unknown[],
) {
  const [hover, setHover] = useState<number | null>(null);
  const { W, H, padL, padR } = dims;

  const pick = (clientX: number, clientY: number): number | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    const x = ((clientX - r.left) / r.width) * W;
    const y = ((clientY - r.top) / r.height) * H;
    if (x < padL || x > W - padR || y < 0 || y > H) return null;
    return hit(x, y);
  };

  useEffect(() => {
    return watchCursor((pt) => {
      if (!pt) {
        setHover(null);
        return;
      }
      setHover(pick(pt.x, pt.y));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W, H, padL, padR, ...deps]);

  return { hover, setHover, pick };
}
