import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Pos {
  left: number;
  top: number;
  placement: 'top' | 'bottom';
  /** 箭头相对提示框左边缘的像素位置 */
  arrow: number;
}

/**
 * 通用悬浮提示：挂在 body 下，自动避开视口边缘，带小箭头。
 * anchor 是被悬停元素的视口矩形；内容变化时由调用方重新渲染。
 */
export default function HoverTip({
  anchor,
  children,
}: {
  anchor: DOMRect;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Pos | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let placement: Pos['placement'] = 'top';
    let top = anchor.top - r.height - gap;
    if (top < 4) {
      placement = 'bottom';
      top = anchor.bottom + gap;
    }
    if (top + r.height > vh - 4) top = Math.max(4, vh - r.height - 4);

    let left = anchor.left + anchor.width / 2 - r.width / 2;
    left = Math.min(Math.max(4, left), vw - r.width - 4);
    const arrow = Math.min(Math.max(12, anchor.left + anchor.width / 2 - left), r.width - 12);
    setPos({ left, top, placement, arrow });
  }, [anchor, children]);

  return createPortal(
    <div
      ref={ref}
      className="hover-tip"
      data-placement={pos?.placement ?? 'top'}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      role="tooltip"
    >
      {pos && <span className="hover-tip-arrow" style={{ left: pos.arrow }} />}
      {children}
    </div>,
    document.body,
  );
}
