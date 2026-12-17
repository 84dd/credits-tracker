import { getCurrentWindow, cursorPosition } from '@tauri-apps/api/window';
import { inDesktop } from './api';

export interface ViewportPoint {
  /** 相对 webview 视口左上角的 CSS 像素坐标 */
  x: number;
  y: number;
}

/**
 * 鼠标移动兜底：macOS 上窗口不是 key window 时，WKWebView 收不到 mousemove，
 * 图表悬停（tooltip）要点击窗口激活后才生效。
 * 这里在窗口失焦期间用原生光标位置换算成视口坐标，交给调用方自行命中检测；
 * 窗口聚焦时原生事件正常，停止轮询。
 * 返回取消监听的函数。
 */
export function watchCursor(onMove: (pt: ViewportPoint | null) => void): () => void {
  if (!inDesktop()) return () => {};
  const win = getCurrentWindow();
  let timer: number | null = null;
  let disposed = false;
  let unlisten: (() => void) | null = null;

  const poll = async () => {
    if (disposed) return;
    // 窗口被隐藏到托盘时不再轮询，省掉无意义的光标查询
    if (document.hidden) {
      onMove(null);
      return;
    }
    try {
      const [cursor, inner, scale] = await Promise.all([
        cursorPosition(),
        win.innerPosition(),
        win.scaleFactor(),
      ]);
      const x = (cursor.x - inner.x) / scale;
      const y = (cursor.y - inner.y) / scale;
      const inside = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
      onMove(inside ? { x, y } : null);
    } catch {
      onMove(null);
    }
  };

  const start = () => {
    if (timer !== null || disposed) return;
    timer = window.setInterval(() => void poll(), 80);
    void poll();
  };
  const stop = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  void win
    .onFocusChanged(({ payload: focused }) => {
      if (focused) stop();
      else start();
    })
    .then((fn) => {
      unlisten = fn;
      if (disposed) {
        fn();
        return;
      }
      void win
        .isFocused()
        .then((focused) => {
          if (!focused) start();
        })
        .catch(() => {});
    })
    .catch(() => {});

  return () => {
    disposed = true;
    stop();
    unlisten?.();
  };
}
