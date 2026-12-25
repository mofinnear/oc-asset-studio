import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ChevronRight, Columns2, Folder, FolderOpen, RefreshCw } from 'lucide-react';
import { api, type FsEntry } from '../api';
import { notifyAssetsChanged } from '../dragdrop';
import { ExportHandle } from '../dragdrop';

/**
 * v1.7 双栏文件管理。
 *
 * 业主诉求：「可以并列开两个（或多个）目录，可以从一个目录里，往另一个目录拖拽文件。」
 * 这里实现固定两栏：左右各浏览一个真实的文件系统目录，
 * 从一栏按住文件拖到另一栏（也可以拖到另一栏里的某个文件夹上）即完成搬运。
 *
 * 动作语义与访达一致：
 *   - 同一磁盘 → 移动；
 *   - 跨磁盘   → 复制（原件留在原处）；
 *   - 拖拽中按住 ⌘ → 一律复制。
 *
 * 拖拽用鼠标事件自己实现（mousedown → mousemove → mouseup），
 * 不依赖 HTML5 DragEvent：原生壳里 HTML5 拖拽会被 WebKit 接管，
 * 自己算落点更可控，也便于自动化取证。
 */

type PaneId = 'A' | 'B';

interface PaneState {
  currentPath: string;
  pathInput: string;
  parentPath: string | null;
  breadcrumbs: [string, string][];
  folders: FsEntry[];
  files: FsEntry[];
  selected: string[];
  loading: boolean;
  error: string | null;
}

interface DragState {
  paths: string[];
  from: PaneId;
  startX: number;
  startY: number;
  x: number;
  y: number;
  armed: boolean;
  overPane: PaneId | null;
  overFolder: string | null;
  copyMode: boolean;
}

/** 路径所在卷的根：Windows 盘符 / UNC / macOS /Volumes/xxx；其余 → 系统根 /。 */
export function volumeRootOf(p: string): string {
  if (/^[A-Za-z]:[\\/]/.test(p)) return `${p.slice(0, 2).toUpperCase()}\\`;
  if (p.startsWith('\\\\')) {
    const parts = p.slice(2).split(/[\\/]/).filter(Boolean);
    return parts.length >= 2 ? `\\\\${parts[0]}\\${parts[1]}` : p;
  }
  const parts = p.split('/').filter(Boolean);
  if (parts[0] === 'Volumes' && parts[1]) return `/Volumes/${parts[1]}`;
  return '/';
}

function dirNameOf(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  if (i < 0) return p;
  if (i === 0) return p[0];
  if (i === 2 && /^[A-Za-z]:/.test(p)) return p.slice(0, 3);
  return p.slice(0, i);
}

const IS_MAC_PLATFORM = /Mac/i.test(navigator.platform || navigator.userAgent || '');

function fmtSize(n: number): string {
  if (!n) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function emptyPane(): PaneState {
  return {
    currentPath: '',
    pathInput: '',
    parentPath: null,
    breadcrumbs: [],
    folders: [],
    files: [],
    selected: [],
    loading: false,
    error: null,
  };
}

export function DualPaneView({
  onNotify,
  onRefreshLibrary,
  onExit,
  initialPaths,
}: {
  onNotify: (msg: string) => void;
  onRefreshLibrary: () => void;
  onExit?: () => void;
  /** 初始目录（左栏 / 右栏）。缺省时两栏都从第一个可用卷根开始。 */
  initialPaths?: { a?: string; b?: string };
}) {
  const [panes, setPanes] = useState<Record<PaneId, PaneState>>({ A: emptyPane(), B: emptyPane() });
  const [roots, setRoots] = useState<{ name: string; path: string; kind: string }[]>([]);
  const [drag, setDrag] = useState<DragState | null>(null);

  const dragRef = useRef<DragState | null>(null);
  const panesRef = useRef(panes);
  panesRef.current = panes;

  const setDragState = (d: DragState | null) => {
    dragRef.current = d;
    setDrag(d);
  };

  const updatePane = (id: PaneId, patch: Partial<PaneState>) => {
    setPanes((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  };

  const navigate = async (id: PaneId, path: string) => {
    const target = (path || '').trim();
    if (!target) return;
    updatePane(id, { loading: true, error: null });
    try {
      const res = await api.browseFs(target);
      setPanes((prev) => ({
        ...prev,
        [id]: {
          ...prev[id],
          currentPath: res.current_path,
          pathInput: res.current_path,
          parentPath: res.parent_path,
          breadcrumbs: res.breadcrumbs || [],
          folders: res.folders || [],
          files: res.files || [],
          selected: [],
          loading: false,
          error: null,
        },
      }));
    } catch (e: any) {
      updatePane(id, { loading: false, error: e?.message || String(e) });
      onNotify(`无法打开目录: ${e?.message || e}`);
    }
  };

  const refreshAll = async () => {
    const cur = panesRef.current;
    await Promise.all([
      cur.A.currentPath ? navigate('A', cur.A.currentPath) : Promise.resolve(),
      cur.B.currentPath ? navigate('B', cur.B.currentPath) : Promise.resolve(),
    ]);
  };

  useEffect(() => {
    let alive = true;
    api
      .getFsRoots()
      .then((r) => {
        if (!alive) return;
        setRoots(r);
        const start = r.find((x) => x.kind === 'volume')?.path || r[0]?.path || '';
        const initA = initialPaths?.a?.trim() || start;
        const initB = initialPaths?.b?.trim() || start;
        if (initA) navigate('A', initA);
        if (initB) navigate('B', initB);
      })
      .catch(() => {
        /* 根目录拿不到时保持空栏，用户可以手动输入路径 */
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- 栏间搬运 ---------------- */

  const sameVolume = (paths: string[], destDir: string) =>
    paths.length > 0 && paths.every((p) => volumeRootOf(p) === volumeRootOf(destDir));

  const performTransfer = async (paths: string[], destDir: string, forceCopy: boolean) => {
    if (!paths.length || !destDir) return;
    const mode: 'copy' | 'move' = forceCopy || !sameVolume(paths, destDir) ? 'copy' : 'move';
    if (mode === 'move' && paths.every((p) => dirNameOf(p) === destDir)) {
      onNotify('所选项目已经在目标目录里，无需移动');
      return;
    }
    try {
      const verb = mode === 'copy' ? '复制' : '移动';
      let count = 0;
      let errs: string[] = [];
      if (mode === 'copy') {
        const res = await api.copyFs(paths, destDir);
        count = res.copied_count;
        errs = res.errors || [];
      } else {
        const res = await api.moveFs(paths, destDir);
        count = res.moved_count;
        errs = res.errors || [];
      }
      onNotify(
        errs.length
          ? `${verb}完成 ${count} 项，${errs.length} 项失败：${errs[0]}`
          : `${verb}完成 ${count} 项 → ${destDir}`
      );
      await refreshAll();
      notifyAssetsChanged();
      onRefreshLibrary();
    } catch (e: any) {
      onNotify(`${mode === 'copy' ? '复制' : '移动'}失败: ${e?.message || e}`);
    }
  };

  /* 拖拽：mousedown 记起点，移动超过阈值才真正进入拖拽状态 */
  const startRowDrag = (id: PaneId, entry: FsEntry, e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement)?.closest?.('.studio-export-handle')) return;
    const sel = panesRef.current[id].selected;
    const paths = sel.includes(entry.path) ? [...sel] : [entry.path];
    setDragState({
      paths,
      from: id,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      armed: false,
      overPane: null,
      overFolder: null,
      copyMode: e.metaKey || e.ctrlKey,
    });
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dist = Math.hypot(e.clientX - d.startX, e.clientY - d.startY);
      const armed = d.armed || dist > 5;
      let overPane: PaneId | null = null;
      let overFolder: string | null = null;
      if (armed) {
        const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
        const paneEl = el?.closest?.('[data-dpane]') as HTMLElement | null;
        if (paneEl) {
          overPane = (paneEl.getAttribute('data-dpane') as PaneId) || null;
          const rowEl = el?.closest?.('[data-drow]') as HTMLElement | null;
          if (rowEl && rowEl.getAttribute('data-dkind') === 'dir') {
            overFolder = rowEl.getAttribute('data-dpath') || null;
          }
        }
      }
      setDragState({ ...d, x: e.clientX, y: e.clientY, armed, overPane, overFolder, copyMode: e.metaKey || e.ctrlKey });
    };

    const onUp = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const targetPane = d.overPane ? panesRef.current[d.overPane] : null;
      const dest = d.overFolder || (targetPane && targetPane.currentPath) || '';
      const forceCopy = e.metaKey || e.ctrlKey || d.copyMode;
      setDragState(null);
      if (!d.armed || !dest) return;
      if (!d.overFolder && d.overPane === d.from) return;
      void performTransfer(d.paths, dest, forceCopy);
    };

    const onKey = (e: KeyboardEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (e.key === 'Meta' || e.key === 'Control') setDragState({ ...d, copyMode: e.metaKey || e.ctrlKey });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, []);

  /* ---------------- 选中行为 ---------------- */

  const handleRowClick = (id: PaneId, entry: FsEntry, e: React.MouseEvent) => {
    const pane = panesRef.current[id];
    const rows = [...pane.folders, ...pane.files];
    if (e.metaKey || e.ctrlKey) {
      const next = pane.selected.includes(entry.path)
        ? pane.selected.filter((p) => p !== entry.path)
        : [...pane.selected, entry.path];
      updatePane(id, { selected: next });
      return;
    }
    if (e.shiftKey && pane.selected.length) {
      const idx = rows.findIndex((r) => r.path === entry.path);
      const last = rows.findIndex((r) => r.path === pane.selected[pane.selected.length - 1]);
      if (idx >= 0 && last >= 0) {
        const [s, en] = idx < last ? [idx, last] : [last, idx];
        updatePane(id, { selected: rows.slice(s, en + 1).map((r) => r.path) });
        return;
      }
    }
    updatePane(id, { selected: [entry.path] });
  };

  /* ---------------- 渲染 ---------------- */

  const renderPane = (id: PaneId) => {
    const pane = panes[id];
    const rows: FsEntry[] = [...pane.folders, ...pane.files];
    const dragOverThis = !!drag && drag.armed && drag.overPane === id;
    return (
      <div
        className={`dam-pane${dragOverThis ? ' drop-target' : ''}`}
        data-dpane={id}
        style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <div className="dam-pane-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            <span className="dam-pane-tag">{id === 'A' ? '左栏' : '右栏'}</span>
            <input
              className="input"
              style={{ flex: 1, minWidth: 0, padding: '3px 8px', fontSize: 11.5 }}
              value={pane.pathInput}
              spellCheck={false}
              placeholder="输入目录绝对路径后回车"
              onChange={(e) => updatePane(id, { pathInput: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') navigate(id, pane.pathInput);
                e.stopPropagation();
              }}
            />
            <button
              className="icon-btn"
              title="上一级"
              disabled={!pane.parentPath}
              onClick={() => pane.parentPath && navigate(id, pane.parentPath)}
            >
              <ChevronRight size={13} style={{ transform: 'rotate(180deg)' }} />
            </button>
            <button className="icon-btn" title="刷新本栏" onClick={() => pane.currentPath && navigate(id, pane.currentPath)}>
              <RefreshCw size={13} />
            </button>
          </div>
          <select
            className="select"
            style={{ padding: '3px 6px', fontSize: 11, maxWidth: 170, flexShrink: 0 }}
            value=""
            title="跳转到常用位置"
            onChange={(e) => {
              if (e.target.value) navigate(id, e.target.value);
            }}
          >
            <option value="">跳转…</option>
            {roots.map((r) => (
              <option key={r.path} value={r.path}>
                {r.name}
              </option>
            ))}
          </select>
        </div>

        <div className="dam-pane-crumbs">
          {pane.breadcrumbs.map(([label, full], i) => (
            <React.Fragment key={full}>
              {i > 0 && <span style={{ color: 'var(--text-dim)', fontSize: 10.5 }}>/</span>}
              <button
                style={{
                  background: 'none',
                  border: 'none',
                  color: i === pane.breadcrumbs.length - 1 ? 'var(--text)' : 'var(--text-muted)',
                  fontSize: 11,
                  padding: '1px 3px',
                  borderRadius: 4,
                  whiteSpace: 'nowrap',
                }}
                onClick={() => navigate(id, full)}
              >
                {label === '/' ? 'Root' : label}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div className="dam-pane-list">
          {pane.error && <div className="dam-pane-empty">打开失败：{pane.error}</div>}
          {!pane.error && pane.loading && <div className="dam-pane-empty">读取中…</div>}
          {!pane.error && !pane.loading && !rows.length && (
            <div className="dam-pane-empty">{pane.currentPath ? '（空目录）' : '请在左侧输入目录路径'}</div>
          )}
          {rows.map((f) => {
            const isFolder = f.is_dir;
            const selected = pane.selected.includes(f.path);
            const isDropFolder =
              !!drag && drag.armed && drag.overFolder === f.path && !!isFolder;
            return (
              <div
                key={f.path}
                className={`dam-pane-row${selected ? ' selected' : ''}${isDropFolder ? ' drop-folder' : ''}`}
                data-drow="1"
                data-dkind={isFolder ? 'dir' : 'file'}
                data-dpath={f.path}
                draggable={false}
                style={{ WebkitUserDrag: 'none' } as React.CSSProperties}
                onMouseDown={(e) => startRowDrag(id, f, e)}
                onClick={(e) => handleRowClick(id, f, e)}
                onDoubleClick={() => (isFolder ? navigate(id, f.path) : api.openFsFile(f.path))}
                onDragStart={(e) => e.preventDefault()}
              >
                <span className="dam-pane-icon">
                  {isFolder ? <Folder size={13} color="var(--accent)" /> : <span className="dam-pane-fileicon" />}
                </span>
                <span className="dam-pane-name" title={f.path}>
                  {f.name}
                </span>
                <span className="dam-pane-size">{isFolder ? '—' : fmtSize(f.size)}</span>
                <span className="dam-pane-time">{f.modified_at}</span>
                {/* 把手必须用 inline 形态：绝对定位的把手会全部叠到栏的右下角，
                    拿到的还是同一个坐标，拖出就会拖错文件 */}
                <ExportHandle
                  paths={[f.path]}
                  className="studio-export-handle-inline"
                  title="按住拖到访达，即可把这个文件导出到访达"
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const dragDest = drag
    ? drag.overFolder ||
      (drag.overPane && drag.overPane !== drag.from ? panes[drag.overPane].currentPath : '')
    : '';
  const dragIsCopy = !!drag && !!dragDest && (drag.copyMode || !sameVolume(drag.paths, dragDest));

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 }}>
      <div className="dam-dual-toolbar">
        <span className="dam-dual-title">
          <Columns2 size={13} /> 双栏文件管理
        </span>
        <span className="dam-dual-hint">
          {`按住文件拖到另一栏＝同一磁盘移动 / 跨磁盘复制；按住 ${IS_MAC_PLATFORM ? '⌘' : 'Ctrl'} 一律复制；也可拖到另一栏里的某个文件夹上`}
        </span>
        <span style={{ flex: 1 }} />
        <button
          className="icon-btn"
          title="左右两栏互换"
          onClick={() => setPanes((prev) => ({ A: prev.B, B: prev.A }))}
        >
          <ArrowLeftRight size={14} />
        </button>
        <button
          className="icon-btn"
          title="两栏都跳到左栏当前目录"
          onClick={() => {
            const p = panesRef.current.A.currentPath;
            if (p) navigate('B', p);
          }}
        >
          <FolderOpen size={14} />
        </button>
        {onExit && (
          <button className="dam-dual-exit" title="退出双栏，回到单栏浏览" onClick={onExit}>
            退出双栏
          </button>
        )}
      </div>

      <div className="dam-dual-body">
        {renderPane('A')}
        <div className="dam-dual-split" />
        {renderPane('B')}
      </div>

      {drag && drag.armed && (
        <div
          className="dam-drag-ghost"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
        >
          {dragIsCopy ? '复制' : '移动'} {drag.paths.length} 项
        </div>
      )}
    </div>
  );
}
