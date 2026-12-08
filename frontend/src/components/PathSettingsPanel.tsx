import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderSearch,
  FolderTree,
  MoreHorizontal,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { api, type FsEntry } from '../api';
import type { ScanRoot, ScanRootStats } from '../types';

/**
 * v1.12 路径设置面板（极简化）。
 *
 * 业主原话：「现在UI太繁琐了，内容太多，不够极简」「功能上不一定都要展开，
 * 可以折叠起来，用户需要时自己展开」。
 *
 * v1.11 的毛病：顶栏 4 个计数胶囊 + 常驻搜索条 + 4 个筛选胶囊 + 4 个批量按钮 + 常驻添加条，
 * 73 条路径按组展开后一屏只看得见 3~4 条，每行还常驻 3 个图标按钮。
 *
 * v1.12 的结构 —— 首屏只有两层：
 *   1) 极简顶栏：标题 + 一行纯文本摘要 + 4 个图标按钮；
 *   2) 默认全折叠的分组列表（73 条路径按上级目录分组，7 个组默认全收着）。
 *
 * 折进抽屉、用到才展开的：
 *   - 「筛选与批量」抽屉：搜索 + 4 个状态筛选 + 批量操作菜单；
 *   - 「＋ 添加」抽屉：路径输入 + 含子目录 + 添加 + 浏览选择；
 *   - 行尾「⋯」展开条：含子目录/仅本层、立即扫描、看看里面有什么、移除路径；
 *   - 组头「⋯」菜单：本组启用 / 停用 / 穿透切换。
 *
 * 一个不少保留的能力（v1.11 有的，v1.12 只是折叠起来）：
 *    1 单条启用开关        2 单条穿透子文件夹切换   3 单条立即扫描
 *    4 看看里面有什么       5 移除路径（行内二次确认） 6 添加路径（手填绝对路径）
 *    7 浏览选择添加         8 扫描全部              9 搜索路径
 *   10 状态筛选（全部/已启用/已停用/未扫描）          11 批量启用/停用/穿透切换
 *   12 组级启用/停用/穿透切换                        13 分组折叠展开
 *
 * v1.12 另修一处老毛病：v1.11 打开面板要为每个路径各发一次统计请求（73 条 = 73 个请求），
 * 现在改成一次 /api/scan-roots/stats 拿回全部统计。
 */

const KIND_LABEL: Record<string, string> = {
  folder: '文件夹',
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  model3d: '3D 模型',
  vector: '矢量 / PSD',
  cad: 'CAD 图纸',
  other: '其他文件',
};

/** 批量改配置时的并发上限：别一次打几十个请求 */
const PATCH_CONCURRENCY = 8;

type RootFilter = 'all' | 'enabled' | 'disabled' | 'unscanned';

const FILTER_LABEL: Record<RootFilter, string> = {
  all: '全部',
  enabled: '已启用',
  disabled: '已停用',
  unscanned: '未扫描',
};

interface BrowseState {
  current_path: string;
  parent_path: string | null;
  breadcrumbs: [string, string][];
  folders: FsEntry[];
  files: FsEntry[];
  tree?: {
    folder_count: number;
    file_count: number;
    by_kind: [string, number][];
    folders: {
      path: string;
      name: string;
      depth: number;
      file_count: number;
      direct_file_count: number;
    }[];
    truncated: boolean;
    max_depth: number;
  } | null;
}

interface PathSettingsPanelProps {
  onClose: () => void;
  onNotify: (msg: string) => void;
  /** 扫描或改完路径设置后，让素材库重新拉列表 */
  onChanged: () => void;
}

/** 路径的上一级目录，用作分组键 */
function parentOf(p: string): string {
  const i = p.lastIndexOf('/');
  if (i <= 0) return '/';
  return p.slice(0, i);
}

/** 路径的最后一段，用作行内显示的名字 */
function baseName(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

/** 组头只显示末 1~2 级目录名，完整绝对路径放 title（业主嫌长路径看着乱） */
function shortDirLabel(dir: string): string {
  const parts = dir.split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  return parts.slice(-2).join('/');
}

export const PathSettingsPanel: React.FC<PathSettingsPanelProps> = ({ onClose, onNotify, onChanged }) => {
  const [roots, setRoots] = useState<ScanRoot[]>([]);
  const [stats, setStats] = useState<Record<number, ScanRootStats>>({});
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RootFilter>('all');
  /** 展开了哪些分组（默认一个都不展开，首屏只看得到组头） */
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  /** 「筛选与批量」抽屉，默认收起 */
  const [filterOpen, setFilterOpen] = useState(false);
  /** 批量操作菜单，默认收起 */
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  /** 「＋ 添加」抽屉，默认收起 */
  const [addOpen, setAddOpen] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [newRecursive, setNewRecursive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const [view, setView] = useState<'list' | 'browse'>('list');
  const [browse, setBrowse] = useState<BrowseState | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  // 浏览预览时要不要穿透子文件夹（跟扫描时的「穿透」开关是两件事）
  const [browseRecursive, setBrowseRecursive] = useState(false);
  /** 展开了操作条的行（手风琴：同时只展一条） */
  const [expandedRow, setExpandedRow] = useState<number | null>(null);
  /** 正在做移除二次确认的行 */
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  /** 展开了组级菜单的分组 */
  const [groupMenu, setGroupMenu] = useState<string | null>(null);

  /** 一次拿回所有扫描根的统计（v1.12：一个请求，不再几十个） */
  const loadStats = useCallback(async () => {
    try {
      const res = await api.getAllScanRootStats();
      const next: Record<number, ScanRootStats> = {};
      for (const item of res.items) {
        next[item.id] = { total: item.total, by_kind: item.by_kind };
      }
      setStats(next);
    } catch {
      // 统计拿不到不影响其余功能（行内显示「统计读取中…」）
    }
  }, []);

  const loadRoots = useCallback(async () => {
    try {
      const list = await api.getScanRoots();
      setRoots(list);
      await loadStats();
    } catch (e: any) {
      onNotify(`读取扫描路径失败: ${e.message}`);
    }
  }, [loadStats, onNotify]);

  useEffect(() => {
    loadRoots();
  }, [loadRoots]);

  // Esc 逐层返回：先退确认层 → 展开层 → 组级菜单 → 批量菜单 → 二级视图 → 抽屉 → 关面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmRemove !== null) {
        setConfirmRemove(null);
        return;
      }
      if (expandedRow !== null) {
        setExpandedRow(null);
        return;
      }
      if (groupMenu !== null) {
        setGroupMenu(null);
        return;
      }
      if (batchMenuOpen) {
        setBatchMenuOpen(false);
        return;
      }
      if (view === 'browse') {
        setView('list');
        return;
      }
      if (filterOpen || addOpen) {
        setFilterOpen(false);
        setAddOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmRemove, expandedRow, groupMenu, batchMenuOpen, view, filterOpen, addOpen, onClose]);

  const openBrowse = async (path: string, recursive?: boolean) => {
    const useRecursive = recursive === undefined ? browseRecursive : recursive;
    setBrowseLoading(true);
    setView('browse');
    try {
      const res = await api.browseFs(path, false, useRecursive);
      setBrowse(res);
      setBrowseRecursive(useRecursive);
    } catch (e: any) {
      onNotify(`读取目录失败: ${e.message}`);
      setView('list');
    } finally {
      setBrowseLoading(false);
    }
  };

  const handleAdd = async () => {
    const path = newPath.trim();
    if (!path) {
      onNotify('请先填写要添加的路径');
      return;
    }
    setBusy(true);
    try {
      const res = await api.addScanRoot(path, undefined, newRecursive);
      if (res.created) {
        setNewPath('');
        setAddOpen(false);
        onNotify(`已添加路径：${path}（${newRecursive ? '穿透子文件夹' : '只看本层'}）`);
      } else {
        onNotify(`这个路径已经在列表里了，没有重复添加：${path}`);
      }
      await loadRoots();
    } catch (e: any) {
      onNotify(`添加路径失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  /** 单条开关：就地生效，不整页重载 */
  const handleToggle = async (root: ScanRoot, patch: { enabled?: boolean; recursive?: boolean }) => {
    const before = root;
    setRoots((rs) => rs.map((r) => (r.id === root.id ? { ...r, ...patch } : r)));
    try {
      await api.updateScanRoot(root.id, patch);
    } catch (e: any) {
      setRoots((rs) => rs.map((r) => (r.id === root.id ? before : r)));
      onNotify(`修改路径设置失败: ${e.message}`);
    }
  };

  /** 批量：作用在一批路径上（限流，免得几十个请求一起打出去） */
  const patchMany = async (targets: ScanRoot[], patch: { enabled?: boolean; recursive?: boolean }) => {
    if (targets.length === 0) return;
    setBusy(true);
    let cursor = 0;
    let failed = 0;
    const worker = async () => {
      while (cursor < targets.length) {
        const t = targets[cursor++];
        try {
          await api.updateScanRoot(t.id, patch);
        } catch {
          failed += 1;
        }
      }
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(PATCH_CONCURRENCY, targets.length) }, () => worker()),
      );
      const ids = new Set(targets.map((t) => t.id));
      setRoots((rs) => rs.map((r) => (ids.has(r.id) ? { ...r, ...patch } : r)));
      if (failed > 0) {
        onNotify(`已更新 ${targets.length - failed} 条路径，${failed} 条失败`);
        await loadRoots();
      } else {
        onNotify(`已更新 ${targets.length} 条路径`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (root: ScanRoot) => {
    setConfirmRemove(null);
    setExpandedRow(null);
    setBusy(true);
    try {
      await api.deleteScanRoot(root.id);
      onNotify(`已移除路径：${root.path}`);
      await loadRoots();
      onChanged();
    } catch (e: any) {
      onNotify(`移除路径失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const handleScanRoot = async (root: ScanRoot) => {
    setRowBusy(root.id);
    try {
      const s = await api.triggerScan(root.id);
      onNotify(`扫描完成：${s.scanned_files} 个文件，新增 ${s.new_assets} 个素材`);
      try {
        const st = await api.getScanRootStats(root.id);
        setStats((prev) => ({ ...prev, [root.id]: st }));
      } catch {
        // 统计拿不到就留着旧值
      }
      setRoots((rs) =>
        rs.map((r) => (r.id === root.id ? { ...r, last_scanned_at: new Date().toISOString() } : r)),
      );
      onChanged();
    } catch (e: any) {
      onNotify(`扫描失败: ${e.message}`);
    } finally {
      setRowBusy(null);
    }
  };

  const handleScanAll = async () => {
    setBusy(true);
    try {
      const s = await api.triggerScan();
      onNotify(`全量扫描完成：${s.scanned_files} 个文件，新增 ${s.new_assets} 个素材`);
      await loadRoots();
      onChanged();
    } catch (e: any) {
      onNotify(`扫描失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const browseKindCount = (list: FsEntry[]) => {
    const m: Record<string, number> = {};
    for (const f of list) m[f.media_kind || 'other'] = (m[f.media_kind || 'other'] || 0) + 1;
    return m;
  };

  const q = query.trim().toLowerCase();
  const visibleRoots = useMemo(() => {
    return roots.filter((r) => {
      if (q && !(`${r.path} ${r.label || ''}`.toLowerCase().includes(q))) return false;
      if (filter === 'enabled') return r.enabled;
      if (filter === 'disabled') return !r.enabled;
      if (filter === 'unscanned') return !r.last_scanned_at;
      return true;
    });
  }, [roots, q, filter]);

  const groups = useMemo(() => {
    const m = new Map<string, ScanRoot[]>();
    for (const r of visibleRoots) {
      const k = parentOf(r.path);
      const arr = m.get(k);
      if (arr) arr.push(r);
      else m.set(k, [r]);
    }
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [visibleRoots]);

  const enabledCount = roots.filter((r) => r.enabled).length;
  const unscannedCount = roots.filter((r) => !r.last_scanned_at).length;
  const indexedTotal = Object.values(stats).reduce((sum, s) => sum + (s?.total || 0), 0);
  const statsLoaded = Object.keys(stats).length > 0;

  /** 一行纯文本摘要（不再用四个花里胡哨的计数胶囊） */
  const summaryParts = [`${roots.length} 条`, `已启用 ${enabledCount}`];
  if (unscannedCount > 0) summaryParts.push(`未扫描 ${unscannedCount}`);
  if (statsLoaded) summaryParts.push(`已索引 ${indexedTotal} 项`);

  /** 搜索或筛选时自动展开命中分组，免得「搜到了却看不见」 */
  const forceExpand = q !== '' || filter !== 'all';

  const toggleGroup = (key: string) => {
    setExpandedGroups((c) => {
      const now = !c[key];
      if (!now) {
        // 收起分组时顺手收起行内展开层
        setExpandedRow(null);
        setConfirmRemove(null);
      }
      return { ...c, [key]: now };
    });
  };

  const toggleFilterDrawer = () => {
    setFilterOpen((v) => !v);
    setAddOpen(false);
    setBatchMenuOpen(false);
    setView('list');
  };

  const toggleAddDrawer = () => {
    setAddOpen((v) => !v);
    setFilterOpen(false);
    setBatchMenuOpen(false);
    setView('list');
  };

  return (
    <div className="ps-backdrop" onClick={onClose}>
      <div className="ps-card" onClick={(e) => e.stopPropagation()}>
        {/* ---------- 极简顶栏 ---------- */}
        <div className="ps-header">
          <div className="ps-header-main">
            <div className="ps-title">路径设置</div>
            <div className="ps-summary">{summaryParts.join(' · ')}</div>
          </div>
          <div className="ps-header-actions">
            <button
              className={`ps-icon-btn${filterOpen ? ' active' : ''}`}
              title="筛选与批量操作"
              aria-label="筛选与批量操作"
              onClick={toggleFilterDrawer}
            >
              <SlidersHorizontal size={13} />
            </button>
            <button
              className={`ps-icon-btn${addOpen ? ' active' : ''}`}
              title="添加路径"
              aria-label="添加路径"
              onClick={toggleAddDrawer}
            >
              <Plus size={13} />
            </button>
            <button
              className="ps-icon-btn"
              title="扫描全部已启用的路径"
              aria-label="扫描全部"
              onClick={handleScanAll}
              disabled={busy}
            >
              <RefreshCw size={13} className={busy ? 'ps-spin' : undefined} />
            </button>
            <button className="ps-icon-btn" title="关闭" aria-label="关闭" onClick={onClose}>
              <X size={13} />
            </button>
          </div>
        </div>

        {/* ---------- 「筛选与批量」抽屉（默认收起） ---------- */}
        {filterOpen && view === 'list' && (
          <div className="ps-drawer">
            <div className="ps-drawer-row">
              <input
                className="input ps-search"
                placeholder="搜索路径…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="ps-filters">
                {(Object.keys(FILTER_LABEL) as RootFilter[]).map((f) => (
                  <button
                    key={f}
                    className={`ps-chip-btn${filter === f ? ' active' : ''}`}
                    onClick={() => setFilter(f)}
                  >
                    {FILTER_LABEL[f]}
                  </button>
                ))}
              </div>
            </div>
            <div className="ps-drawer-row">
              <span className="ps-batch-label">批量 · 作用范围：当前筛出的 {visibleRoots.length} 条</span>
              <button
                className="ps-chip-btn"
                disabled={busy || visibleRoots.length === 0}
                onClick={() => setBatchMenuOpen((v) => !v)}
              >
                批量操作 ▾
              </button>
              {batchMenuOpen && (
                <div className="ps-batch-menu">
                  <button
                    className="ps-menu-item"
                    onClick={() => {
                      setBatchMenuOpen(false);
                      patchMany(visibleRoots, { enabled: true });
                    }}
                  >
                    全部启用
                  </button>
                  <button
                    className="ps-menu-item"
                    onClick={() => {
                      setBatchMenuOpen(false);
                      patchMany(visibleRoots, { enabled: false });
                    }}
                  >
                    全部停用
                  </button>
                  <button
                    className="ps-menu-item"
                    onClick={() => {
                      setBatchMenuOpen(false);
                      patchMany(visibleRoots, { recursive: true });
                    }}
                  >
                    全部含子目录
                  </button>
                  <button
                    className="ps-menu-item"
                    onClick={() => {
                      setBatchMenuOpen(false);
                      patchMany(visibleRoots, { recursive: false });
                    }}
                  >
                    全部仅本层
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ---------- 「＋ 添加」抽屉（默认收起） ---------- */}
        {addOpen && view === 'list' && (
          <div className="ps-drawer">
            <div className="ps-drawer-row">
              <input
                className="input ps-add-input"
                placeholder="粘贴一个目录的绝对路径，例如 /Volumes/JD_SSD/10_代码/素材"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAdd();
                }}
              />
              <label className="ps-inline-check" title="勾上：连这个目录下面的子文件夹一起认">
                <input
                  type="checkbox"
                  checked={newRecursive}
                  onChange={(e) => setNewRecursive(e.target.checked)}
                />
                含子目录
              </label>
              <button className="btn btn-primary btn-sm" onClick={handleAdd} disabled={busy}>
                添加
              </button>
              <button className="btn btn-sm" onClick={() => openBrowse(newPath.trim() || '/')}>
                <FolderTree size={12} /> 浏览选择
              </button>
              <button className="btn btn-sm" onClick={() => setAddOpen(false)}>
                取消
              </button>
            </div>
          </div>
        )}

        {/* ---------- 内容区 ---------- */}
        <div className="ps-body">
          {view === 'browse' ? (
            /* ---- 二级视图：路径里有什么 ---- */
            <div className="ps-browse">
              <div className="ps-browse-head">
                <button className="btn btn-sm" onClick={() => setView('list')}>
                  ← 返回路径列表
                </button>
                <div className="ps-browse-path" title={browse?.current_path || ''}>
                  {browse ? browse.current_path : '读取中…'}
                </div>
                <label
                  className="ps-inline-check"
                  title="勾上：连子文件夹里的内容一起列出来并统计"
                >
                  <input
                    type="checkbox"
                    checked={browseRecursive}
                    onChange={(e) => browse && openBrowse(browse.current_path, e.target.checked)}
                  />
                  含子目录看
                </label>
                <button
                  className="btn btn-sm"
                  disabled={!browse || !browse.parent_path}
                  onClick={() => browse?.parent_path && openBrowse(browse.parent_path)}
                >
                  上一级
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={!browse}
                  onClick={() => {
                    if (!browse) return;
                    setNewPath(browse.current_path);
                    setAddOpen(true);
                    setView('list');
                    onNotify(`已把「${browse.current_path}」填进添加栏，确认后点「添加」`);
                  }}
                >
                  就选这个文件夹
                </button>
              </div>

              {browseLoading && <div className="ps-hint">读取中…</div>}

              {browse && (
                <>
                  <div className="ps-browse-cols">
                    <div className="ps-browse-col">
                      <div className="ps-col-title">
                        文件夹（{browse.folders.length}）
                      </div>
                      <div className="ps-listbox">
                        {browse.folders.length === 0 && <div className="ps-hint">（没有子文件夹）</div>}
                        {browse.folders.map((f) => (
                          <div
                            key={f.path}
                            className="ps-listbox-item"
                            onClick={() => openBrowse(f.path)}
                          >
                            <FolderOpen size={11} className="ps-folder-icon" />
                            <span className="ps-item-name">{f.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="ps-browse-col">
                      <div className="ps-col-title">
                        这一层的文件（{browse.files.length}）
                        {Object.entries(browseKindCount(browse.files)).length > 0 && (
                          <span className="ps-col-title-sub">
                            {' · '}
                            {Object.entries(browseKindCount(browse.files))
                              .map(([k, v]) => `${KIND_LABEL[k] || k} ${v}`)
                              .join(' / ')}
                          </span>
                        )}
                      </div>
                      <div className="ps-listbox">
                        {browse.files.length === 0 && <div className="ps-hint">（这一层没有文件）</div>}
                        {browse.files.slice(0, 300).map((f) => (
                          <div key={f.path} className="ps-listbox-item static">
                            <span className="ps-item-name">{f.name}</span>
                            <span className="ps-item-kind">{KIND_LABEL[f.media_kind] || f.media_kind}</span>
                          </div>
                        ))}
                        {browse.files.length > 300 && (
                          <div className="ps-hint">只列出前 300 个，共 {browse.files.length} 个</div>
                        )}
                      </div>
                    </div>
                  </div>

                  {browse.tree && (
                    <div className="ps-tree-box">
                      <div className="ps-col-title">
                        连子文件夹一起看：{browse.tree.folder_count} 个文件夹 · {browse.tree.file_count} 个文件
                        {browse.tree.by_kind.length > 0 && (
                          <span className="ps-col-title-sub">
                            {' · '}
                            {browse.tree.by_kind.map(([k, v]) => `${KIND_LABEL[k] || k} ${v}`).join(' / ')}
                          </span>
                        )}
                      </div>
                      {browse.tree.truncated && (
                        <div className="ps-warn">
                          目录太大或太深，只统计到第 {browse.tree.max_depth} 层，这个汇总不完整。
                        </div>
                      )}
                      <div className="ps-listbox">
                        {browse.tree.folders.length === 0 && (
                          <div className="ps-hint">（这个路径下面没有子文件夹）</div>
                        )}
                        {browse.tree.folders.map((f) => (
                          <div
                            key={f.path}
                            className="ps-listbox-item"
                            style={{ marginLeft: (f.depth - 1) * 12 }}
                            onClick={() => openBrowse(f.path, browseRecursive)}
                          >
                            <FolderOpen size={11} className="ps-folder-icon" />
                            <span className="ps-item-name">{f.name}</span>
                            <span className="ps-item-kind">下面共 {f.file_count} 个文件</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            /* ---- 主视图：按上级目录分组的路径列表（默认全折叠） ---- */
            <div className="ps-list">
              {roots.length === 0 && (
                <div className="ps-empty">
                  还没有配置路径。点顶栏的「＋」添加一条，或者直接粘贴一个目录进去。
                </div>
              )}

              {roots.length > 0 && visibleRoots.length === 0 && (
                <div className="ps-empty">没有符合当前筛选条件的路径。</div>
              )}

              {groups.map(([key, items]) => {
                const isCollapsed = !forceExpand && !expandedGroups[key];
                const groupEnabled = items.filter((r) => r.enabled).length;
                let groupIndexed = 0;
                let groupStatsKnown = true;
                for (const it of items) {
                  const st = stats[it.id];
                  if (!st) {
                    groupStatsKnown = false;
                    continue;
                  }
                  groupIndexed += st.total;
                }
                return (
                  <section key={key} className="ps-group">
                    <div className="ps-group-head" onClick={() => toggleGroup(key)}>
                      <span className="ps-chevron">
                        {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      </span>
                      <span className="ps-group-name" title={key}>
                        {shortDirLabel(key)}
                      </span>
                      <span className="ps-group-count">
                        {items.length} 条 · 已启用 {groupEnabled}
                        {groupStatsKnown ? ` · 已索引 ${groupIndexed} 项` : ''}
                      </span>
                      <span className="ps-group-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          className={`ps-icon-btn${groupMenu === key ? ' active' : ''}`}
                          title="本组批量操作"
                          aria-label="本组批量操作"
                          onClick={() => setGroupMenu(groupMenu === key ? null : key)}
                        >
                          <MoreHorizontal size={13} />
                        </button>
                        {groupMenu === key && (
                          <div className="ps-group-menu">
                            <button
                              className="ps-menu-item"
                              onClick={() => {
                                setGroupMenu(null);
                                patchMany(items.filter((r) => !r.enabled), { enabled: true });
                              }}
                            >
                              启用本组
                            </button>
                            <button
                              className="ps-menu-item"
                              onClick={() => {
                                setGroupMenu(null);
                                patchMany(items.filter((r) => r.enabled), { enabled: false });
                              }}
                            >
                              停用本组
                            </button>
                            <button
                              className="ps-menu-item"
                              onClick={() => {
                                setGroupMenu(null);
                                patchMany(items, { recursive: true });
                              }}
                            >
                              本组含子目录
                            </button>
                            <button
                              className="ps-menu-item"
                              onClick={() => {
                                setGroupMenu(null);
                                patchMany(items, { recursive: false });
                              }}
                            >
                              本组仅本层
                            </button>
                          </div>
                        )}
                      </span>
                    </div>

                    {!isCollapsed && (
                      <div className="ps-group-body">
                        {items.map((r) => {
                          const st = stats[r.id];
                          const rowOpen = expandedRow === r.id;
                          const rowConfirm = confirmRemove === r.id;
                          return (
                            <div key={r.id} className={`ps-row${r.enabled ? '' : ' off'}${rowOpen ? ' expanded' : ''}`}>
                              <label
                                className="ps-switch"
                                title={r.enabled ? '已启用：扫描时会认这个路径' : '已停用：扫描时跳过这个路径'}
                              >
                                <input
                                  type="checkbox"
                                  checked={r.enabled}
                                  onChange={(e) => handleToggle(r, { enabled: e.target.checked })}
                                />
                                <span />
                              </label>

                              <div className="ps-row-main">
                                <div className="ps-row-name">
                                  {r.label || baseName(r.path)}
                                  {r.label && r.label !== baseName(r.path) && (
                                    <span className="ps-row-path-tail">{baseName(r.path)}</span>
                                  )}
                                </div>
                                <div className="ps-row-meta">
                                  {!r.enabled && <span className="ps-off-chip">已停用</span>}
                                  {!r.last_scanned_at ? (
                                    <span className="ps-warn-chip">未扫描</span>
                                  ) : st ? (
                                    <span>已索引 {st.total} 项</span>
                                  ) : (
                                    <span className="ps-row-kinds">统计读取中…</span>
                                  )}
                                </div>
                              </div>

                              <button
                                className={`ps-icon-btn${rowOpen ? ' active' : ''}`}
                                title="更多操作"
                                aria-label="更多操作"
                                onClick={() => {
                                  setConfirmRemove(null);
                                  setExpandedRow(rowOpen ? null : r.id);
                                }}
                              >
                                <MoreHorizontal size={13} />
                              </button>

                              {rowOpen && (
                                <div className="ps-row-expand">
                                  {rowConfirm ? (
                                    <>
                                      <span className="ps-confirm-text">
                                        移除「{r.label || baseName(r.path)}」？只移除这条路径设置，库里已索引的素材不会动。
                                      </span>
                                      <div className="ps-row-ops">
                                        <button className="btn btn-danger btn-sm" onClick={() => handleRemove(r)}>
                                          确认移除
                                        </button>
                                        <button className="btn btn-sm" onClick={() => setConfirmRemove(null)}>
                                          取消
                                        </button>
                                      </div>
                                    </>
                                  ) : (
                                    <>
                                      <div className="ps-row-detail">
                                        <span className="ps-detail-path" title={r.path}>
                                          {r.path}
                                        </span>
                                        <span className="ps-detail-meta">
                                          上次扫描：
                                          {r.last_scanned_at
                                            ? new Date(r.last_scanned_at).toLocaleString()
                                            : '未扫描'}
                                          {st && st.by_kind.some((k) => k.count > 0)
                                            ? ` · ${st.by_kind
                                                .filter((k) => k.count > 0)
                                                .map(
                                                  (k) =>
                                                    `${KIND_LABEL[k.media_kind] || k.media_kind} ${k.count}`,
                                                )
                                                .join(' / ')}`
                                            : ''}
                                        </span>
                                      </div>
                                      <div className="ps-row-ops">
                                        <button
                                          className="ps-menu-item"
                                          title={
                                            r.recursive
                                              ? '当前：穿透子文件夹。点一下改成只看本层'
                                              : '当前：只看本层。点一下改成穿透子文件夹'
                                          }
                                          onClick={() => handleToggle(r, { recursive: !r.recursive })}
                                        >
                                          {r.recursive ? '含子目录' : '仅本层'}
                                        </button>
                                        <button
                                          className="ps-menu-item"
                                          disabled={rowBusy !== null}
                                          onClick={() => handleScanRoot(r)}
                                        >
                                          {rowBusy === r.id ? (
                                            <RefreshCw size={11} className="ps-spin" />
                                          ) : (
                                            <RefreshCw size={11} />
                                          )}
                                          扫描这个路径
                                        </button>
                                        <button
                                          className="ps-menu-item"
                                          onClick={() => openBrowse(r.path, r.recursive)}
                                        >
                                          <FolderSearch size={11} /> 看看里面有什么
                                        </button>
                                        <button
                                          className="ps-menu-item ps-menu-danger"
                                          onClick={() => setConfirmRemove(r.id)}
                                        >
                                          <Trash2 size={11} /> 移除路径
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
