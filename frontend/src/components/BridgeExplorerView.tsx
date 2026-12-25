import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  Columns2,
  Copy,
  Database,
  ExternalLink,
  FileAudio,
  FileCheck,
  FileCode,
  FileText,
  FileVideo,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  Grid,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api, type FsEntry } from '../api';
import { t, type Lang } from '../i18n';
import { ExportHandle } from '../dragdrop';
import { BatchRenameModal, ContextMenu, ContextMenuItem, FolderTransferModal, RenameModal } from './ContextMenu';
import { DocumentPreview, isDocumentTextExt } from './DocumentPreview';
import { DualPaneView } from './DualPaneView';
import { ASSET_STATUS_ORDER, statusColor, statusLabel } from '../statusMeta';

interface Props {
  lang: Lang;
  isActive?: boolean;
  onRefreshLibrary: () => void;
  onNotify: (msg: string) => void;
  /** 首次挂载时打开的目录路径；为空时沿用默认起始目录。 */
  initialPath?: string;
  /** 每次目录导航成功后回调当前目录（用于多标签页标题显示）。 */
  onPathChange?: (path: string) => void;
  /** 是否读取 URL 的 ?dualpane= 参数来进入双栏模式（仅首个标签页使用）。 */
  useUrlDualPane?: boolean;
}

const IS_WINDOWS = /Windows/i.test(navigator.platform || navigator.userAgent || '');
const PINNED_DEFAULTS = IS_WINDOWS
  ? []
  : [
      { name: '壁纸归集总库', path: '/Volumes/JD_SSD/00_Agents/Antigravity/输出/2026-12-03-codex-wallpaper-session-archive' },
      { name: 'Antigravity 输出', path: '/Volumes/JD_SSD/00_Agents/Antigravity/输出' },
      { name: 'x-wallpaper-studio', path: '/Volumes/JD_SSD/00_Agents/Antigravity/工作区/x-wallpaper-studio' },
    ];

/** 兜底清理旧后端或外部来源可能带来的 Windows 扩展前缀（\\?\C: / \\?\UNC\...）。 */
function cleanCrumbLabel(label: string): string {
  const s = label.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
  if (s === '/' || s === '\\') return s;
  return s.replace(/[\\/]+$/, '') || s;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const BridgeExplorerView: React.FC<Props> = ({
  lang,
  isActive = true,
  onRefreshLibrary,
  onNotify,
  initialPath,
  onPathChange,
  useUrlDualPane = true,
}) => {
  const onPathChangeRef = useRef(onPathChange);
  onPathChangeRef.current = onPathChange;
  const initialPathRef = useRef(initialPath);
  const [roots, setRoots] = useState<{ name: string; path: string; kind: string }[]>([]);
  const [currentPath, setCurrentPath] = useState<string>('');
  const [pathInput, setPathInput] = useState<string>('');
  const [editingPath, setEditingPath] = useState(false);

  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number>(-1);
  const historyRef = useRef<string[]>([]);
  const histIdxRef = useRef<number>(-1);
  const applyHistory = (list: string[], idx: number) => {
    historyRef.current = list;
    histIdxRef.current = idx;
    setHistory(list);
    setHistIdx(idx);
  };
  const dirtyRef = useRef(false);

  const [breadcrumbs, setBreadcrumbs] = useState<[string, string][]>([]);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [hasManifest, setHasManifest] = useState(false);
  const [folders, setFolders] = useState<FsEntry[]>([]);
  const [files, setFiles] = useState<FsEntry[]>([]);
  const [loading, setLoading] = useState(false);

  const [viewMode, setViewMode] = useState<'grid' | 'masonry' | 'filmstrip' | 'list'>('grid');
  const [tileSize, setTileSize] = useState(190);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  /** v1.7：并列双栏文件管理 */
  /** URL 参数 ?dualpane=/左栏目录|/右栏目录 可直接打开双栏并指定两栏的初始目录。 */
  const dualParam = (() => {
    if (!useUrlDualPane) return null;
    try {
      const sp = new URLSearchParams(window.location.search);
      if (!sp.has('dualpane')) return null;
      const raw = sp.get('dualpane') || '';
      // ?dualpane / ?dualpane=1 只作为开关；?dualpane=左目录|右目录 指定两栏初始目录
      if (raw === '' || raw === '1') return { a: '', b: '' };
      const [a, b] = raw.split('|');
      return { a: a || '', b: b || '' };
    } catch {
      return null;
    }
  })();
  const [dualPane, setDualPane] = useState(!!dualParam);

  const [selected, setSelected] = useState<FsEntry | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [filterText, setFilterText] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'mtime' | 'size' | 'ext' | 'rating'>('name');
  const [flattenSubfolders, setFlattenSubfolders] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studio.bridge.flattenSubfolders') === '1';
    } catch {
      return false;
    }
  });
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'document'>(() => {
    try {
      const v = localStorage.getItem('studio.bridge.kindFilter');
      if (v === 'image' || v === 'video' || v === 'document') return v;
      return 'all';
    } catch {
      return 'all';
    }
  });
  const [flattenTruncated, setFlattenTruncated] = useState(false);
  const [tagDraft, setTagDraft] = useState<string>('');
  const flattenSubfoldersRef = useRef(flattenSubfolders);
  flattenSubfoldersRef.current = flattenSubfolders;
  const kindFilterRef = useRef(kindFilter);
  kindFilterRef.current = kindFilter;
  const hasManifestRef = useRef(hasManifest);
  hasManifestRef.current = hasManifest;

  // Adobe Bridge-style Context Menu & Modals
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: 'file'; x: number; y: number; entry: FsEntry }
    | { kind: 'folder'; x: number; y: number; entry: FsEntry }
    | { kind: 'bg'; x: number; y: number }
    | null
  >(null);
  const [renameTarget, setRenameTarget] = useState<FsEntry | null>(null);
  const [batchRenameEntries, setBatchRenameEntries] = useState<FsEntry[] | null>(null);
  const [transferModal, setTransferModal] = useState<{ mode: 'move' | 'copy'; entries: FsEntry[] } | null>(null);

  const visibleFolders = React.useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = q ? folders.filter((f) => f.name.toLowerCase().includes(q)) : [...folders];
    return list.sort((a, b) =>
      sortBy === 'mtime' ? b.modified_at.localeCompare(a.modified_at) : a.name.localeCompare(b.name, undefined, { numeric: true })
    );
  }, [folders, filterText, sortBy]);

  const visibleFiles = React.useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = q
      ? files.filter(
          (f) =>
            f.name.toLowerCase().includes(q) ||
            f.ext.toLowerCase().includes(q) ||
            (f.rel_dir && f.rel_dir.toLowerCase().includes(q)) ||
            f.tags.some((tg) => tg.toLowerCase().includes(q))
        )
      : [...files];
    return list.sort((a, b) => {
      if (sortBy === 'mtime') return b.modified_at.localeCompare(a.modified_at);
      if (sortBy === 'size') return b.size - a.size;
      if (sortBy === 'ext') return a.ext.localeCompare(b.ext) || a.name.localeCompare(b.name);
      if (sortBy === 'rating') return b.rating - a.rating || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }, [files, filterText, sortBy]);

  const shiftAnchorRef = useRef<string | null>(null);
  const navSeqRef = useRef(0);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const crumbsBarRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef(0);

  // 面包屑过长时自动滚到最右端，保证当前目录始终可见
  useEffect(() => {
    const el = crumbsBarRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [breadcrumbs]);

  useEffect(() => {
    if (!isActive) return;
    const saved = savedScrollTopRef.current;
    if (saved <= 0) return;
    const raf = requestAnimationFrame(() => {
      if (canvasRef.current) canvasRef.current.scrollTop = saved;
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive]);

  const handleFileClick = (f: FsEntry, e: React.MouseEvent) => {
    setSelected(f);
    if (e.metaKey || e.ctrlKey) {
      shiftAnchorRef.current = f.path;
      setSelectedPaths((prev) => (prev.includes(f.path) ? prev.filter((p) => p !== f.path) : [...prev, f.path]));
    } else if (e.shiftKey && (shiftAnchorRef.current || selected)) {
      const anchorPath = shiftAnchorRef.current || selected?.path;
      const i1 = visibleFiles.findIndex((x) => x.path === anchorPath);
      const i2 = visibleFiles.findIndex((x) => x.path === f.path);
      if (i1 >= 0 && i2 >= 0) {
        const [s, en] = i1 < i2 ? [i1, i2] : [i2, i1];
        setSelectedPaths(visibleFiles.slice(s, en + 1).map((x) => x.path));
      }
    } else {
      shiftAnchorRef.current = f.path;
      setSelectedPaths([f.path]);
    }
  };

  useEffect(() => {
    setSelectedPaths([]);
    shiftAnchorRef.current = null;
  }, [currentPath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 非当前活跃页签、双栏模式或弹窗/右键菜单打开时，单栏全局快捷键整体让位
      if (!isActive || dualPane || renameTarget || batchRenameEntries || transferModal || ctxMenu) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedPaths(visibleFiles.map((f) => f.path));
        return;
      }
      if (!selected && selectedPaths.length === 0) return;
      if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        const targets = selectedPaths.length > 0 ? selectedPaths : selected ? [selected.path] : [];
        if (targets.length === 0) return;
        if (window.confirm(`确认将选中的 ${targets.length} 项安全移入回收站（待删除区）？\n（不会直接真删除，随时可还原）`)) {
          Promise.all(targets.map((p) => api.stageDeleteFs(p, 'Bridge 快捷键移入待删')))
            .then(() => {
              removeDeletedPathsLocally(targets);
              onRefreshLibrary();
              onNotify(`已将 ${targets.length} 项安全移入待删除区`);
            })
            .catch((err) => onNotify(`移入待删除区失败: ${err}`));
        }
        return;
      }

      // 无修饰键快捷键（与素材库对齐：←/→ 切图、Space 打开、1-5 打星、F 定稿、F2 重命名）
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'F2' && selected) {
        e.preventDefault();
        if (selectedPaths.length > 1) {
          setBatchRenameEntries(visibleFiles.filter((f) => selectedPaths.includes(f.path)));
        } else {
          setRenameTarget(selected);
        }
        return;
      }

      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && visibleFiles.length > 0) {
        const idx = selected ? visibleFiles.findIndex((x) => x.path === selected.path) : -1;
        e.preventDefault();
        const nextIdx =
          idx < 0
            ? 0
            : e.key === 'ArrowRight'
              ? Math.min(visibleFiles.length - 1, idx + 1)
              : Math.max(0, idx - 1);
        const next = visibleFiles[nextIdx];
        if (next) {
          setSelected(next);
          setSelectedPaths([next.path]);
          shiftAnchorRef.current = next.path;
        }
        return;
      }

      if (e.code === 'Space' && selected) {
        e.preventDefault();
        api.openFsFile(selected.path).catch((err) => onNotify(`打开预览失败: ${err}`));
        return;
      }

      if (selected && ['1', '2', '3', '4', '5'].includes(e.key)) {
        e.preventDefault();
        void handleAnnotate({ rating: Number(e.key) });
        return;
      }

      if (selected && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const nextStatus = selected.status === 'final' ? 'draft' : 'final';
        void handleAnnotate({ status: nextStatus });
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, selected, selectedPaths, visibleFiles, currentPath, dualPane, renameTarget, batchRenameEntries, transferModal, ctxMenu]);

  const openFileCtx = (f: FsEntry, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setSelected(f);
    if (!selectedPaths.includes(f.path)) {
      setSelectedPaths([f.path]);
    }
    setCtxMenu({ kind: 'file', x: e.clientX, y: e.clientY, entry: f });
  };

  const openFolderCtx = (f: FsEntry, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ kind: 'folder', x: e.clientX, y: e.clientY, entry: f });
  };

  const openBgCtx = (e: React.MouseEvent) => {
    e.preventDefault();
    setCtxMenu({ kind: 'bg', x: e.clientX, y: e.clientY });
  };

  const handleAnnotate = async (patch: {
    rating?: number;
    status?: string;
    reviewed?: number;
    add_tag?: string;
    remove_tag?: string;
  }) => {
    if (!selected) return;
    try {
      const manifestFlag = hasManifestRef.current;
      await api.annotateFs({ path: selected.path, ...patch, sync_manifest: manifestFlag });
      const res = await api.browseFs(currentPath, false, false, {
        flatten: flattenSubfoldersRef.current,
        mediaKind: kindFilterRef.current === 'all' ? undefined : kindFilterRef.current,
      });
      setFiles(res.files);
      const updated = res.files.find((f) => f.path === selected.path) || selected;
      setSelected(updated);
      onRefreshLibrary();
      onNotify(manifestFlag ? '已保存并同步 .studio-index.md' : '已保存标记（原文件名未改动）');
    } catch (e: any) {
      onNotify(`保存失败: ${e.message}`);
    }
  };

  const removeDeletedPathsLocally = (removedPaths: string[]) => {
    const removedSet = new Set(removedPaths);
    setFolders((prev) => prev.filter((f) => !removedSet.has(f.path)));
    setFiles((prev) => {
      const idx = selected ? prev.findIndex((f) => f.path === selected.path) : -1;
      const next = prev.filter((f) => !removedSet.has(f.path));
      if (selected && removedSet.has(selected.path)) {
        const nextSelected = idx >= 0 ? next[Math.min(idx, next.length - 1)] ?? null : null;
        setSelected(nextSelected);
      }
      return next;
    });
    setSelectedPaths((prev) => prev.filter((p) => !removedSet.has(p)));
  };

  const handleStageDeleteSelected = async () => {
    if (!selected) return;
    const reason = window.prompt(
      `将「${selected.name}」安全移入回收站（待删除区，绝不真删，随时可一键还原）。请输入原因：`,
      'Bridge 浏览筛选移入待删'
    );
    if (!reason) return;
    try {
      const targetPath = selected.path;
      const targetName = selected.name;
      await api.stageDeleteFs(targetPath, reason);
      removeDeletedPathsLocally([targetPath]);
      onNotify(`已安全移入待删除区：${targetName}`);
      onRefreshLibrary();
    } catch (e: any) {
      onNotify(`移入待删失败: ${e.message}`);
    }
  };

  const navigateTo = async (
    targetPath: string,
    pushHistory = true,
    overrideOpts?: { flatten?: boolean; kind?: 'all' | 'image' | 'video' | 'document' },
  ): Promise<boolean> => {
    const seq = ++navSeqRef.current;
    const useFlatten = overrideOpts?.flatten ?? flattenSubfoldersRef.current;
    const useKind = overrideOpts?.kind ?? kindFilterRef.current;
    const isSameDir = targetPath === currentPath;
    if (!isSameDir || overrideOpts) setLoading(true);
    try {
      const res = await api.browseFs(targetPath, false, false, {
        flatten: useFlatten,
        mediaKind: useKind === 'all' ? undefined : useKind,
      });
      if (seq !== navSeqRef.current) return false;
      setCurrentPath(res.current_path);
      setPathInput(res.current_path);
      setBreadcrumbs(res.breadcrumbs);
      setParentPath(res.parent_path);
      setHasManifest(res.has_manifest);
      setFolders(res.folders);
      setFiles(res.files);
      setFlattenTruncated(Boolean(res.truncated));
      const validPaths = new Set(res.files.map((f) => f.path));
      setSelectedPaths((prev) => prev.filter((p) => validPaths.has(p)));
      onPathChangeRef.current?.(res.current_path);
      setSelected((prev) => {
        if (isSameDir && prev) {
          return res.files.find((f) => f.path === prev.path) ?? null;
        }
        return res.files[0] ?? null;
      });
      if (pushHistory) {
        const prevHist = historyRef.current;
        const nextHist = prevHist.slice(0, histIdxRef.current + 1);
        if (nextHist[nextHist.length - 1] !== res.current_path) {
          nextHist.push(res.current_path);
          applyHistory(nextHist, nextHist.length - 1);
        }
      }
      return true;
    } catch (e: any) {
      if (seq === navSeqRef.current) onNotify(`无法打开目录: ${e.message}`);
      return false;
    } finally {
      if (seq === navSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    api
      .getFsRoots()
      .then(async (r) => {
        setRoots(r);
        const start =
          initialPathRef.current?.trim() ||
          PINNED_DEFAULTS[0]?.path ||
          r.find((x) => x.kind === 'volume')?.path ||
          r[0]?.path;
        if (start) {
          const ok = await navigateTo(start);
          if (!ok && r[0]?.path && r[0].path !== start) {
            await navigateTo(r[0].path);
          }
        }
      })
      .catch((e: any) => onNotify(`读取磁盘列表失败: ${e?.message || e}`));
  }, []);

  useEffect(() => {
    const onAssetsChanged = () => {
      if (!isActive) {
        dirtyRef.current = true;
        return;
      }
      if (currentPath) void navigateTo(currentPath, false);
    };
    window.addEventListener('studio:assets-changed', onAssetsChanged);
    return () => window.removeEventListener('studio:assets-changed', onAssetsChanged);
  }, [currentPath, isActive]);

  useEffect(() => {
    if (isActive && dirtyRef.current && currentPath) {
      dirtyRef.current = false;
      void navigateTo(currentPath, false);
    }
  }, [isActive]);

  const handleBack = () => {
    if (histIdxRef.current > 0) {
      const ni = histIdxRef.current - 1;
      const target = historyRef.current[ni];
      applyHistory(historyRef.current, ni);
      if (target) void navigateTo(target, false);
    }
  };

  const handleForward = () => {
    if (histIdxRef.current < historyRef.current.length - 1) {
      const ni = histIdxRef.current + 1;
      const target = historyRef.current[ni];
      applyHistory(historyRef.current, ni);
      if (target) void navigateTo(target, false);
    }
  };

  useEffect(() => {
    if (!isActive || dualPane) return;

    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        e.stopPropagation();
        handleBack();
      } else if (e.button === 4) {
        e.preventDefault();
        e.stopPropagation();
        handleForward();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleBack();
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleForward();
      }
    };

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isActive, dualPane]);

  const handleMkdir = async () => {
    const name = window.prompt(t(lang, 'new_folder'));
    if (!name?.trim()) return;
    try {
      await api.mkdirFs(currentPath, name.trim());
      onNotify(`已创建文件夹: ${name.trim()}`);
      navigateTo(currentPath, false);
    } catch (e: any) {
      onNotify(`创建失败: ${e.message}`);
    }
  };

  const handleSyncManifest = async () => {
    try {
      const res = await api.syncFsManifest(currentPath);
      setHasManifest(true);
      onNotify(`已写入目录清单 .studio-index.md（记录 ${res.count} 个文件，原文件名未改动）`);
      navigateTo(currentPath, false);
    } catch (e: any) {
      onNotify(`同步清单失败: ${e.message}`);
    }
  };

  const handleQuickIndex = async () => {
    try {
      const res = await api.quickIndexFs(currentPath);
      onNotify(`已加入素材库并扫描 ${res.stats.scanned_files} 项（${res.stats.elapsed_ms}ms）`);
      onRefreshLibrary();
      navigateTo(currentPath, false);
    } catch (e: any) {
      onNotify(`加入素材库失败: ${e.message}`);
    }
  };

  const renderMediaIcon = (entry: FsEntry, size = 32) => {
    switch (entry.media_kind) {
      case 'video':
        return <FileVideo size={size} color="#a78bfa" />;
      case 'audio':
        return <FileAudio size={size} color="#34d399" />;
      case 'document':
        return <FileText size={size} color="#fbbf24" />;
      case 'model3d':
        return <Box size={size} color="#f472b6" />;
      case 'vector':
        return <FileCode size={size} color="#38bdf8" />;
      default:
        return <FileText size={size} color="var(--text-dim)" />;
    }
  };

  const renderLargePreview = (entry: FsEntry) => {
    if (entry.media_kind === 'image' || entry.ext === 'svg') {
      return (
        <img
          src={entry.raw_url}
          alt={entry.name}
          style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }}
        />
      );
    }
    if (entry.media_kind === 'video') {
      return (
        <video
          key={entry.path}
          src={entry.raw_url}
          controls
          style={{ maxWidth: '100%', maxHeight: '100%', borderRadius: 6 }}
        />
      );
    }
    if (entry.media_kind === 'audio') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <FileAudio size={56} color="#34d399" />
          <div style={{ fontWeight: 600 }}>{entry.name}</div>
          <audio key={entry.path} src={entry.raw_url} controls style={{ width: 320 }} />
        </div>
      );
    }
    if (entry.ext === 'pdf') {
      return (
        <iframe
          key={entry.path}
          src={entry.raw_url}
          title={entry.name}
          style={{ width: '100%', height: '100%', border: 'none', borderRadius: 6, background: '#fff' }}
        />
      );
    }
    if (entry.media_kind === 'document' && isDocumentTextExt(entry.ext)) {
      return (
        <div style={{ width: '100%', height: '100%', display: 'flex' }}>
          <DocumentPreview
            key={entry.path}
            path={entry.path}
            filename={entry.name}
            onOpenWithSystem={() => api.openFsFile(entry.path)}
          />
        </div>
      );
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, color: 'var(--text-muted)' }}>
        {renderMediaIcon(entry, 52)}
        <div>{entry.name}</div>
        <button className="btn btn-sm" onClick={() => api.openFsFile(entry.path)}>
          <ExternalLink size={13} /> {t(lang, 'open_os')}
        </button>
      </div>
    );
  };

  const quickRoots = roots.filter((r) => r.kind === 'quick');
  const volRoots = roots.filter((r) => r.kind === 'volume');

  // v1.7：双栏模式单独占满主区，单栏的全部交互保持原样
  if (dualPane) {
    return (
      <div className="dam-layout">
        <DualPaneView
          onNotify={onNotify}
          onRefreshLibrary={onRefreshLibrary}
          initialPaths={dualParam || (currentPath ? { a: currentPath, b: currentPath } : undefined)}
          onExit={() => {
            setDualPane(false);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete('dualpane');
              window.history.replaceState({}, '', url.toString());
            } catch {
              /* 忽略 URL 清理失败 */
            }
            if (currentPath) void navigateTo(currentPath, false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="dam-layout">
      {showLeft && (
        <aside className="dam-sidebar">
          <div className="sidebar-section">
            <div className="sidebar-heading">当前目录子文件夹 ({folders.length})</div>
            {folders.length === 0 ? (
              <div style={{ padding: '4px 10px', fontSize: 11, color: 'var(--text-dim)' }}>无子目录</div>
            ) : (
              <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                {folders.map((f) => (
                  <button
                    key={f.path}
                    className="sidebar-item"
                    onClick={() => navigateTo(f.path)}
                    onContextMenu={(e) => openFolderCtx(f, e)}
                    title={f.path}
                  >
                    <span className="sidebar-item-left">
                      <Folder size={13} color="var(--accent-2)" />
                      <span className="sidebar-item-label">{f.name}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {PINNED_DEFAULTS.length > 0 && (
            <div className="sidebar-section">
              <div className="sidebar-heading">{t(lang, 'pinned')}</div>
              {PINNED_DEFAULTS.map((p) => (
                <button
                  key={p.path}
                  className={`sidebar-item ${currentPath === p.path ? 'active' : ''}`}
                  onClick={() => navigateTo(p.path)}
                >
                  <span className="sidebar-item-left">
                    <Folder size={13} color="var(--accent)" />
                    <span className="sidebar-item-label">{p.name}</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="sidebar-section">
            <div className="sidebar-heading">{t(lang, 'volumes')}</div>
            {volRoots.map((r) => (
              <button
                key={r.path}
                className={`sidebar-item ${currentPath === r.path ? 'active' : ''}`}
                onClick={() => navigateTo(r.path)}
              >
                <span className="sidebar-item-left">
                  <HardDrive size={13} color="#38bdf8" />
                  <span className="sidebar-item-label">{r.name}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="sidebar-section">
            <div className="sidebar-heading">{t(lang, 'quick_access')}</div>
            {quickRoots.map((r) => (
              <button
                key={r.path}
                className={`sidebar-item ${currentPath === r.path ? 'active' : ''}`}
                onClick={() => navigateTo(r.path)}
              >
                <span className="sidebar-item-left">
                  <Home size={13} color="var(--text-muted)" />
                  <span className="sidebar-item-label">{r.name}</span>
                </span>
              </button>
            ))}
          </div>
        </aside>
      )}

      <section className="dam-center">
        <div
          className="dam-toolbar"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6, padding: '7px 12px', height: 'auto' }}
        >
          {/* Row 1: Navigation & Breadcrumbs */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0 }}>
            <button className="icon-btn" onClick={() => setShowLeft((v) => !v)} style={{ flexShrink: 0 }}>
              {showLeft ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
            </button>
            <button className="icon-btn" onClick={handleBack} disabled={histIdx <= 0} style={{ flexShrink: 0 }}>
              <ArrowLeft size={14} />
            </button>
            <button className="icon-btn" onClick={handleForward} disabled={histIdx >= history.length - 1} style={{ flexShrink: 0 }}>
              <ArrowRight size={14} />
            </button>
            <button className="icon-btn" onClick={() => parentPath && navigateTo(parentPath)} disabled={!parentPath} style={{ flexShrink: 0 }}>
              <ArrowUp size={14} />
            </button>

            {editingPath ? (
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 0, padding: '4px 8px', fontSize: 12 }}
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setEditingPath(false);
                    navigateTo(pathInput);
                  }
                  if (e.key === 'Escape') setEditingPath(false);
                }}
                onBlur={() => setEditingPath(false)}
                autoFocus
              />
            ) : (
              <div
                ref={crumbsBarRef}
                className="crumbs-bar"
                onClick={() => setEditingPath(true)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  overflowX: 'auto',
                  padding: '4px 8px',
                  borderRadius: 7,
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  cursor: 'text',
                }}
                title="点击可直接输入任意路径"
              >
                {breadcrumbs.map(([rawLabel, full], i) => {
                  const label = cleanCrumbLabel(rawLabel);
                  return (
                    <React.Fragment key={full}>
                      {i > 0 && (
                        <span style={{ color: 'var(--text-dim)', fontSize: 11, flexShrink: 0, userSelect: 'none' }}>›</span>
                      )}
                      <button
                        style={{
                          background: 'none',
                          border: 'none',
                          color: i === breadcrumbs.length - 1 ? 'var(--text)' : 'var(--text-muted)',
                          fontSize: 12,
                          padding: '1px 5px',
                          borderRadius: 4,
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          navigateTo(full);
                        }}
                      >
                        {label === '/' ? 'Root' : label}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            )}

            <button
              className="icon-btn"
              onClick={() => setShowRight((v) => !v)}
              style={{ flexShrink: 0 }}
              title={showRight ? '收起右侧栏' : '展开右侧栏'}
              aria-label={showRight ? '收起右侧栏' : '展开右侧栏'}
            >
              {showRight ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
            </button>
          </div>

          {/* Row 2: Filter, Sort, Actions & View Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ width: 150, padding: '4px 8px', fontSize: 11.5 }}
                placeholder={flattenSubfolders ? '过滤文件名或子目录…' : '过滤当前目录…'}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
              <button
                type="button"
                className={`btn btn-sm ${flattenSubfolders ? 'btn-primary' : ''}`}
                style={{ padding: '4px 9px', fontSize: 11.5, whiteSpace: 'nowrap', flexShrink: 0 }}
                onClick={() => {
                  const next = !flattenSubfolders;
                  setFlattenSubfolders(next);
                  try {
                    localStorage.setItem('studio.bridge.flattenSubfolders', next ? '1' : '0');
                  } catch {}
                  if (currentPath) void navigateTo(currentPath, false, { flatten: next, kind: kindFilter });
                }}
                title="穿透子文件夹：递归平铺显示当前路径下所有子文件夹内的文件（类似 Adobe Bridge「显示子文件夹中的项目」）"
              >
                <FolderTree size={13} /> 穿透子文件夹
              </button>
              <select
                className="select"
                style={{ padding: '4px 8px', fontSize: 11.5, minWidth: 82, whiteSpace: 'nowrap', flexShrink: 0 }}
                value={kindFilter}
                onChange={(e) => {
                  const next = e.target.value as 'all' | 'image' | 'video' | 'document';
                  setKindFilter(next);
                  try {
                    localStorage.setItem('studio.bridge.kindFilter', next);
                  } catch {}
                  if (currentPath) void navigateTo(currentPath, false, { flatten: flattenSubfolders, kind: next });
                }}
                title="按文件类型筛选"
              >
                <option value="all">全部类型</option>
                <option value="image">仅图片</option>
                <option value="video">仅视频</option>
                <option value="document">仅文档</option>
              </select>
              <select
                className="select"
                style={{ padding: '4px 8px', fontSize: 11.5, minWidth: 82, whiteSpace: 'nowrap', flexShrink: 0 }}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                title="排序方式"
              >
                <option value="name">名称</option>
                <option value="mtime">修改时间</option>
                <option value="size">大小</option>
                <option value="ext">类型</option>
                <option value="rating">星级</option>
              </select>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button className="icon-btn" onClick={handleMkdir} title={t(lang, 'new_folder')}>
                <FolderPlus size={14} />
              </button>
              <button
                className={`icon-btn ${hasManifest ? 'active' : ''}`}
                onClick={handleSyncManifest}
                title={t(lang, 'sync_manifest')}
              >
                <FileCheck size={14} />
              </button>
              <button className="icon-btn" onClick={handleQuickIndex} title={t(lang, 'index_folder')}>
                <Database size={14} />
              </button>
              <button className="icon-btn" onClick={() => navigateTo(currentPath, false)} title="刷新">
                <RefreshCw size={13} />
              </button>
              <button
                className="icon-btn"
                onClick={() => setDualPane(true)}
                title="并列双栏：左右各开一个目录，从一栏拖到另一栏即可搬运文件"
              >
                <Columns2 size={14} />
              </button>

              <div className="segmented">
                <button className={viewMode === 'masonry' ? 'active' : ''} onClick={() => setViewMode('masonry')} title={t(lang, 'view_masonry')}>
                  <LayoutGrid size={13} />
                </button>
                <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')} title={t(lang, 'view_grid')}>
                  <Grid size={13} />
                </button>
                <button className={viewMode === 'filmstrip' ? 'active' : ''} onClick={() => setViewMode('filmstrip')} title={t(lang, 'view_filmstrip')}>
                  <Film size={13} />
                </button>
                <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} title={t(lang, 'view_list')}>
                  <List size={13} />
                </button>
              </div>

              <input
                type="range"
                min={140}
                max={320}
                value={tileSize}
                onChange={(e) => setTileSize(Number(e.target.value))}
                style={{
                  width: 68,
                  accentColor: 'var(--accent)',
                  ...(viewMode === 'grid' || viewMode === 'masonry' ? {} : { visibility: 'hidden', pointerEvents: 'none' }),
                }}
                title={viewMode === 'grid' || viewMode === 'masonry' ? '缩放缩略图' : '缩放在当前视图模式下不适用'}
                aria-hidden={viewMode === 'grid' || viewMode === 'masonry' ? undefined : 'true'}
                tabIndex={viewMode === 'grid' || viewMode === 'masonry' ? undefined : -1}
              />
            </div>
          </div>
        </div>

        {viewMode === 'filmstrip' ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, background: '#07080b', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, overflow: 'hidden' }}>
              {selected ? renderLargePreview(selected) : <div style={{ color: 'var(--text-dim)' }}>{t(lang, 'empty_dir')}</div>}
            </div>
            <div style={{ height: 140, borderTop: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, padding: 10, overflowX: 'auto', alignItems: 'center' }}>
              {visibleFolders.map((f) => (
                <div
                  key={f.path}
                  onDoubleClick={() => navigateTo(f.path)}
                  onContextMenu={(e) => openFolderCtx(f, e)}
                  style={{ width: 112, height: 112, flexShrink: 0, borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 6, cursor: 'pointer' }}
                >
                  <Folder size={30} color="var(--accent)" />
                  <div className="dam-tile-name" style={{ width: '100%', textAlign: 'center', fontSize: 11 }}>{f.name}</div>
                </div>
              ))}
              {visibleFiles.map((f) => (
                <div
                  key={f.path}
                  onClick={(e) => handleFileClick(f, e)}
                  onDoubleClick={() => api.openFsFile(f.path)}
                  onContextMenu={(e) => openFileCtx(f, e)}
                  style={{
                    width: 140,
                    height: 112,
                    flexShrink: 0,
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: '#08090d',
                    border: selectedPaths.includes(f.path) || selected?.path === f.path ? '2px solid var(--accent)' : '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' }}>
                    {f.thumb_url ? (
                      <img src={f.thumb_url} alt={f.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" draggable={false} />
                    ) : (
                      renderMediaIcon(f, 28)
                    )}
                    <ExportHandle paths={[f.path]} title="按住拖到访达，即可把这个文件导出到访达" />
                  </div>
                  <div className="dam-tile-name" style={{ padding: '3px 6px', fontSize: 10.5, background: 'var(--surface-2)' }}>{f.name}</div>
                </div>
              ))}
            </div>
          </div>
        ) : viewMode === 'list' ? (
          <div
            ref={canvasRef}
            className="dam-canvas"
            style={{ padding: 0 }}
            onContextMenu={openBgCtx}
            onScroll={(e) => {
              if (isActive) savedScrollTopRef.current = e.currentTarget.scrollTop;
            }}
          >
            {flattenSubfolders && (
              <div style={{ padding: '7px 14px', fontSize: 11.5, color: 'var(--text-dim)', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>
                  {loading
                    ? '读取中...'
                    : `穿透子文件夹模式 · ${visibleFiles.length} ${kindFilter === 'image' ? '张图片' : t(lang, 'files_count')}`}
                </span>
                {flattenTruncated && (
                  <span style={{ color: '#fbbf24' }}>（已达单次显示上限 5000 项，建议进入更具体的子目录）</span>
                )}
              </div>
            )}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                  <th style={{ padding: '8px 14px', whiteSpace: 'nowrap' }}>{t(lang, 'col_name')}</th>
                  <th style={{ padding: '8px 10px', width: 90, whiteSpace: 'nowrap' }}>{t(lang, 'col_type')}</th>
                  <th style={{ padding: '8px 10px', width: 90, whiteSpace: 'nowrap' }}>{t(lang, 'col_size')}</th>
                  <th style={{ padding: '8px 10px', width: 135, whiteSpace: 'nowrap' }}>{t(lang, 'col_modified')}</th>
                  <th style={{ padding: '8px 10px', width: 85, whiteSpace: 'nowrap' }}>{t(lang, 'col_rating')}</th>
                  <th style={{ padding: '8px 10px', minWidth: 96, whiteSpace: 'nowrap' }}>{t(lang, 'col_tags')}</th>
                </tr>
              </thead>
              <tbody>
                {visibleFolders.map((f) => (
                  <tr
                    key={f.path}
                    onDoubleClick={() => navigateTo(f.path)}
                    onContextMenu={(e) => openFolderCtx(f, e)}
                    style={{ borderBottom: '1px solid rgba(255,255,255,0.04)', cursor: 'pointer' }}
                  >
                    <td style={{ padding: '7px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Folder size={15} color="var(--accent)" /> <span>{f.name}</span>
                    </td>
                    <td style={{ padding: '7px 10px', color: 'var(--text-dim)' }}>Folder</td>
                    <td style={{ padding: '7px 10px', color: 'var(--text-dim)' }}>-</td>
                    <td className="mono" style={{ padding: '7px 10px', color: 'var(--text-dim)' }}>{f.modified_at}</td>
                    <td style={{ padding: '7px 10px' }}>-</td>
                    <td style={{ padding: '7px 10px' }}>-</td>
                  </tr>
                ))}
                {visibleFiles.map((f) => (
                  <tr
                    key={f.path}
                    onClick={(e) => handleFileClick(f, e)}
                    onDoubleClick={() => api.openFsFile(f.path)}
                    onContextMenu={(e) => openFileCtx(f, e)}
                    style={{
                      borderBottom: '1px solid rgba(255,255,255,0.04)',
                      background: selectedPaths.includes(f.path) || selected?.path === f.path ? 'rgba(103,232,249,0.09)' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <td style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
                      {f.thumb_url ? (
                        <img src={f.thumb_url} style={{ width: 28, height: 20, objectFit: 'cover', borderRadius: 3 }} loading="lazy" draggable={false} />
                      ) : (
                        renderMediaIcon(f, 15)
                      )}
                      <span>{f.name}</span>
                      {f.rel_dir && (
                        <span style={{ fontSize: 10.5, color: 'var(--accent)', opacity: 0.85 }} title={f.rel_dir}>
                          📁 {f.rel_dir}
                        </span>
                      )}
                      <ExportHandle
                        className="studio-export-handle-inline"
                        paths={[f.path]}
                        title="按住拖到访达，即可把这个文件导出到访达"
                      />
                    </td>
                    <td style={{ padding: '6px 10px', color: 'var(--text-muted)' }}>{f.ext || f.media_kind}</td>
                    <td className="mono" style={{ padding: '6px 10px', color: 'var(--text-muted)' }}>{formatBytes(f.size)}</td>
                    <td className="mono" style={{ padding: '6px 10px', color: 'var(--text-dim)' }}>{f.modified_at}</td>
                    <td style={{ padding: '6px 10px', color: 'var(--warn)' }}>{f.rating > 0 ? '★'.repeat(f.rating) : '-'}</td>
                    <td style={{ padding: '6px 10px', color: 'var(--accent)' }}>{f.tags.join(', ') || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            ref={canvasRef}
            className="dam-canvas"
            onContextMenu={openBgCtx}
            onScroll={(e) => {
              if (isActive) savedScrollTopRef.current = e.currentTarget.scrollTop;
            }}
          >
            <div style={{ fontSize: 11.5, color: 'var(--text-dim)', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                {loading
                  ? '读取中...'
                  : flattenSubfolders
                    ? `穿透子文件夹模式 · ${visibleFiles.length} ${kindFilter === 'image' ? '张图片' : t(lang, 'files_count')}`
                    : `${visibleFolders.length} ${t(lang, 'folders_count')} · ${visibleFiles.length} ${t(lang, 'files_count')}`}
                {selectedPaths.length > 1 && ` · 已多选 ${selectedPaths.length} 项`}
                {hasManifest && ' · ✓ 已含目录笔记'}
              </span>
              {flattenTruncated && (
                <span style={{ color: '#fbbf24' }}>
                  （已达单次显示上限 5000 项，建议进入更具体的子目录）
                </span>
              )}
            </div>

            {visibleFolders.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(150, tileSize - 20)}px, 1fr))`, gap: 10, marginBottom: 16 }}>
                {visibleFolders.map((f) => (
                  <div
                    key={f.path}
                    role="button"
                    tabIndex={0}
                    aria-label={`文件夹 ${f.name}`}
                    onClick={() => navigateTo(f.path)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void navigateTo(f.path);
                      }
                    }}
                    onContextMenu={(e) => openFolderCtx(f, e)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 9,
                      background: 'var(--surface)',
                      border: '1px solid var(--border)',
                      cursor: 'pointer',
                    }}
                  >
                    <Folder size={20} color="var(--accent)" style={{ flexShrink: 0 }} />
                    <div className="dam-tile-name">{f.name}</div>
                  </div>
                ))}
              </div>
            )}

            {(() => {
              const renderBridgeTile = (f: FsEntry) => (
                <div
                  key={f.path}
                  role="button"
                  tabIndex={0}
                  aria-label={`文件 ${f.name}`}
                  className={`dam-tile ${selected?.path === f.path ? 'active' : ''} ${selectedPaths.includes(f.path) ? 'checked' : ''}`}
                  onClick={(e) => handleFileClick(f, e)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleFileClick(f, e as unknown as React.MouseEvent);
                    }
                  }}
                  onDoubleClick={() => api.openFsFile(f.path)}
                  onContextMenu={(e) => openFileCtx(f, e)}
                >
                  <div className="dam-tile-media" style={!f.thumb_url ? { height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center' } : undefined}>
                    {f.thumb_url ? (
                      <img src={f.thumb_url} alt={f.name} loading="lazy" draggable={false} />
                    ) : (
                      renderMediaIcon(f, 34)
                    )}
                    {f.status === 'final' && (
                      <div className="dam-tile-top-right">
                        <span className="dam-pill final">定稿</span>
                      </div>
                    )}
                    <ExportHandle paths={[f.path]} title="按住拖到访达，即可把这个文件导出到访达" />
                  </div>
                  <div className="dam-tile-footer">
                    <div className="dam-tile-name" title={f.rel_dir ? `${f.rel_dir}/${f.name}` : f.name}>{f.name}</div>
                    {f.rel_dir && (
                      <div
                        style={{
                          fontSize: 10.5,
                          color: 'var(--accent)',
                          opacity: 0.85,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={f.rel_dir}
                      >
                        📁 {f.rel_dir}
                      </div>
                    )}
                    <div className="dam-tile-sub">
                      <span>{f.ext.toUpperCase() || f.media_kind}</span>
                      <span>{formatBytes(f.size)}</span>
                    </div>
                  </div>
                </div>
              );

              if (viewMode === 'masonry') {
                const colCount = Math.max(2, Math.floor(1100 / Math.max(140, tileSize)));
                const cols: FsEntry[][] = Array.from({ length: colCount }, () => []);
                visibleFiles.forEach((f, idx) => {
                  cols[idx % colCount].push(f);
                });
                return (
                  <div className="dam-masonry">
                    {cols.map((col, idx) => (
                      <div key={idx} className="dam-masonry-col">
                        {col.map(renderBridgeTile)}
                      </div>
                    ))}
                  </div>
                );
              }

              return (
                <div
                  className="dam-grid"
                  style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${tileSize}px, 1fr))` }}
                >
                  {visibleFiles.map(renderBridgeTile)}
                </div>
              );
            })()}
          </div>
        )}
      </section>

      {showRight && (
        <aside className="flat-inspector">
          {!selected ? (
            <div style={{ color: 'var(--text-dim)', textAlign: 'center', padding: '48px 12px', fontSize: 12 }}>
              单击文件预览详情，双击用系统默认程序打开
            </div>
          ) : (
            <>
              <div style={{ height: 220, background: '#08090d', borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
                {renderLargePreview(selected)}
              </div>

              <div style={{ display: 'flex', gap: 4, padding: '10px 0 6px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => api.openFsFile(selected.path)}>
                  <ExternalLink size={12} /> {t(lang, 'open_os')}
                </button>
                <button className="icon-btn" onClick={() => api.revealFsPath(selected.path)} title={t(lang, 'reveal_os')}>
                  <FolderOpen size={15} />
                </button>
                <button
                  className="icon-btn"
                  onClick={() => {
                    navigator.clipboard.writeText(selected.path);
                    onNotify('已复制路径');
                  }}
                  title={t(lang, 'copy_path')}
                >
                  <Copy size={15} />
                </button>
                <button
                  className="icon-btn"
                  style={{ color: 'var(--danger)' }}
                  onClick={handleStageDeleteSelected}
                  title="安全移入回收站（待删除区，绝不真删）"
                >
                  <Trash2 size={15} />
                </button>
              </div>

              <div className="flat-section">
                <div style={{ fontWeight: 600, fontSize: 12.5, wordBreak: 'break-all' }}>{selected.name}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                  <span>{selected.media_kind} ({selected.ext || '-'})</span>
                  <span>{formatBytes(selected.size)}</span>
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>{selected.modified_at}</div>
              </div>

              {/* Bridge Inline Status & Rating (zero file rename!) */}
              <div className="flat-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <div className="segmented segmented-status">
                    {ASSET_STATUS_ORDER.map((st) => (
                      <button
                        key={st}
                        className={(selected.status || 'draft') === st ? 'active' : ''}
                        style={(selected.status || 'draft') === st ? { color: statusColor(st) } : undefined}
                        title={st === 'rejected' ? '标为废弃（只打标记，不删文件）' : undefined}
                        onClick={() =>
                          handleAnnotate(st === 'rejected' ? { status: st, reviewed: 1 } : { status: st })
                        }
                      >
                        {statusLabel(st)}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        className="icon-btn"
                        style={{ width: 22, height: 22, color: n <= selected.rating ? 'var(--warn)' : 'var(--text-dim)' }}
                        onClick={() => handleAnnotate({ rating: n })}
                      >
                        <Star size={12} fill={n <= selected.rating ? 'currentColor' : 'none'} />
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Bridge Inline Tags */}
              <div className="flat-section">
                <div className="flat-label">{t(lang, 'col_tags')}</div>
                {selected.tags.length > 0 && (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {selected.tags.map((tg) => (
                      <span key={tg} className="tag-pill">
                        #{tg}
                        <button onClick={() => handleAnnotate({ remove_tag: tg })}><X size={10} /></button>
                      </span>
                    ))}
                  </div>
                )}
                <input
                  className="input"
                  style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                  placeholder="+ 输入标签回车添加（不改原文件名）"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && tagDraft.trim()) {
                      handleAnnotate({ add_tag: tagDraft.trim() });
                      setTagDraft('');
                    }
                  }}
                />
              </div>

              <div className="flat-section">
                <div className="flat-label">完整路径</div>
                <div className="mono" style={{ fontSize: 10, wordBreak: 'break-all', color: 'var(--text-dim)' }}>
                  {selected.path}
                </div>
              </div>
            </>
          )}
        </aside>
      )}
      {ctxMenu && (() => {
        if (ctxMenu.kind === 'file') {
          const f = ctxMenu.entry;
          const batchEntries =
            selectedPaths.length > 1 && selectedPaths.includes(f.path)
              ? visibleFiles.filter((x) => selectedPaths.includes(x.path))
              : [f];
          const isMulti = batchEntries.length > 1;
          const items: ContextMenuItem[] = [
            {
              id: 'open',
              label: '用系统默认应用打开',
              icon: '↗',
              disabled: isMulti,
              onClick: () => api.openFsFile(f.path),
            },
            {
              id: 'reveal',
              label: '在访达 / 资源管理器中显示',
              icon: '📂',
              disabled: isMulti,
              onClick: () => api.revealFsPath(f.path),
            },
            {
              id: 'rename',
              label: isMulti ? `批量重命名 (${batchEntries.length} 项)…` : '重命名…',
              icon: '✏️',
              shortcut: 'F2',
              dividerBefore: true,
              onClick: () => (isMulti ? setBatchRenameEntries(batchEntries) : setRenameTarget(f)),
            },
            {
              id: 'duplicate',
              label: '创建副本',
              icon: '📄',
              disabled: isMulti,
              onClick: async () => {
                try {
                  const res = await api.duplicateFs(f.path);
                  navigateTo(currentPath, false);
                  onRefreshLibrary();
                  onNotify(`已创建副本：${res.new_name}`);
                } catch (err) {
                  onNotify(`创建副本失败: ${err}`);
                }
              },
            },
            {
              id: 'move',
              label: isMulti ? `移动 ${batchEntries.length} 项到文件夹…` : '移动到文件夹…',
              icon: '📦',
              onClick: () => setTransferModal({ mode: 'move', entries: batchEntries }),
            },
            {
              id: 'copy',
              label: isMulti ? `复制 ${batchEntries.length} 项到文件夹…` : '复制到文件夹…',
              icon: '📋',
              onClick: () => setTransferModal({ mode: 'copy', entries: batchEntries }),
            },
            {
              id: 'copy-path',
              label: '复制文件绝对路径',
              icon: '🔗',
              onClick: () => {
                navigator.clipboard?.writeText(batchEntries.map((x) => x.path).join('\n'));
                onNotify(isMulti ? `已复制 ${batchEntries.length} 条路径` : '已复制文件路径');
              },
            },
            {
              id: 'toggle-final',
              label: f.status === 'final' ? '取消精选定稿标记' : '标记为精选定稿 ★',
              icon: '⭐',
              dividerBefore: true,
              onClick: async () => {
                const nextStatus = f.status === 'final' ? 'draft' : 'final';
                try {
                  await Promise.all(
                    batchEntries.map((x) => api.annotateFs({ path: x.path, status: nextStatus, sync_manifest: hasManifest }))
                  );
                  navigateTo(currentPath, false);
                  onRefreshLibrary();
                  onNotify(nextStatus === 'final' ? '已标记为精选定稿 ★' : '已取消定稿标记');
                } catch (err) {
                  onNotify(`操作失败: ${err}`);
                }
              },
            },
            {
              id: 'safe-delete',
              label: isMulti ? `移入待删除区 (${batchEntries.length} 项)` : '移入待删除区（安全删除）',
              icon: '🗑️',
              shortcut: '⌘⌫',
              danger: true,
              dividerBefore: true,
              onClick: async () => {
                if (
                  !window.confirm(
                    `确认将 ${isMulti ? `选中的 ${batchEntries.length} 个文件` : `「${f.name}」`} 安全移入待删除区（99_待删除）？\n（不会直接真删除，随时可还原）`
                  )
                )
                  return;
                try {
                  const removedPaths = batchEntries.map((x) => x.path);
                  await Promise.all(removedPaths.map((p) => api.stageDeleteFs(p, 'Bridge 右键菜单移入待删')));
                  removeDeletedPathsLocally(removedPaths);
                  onRefreshLibrary();
                  onNotify(`已安全移入待删除区（${batchEntries.length} 项）`);
                } catch (err) {
                  onNotify(`移入待删除区失败: ${err}`);
                }
              },
            },
          ];
          return (
            <ContextMenu
              x={ctxMenu.x}
              y={ctxMenu.y}
              header={isMulti ? `已选中 ${batchEntries.length} 个文件` : f.name}
              items={items}
              ratingBar={{
                current: f.rating,
                onRate: async (rating) => {
                  try {
                    await Promise.all(
                      batchEntries.map((x) => api.annotateFs({ path: x.path, rating, sync_manifest: hasManifest }))
                    );
                    navigateTo(currentPath, false);
                    onRefreshLibrary();
                    onNotify(rating === 0 ? '已清除评分' : `已评 ${rating} ★`);
                  } catch (err) {
                    onNotify(`评分失败: ${err}`);
                  }
                },
              }}
              onClose={() => setCtxMenu(null)}
            />
          );
        }

        if (ctxMenu.kind === 'folder') {
          const f = ctxMenu.entry;
          const items: ContextMenuItem[] = [
            {
              id: 'enter',
              label: '打开文件夹',
              icon: '📁',
              onClick: () => navigateTo(f.path),
            },
            {
              id: 'reveal',
              label: '在访达 / 资源管理器中显示',
              icon: '📂',
              onClick: () => api.revealFsPath(f.path),
            },
            {
              id: 'rename',
              label: '重命名文件夹…',
              icon: '✏️',
              dividerBefore: true,
              onClick: () => setRenameTarget(f),
            },
            {
              id: 'move',
              label: '移动到其他文件夹…',
              icon: '📦',
              onClick: () => setTransferModal({ mode: 'move', entries: [f] }),
            },
            {
              id: 'copy-path',
              label: '复制文件夹路径',
              icon: '🔗',
              onClick: () => {
                navigator.clipboard?.writeText(f.path);
                onNotify('已复制文件夹路径');
              },
            },
            {
              id: 'index',
              label: '收录到素材库索引',
              icon: '🗄️',
              dividerBefore: true,
              onClick: async () => {
                try {
                  const res = await api.quickIndexFs(f.path);
                  onRefreshLibrary();
                  onNotify(`已收录：扫描 ${res.stats.scanned_files} 个文件`);
                } catch (err) {
                  onNotify(`收录失败: ${err}`);
                }
              },
            },
            {
              id: 'safe-delete-dir',
              label: '移入待删除区（安全删除）',
              icon: '🗑️',
              danger: true,
              dividerBefore: true,
              onClick: async () => {
                if (!window.confirm(`确认将整个文件夹「${f.name}」安全移入待删除区（99_待删除）？\n（使用 safe-rm 安全移动，不会真删）`)) return;
                try {
                  await api.stageDeleteFs(f.path, 'Bridge 右键移入待删文件夹');
                  removeDeletedPathsLocally([f.path]);
                  onRefreshLibrary();
                  onNotify(`已安全移入待删除区：${f.name}`);
                } catch (err) {
                  onNotify(`移入待删除区失败: ${err}`);
                }
              },
            },
          ];
          return (
            <ContextMenu
              x={ctxMenu.x}
              y={ctxMenu.y}
              header={`📁 ${f.name}`}
              items={items}
              onClose={() => setCtxMenu(null)}
            />
          );
        }

        const bgItems: ContextMenuItem[] = [
          { id: 'mkdir', label: '新建文件夹…', icon: '➕', onClick: () => handleMkdir() },
          { id: 'reveal-cur', label: '在访达中打开当前目录', icon: '📂', onClick: () => api.revealFsPath(currentPath) },
          { id: 'copy-cur', label: '复制当前目录路径', icon: '🔗', onClick: () => { navigator.clipboard?.writeText(currentPath); onNotify('已复制目录路径'); } },
          { id: 'manifest', label: '导出 / 更新 .studio-index.md', icon: '📝', dividerBefore: true, onClick: () => handleSyncManifest() },
          { id: 'index-cur', label: '收录当前目录到素材库', icon: '🗄️', onClick: () => handleQuickIndex() },
          { id: 'refresh', label: '刷新目录', icon: '🔄', dividerBefore: true, onClick: () => navigateTo(currentPath, false) },
        ];
        return (
          <ContextMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            header="当前文件夹"
            items={bgItems}
            onClose={() => setCtxMenu(null)}
          />
        );
      })()}

      {renameTarget && (
        <RenameModal
          currentName={renameTarget.name}
          isDir={renameTarget.is_dir}
          onConfirm={async (newName) => {
            try {
              const res = await api.renameFs(renameTarget.path, newName);
              setSelectedPaths((prev) =>
                prev.map((p) => (p === renameTarget.path ? res.new_path : p))
              );
              if (selected?.path === renameTarget.path) {
                setSelected({ ...selected, name: res.new_name, path: res.new_path });
              }
              navigateTo(currentPath, false);
              onRefreshLibrary();
              onNotify(`已重命名为「${res.new_name}」`);
            } catch (err) {
              onNotify(`重命名失败: ${err}`);
            }
          }}
          onClose={() => setRenameTarget(null)}
        />
      )}

      {transferModal && (
        <FolderTransferModal
          mode={transferModal.mode}
          itemCount={transferModal.entries.length}
          defaultDir={currentPath}
          quickDirs={[
            ...PINNED_DEFAULTS.map((p) => ({ label: p.name, path: p.path })),
            ...roots.map((r) => ({ label: r.name, path: r.path })),
          ]}
          onConfirm={async (destDir) => {
            const paths = transferModal.entries.map((e) => e.path);
            try {
              if (transferModal.mode === 'move') {
                const res = await api.moveFs(paths, destDir);
                onNotify(`已移动 ${res.moved_count} 项${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
              } else {
                const res = await api.copyFs(paths, destDir);
                onNotify(`已复制 ${res.copied_count} 项${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
              }
              navigateTo(currentPath, false);
              onRefreshLibrary();
            } catch (err) {
              onNotify(`${transferModal.mode === 'move' ? '移动' : '复制'}失败: ${err}`);
            }
          }}
          onClose={() => setTransferModal(null)}
        />
      )}
      {batchRenameEntries && (
        <BatchRenameModal
          items={batchRenameEntries.map((e) => ({ path: e.path, filename: e.name }))}
          onConfirm={async (renames) => {
            try {
              const res = await api.batchRenameFs(renames);
              setSelectedPaths([]);
              navigateTo(currentPath, false);
              onRefreshLibrary();
              onNotify(`批量重命名完成：成功 ${res.renamed_count} 项${res.errors.length ? `，失败 ${res.errors.length} 项` : ''}`);
            } catch (err) {
              onNotify(`批量重命名失败: ${err}`);
            }
          }}
          onClose={() => setBatchRenameEntries(null)}
        />
      )}
    </div>
  );
};
