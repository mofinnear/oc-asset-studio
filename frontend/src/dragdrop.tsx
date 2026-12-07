import React from 'react';
import { Download } from 'lucide-react';

/**
 * v1.6 拖放桥接。
 *
 * 浏览器侧的 HTML5 拖放拿不到磁盘路径，也无法把文件真正放到访达；
 * 因此拖入 / 拖出都必须由原生壳（OC-Asset-Studio.app）接管：
 *   - 拖入：原生 WKWebView 子类拿到真实文件路径 → 通知页面 → 页面调用导入接口；
 *   - 拖出：页面在「导出把手」上 mousedown → 通知原生 → 原生在随后的 mouseDragged 里
 *     发起真正的 NSDraggingSession（访达才会落盘）。
 *
 * 普通浏览器里没有这条通道（window.webkit.messageHandlers.studio 不存在），
 * 此时导出把手不渲染，拖入也拿不到路径。
 */

type StudioMessage = { type: string; paths?: string[]; active?: boolean };

type StudioChannel = { postMessage: (msg: unknown) => void };

function nativeChannel(): StudioChannel | null {
  const w = window as unknown as {
    webkit?: { messageHandlers?: { studio?: StudioChannel } };
  };
  const h = w.webkit?.messageHandlers?.studio;
  return h && typeof h.postMessage === 'function' ? h : null;
}

/** 当前是否运行在原生壳窗口里（决定拖出入口是否可用）。 */
export function isNativeShell(): boolean {
  return nativeChannel() !== null;
}

/** 请求原生把若干文件拖到访达（真实落盘）。返回 false 表示当前环境没有原生通道。 */
export function exportToFinder(paths: string[]): boolean {
  const ch = nativeChannel();
  if (!ch) return false;
  const clean = paths.filter((p) => typeof p === 'string' && p.trim().length > 0);
  if (!clean.length) return false;
  ch.postMessage({ type: 'export-begin', paths: clean } satisfies StudioMessage);
  return true;
}

/**
 * 「导出到访达」把手。
 *
 * 关键点：把手自身必须 draggable=false 且 -webkit-user-drag:none，
 * 并且在 mousedown 里 preventDefault —— 否则浏览器会把这次手势当成祖先瓦片的
 * HTML5 拖拽（瓦片 draggable），原生就再也收不到 mouseDragged，拖出无从谈起。
 */
export function ExportHandle({
  paths,
  title,
  className,
}: {
  paths: string[];
  title?: string;
  className?: string;
}) {
  if (!isNativeShell()) return null;
  const label = title || '按住拖到访达，即可把文件导出到访达';
  return (
    <span
      className={`studio-export-handle ${className || ''}`}
      title={label}
      draggable={false}
      style={{ WebkitUserDrag: 'none' } as React.CSSProperties}
      onMouseDown={(e) => {
        // 必须拦下默认行为：否则祖先瓦片的 HTML5 拖拽会接管这次手势
        e.preventDefault();
        e.stopPropagation();
        exportToFinder(paths);
      }}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Download size={11} strokeWidth={2.6} />
    </span>
  );
}

/** 原生壳把拖进来的路径交给页面时调用。 */
export function setNativeDropHandler(
  handler: (paths: string[]) => void,
  onHover?: (active: boolean) => void
) {
  (window as unknown as { __studioNative?: (msg: StudioMessage) => void }).__studioNative = (
    msg: StudioMessage
  ) => {
    if (!msg) return;
    if (msg.type === 'drop-files' && Array.isArray(msg.paths)) handler(msg.paths);
    if (msg.type === 'drag-hover' && typeof onHover === 'function') onHover(!!msg.active);
  };
}

/** 素材库内容发生变化后广播，让已经挂载的视图自行刷新。 */
export function notifyAssetsChanged() {
  window.dispatchEvent(new CustomEvent('studio:assets-changed'));
}

/**
 * 浏览器降级：普通浏览器里拖文件到页面会让浏览器直接打开该文件（页面被替换）。
 * 这里在文档级拦截 dragover/drop，仅 preventDefault、不 stopPropagation，
 * 因此不会影响页面内部已有的 HTML5 拖放落点。
 */
export function installBrowserDropGuard() {
  if ((window as any).__studioDropGuardInstalled) return;
  (window as any).__studioDropGuardInstalled = true;
  document.addEventListener(
    'dragover',
    (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
      }
    },
    true
  );
  document.addEventListener(
    'drop',
    (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
      }
    },
    true
  );
}
