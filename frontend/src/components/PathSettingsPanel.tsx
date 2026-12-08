import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderTree,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api, type FsEntry } from '../api';
import type { ScanRoot, ScanRootStats } from '../types';

/**
 * v1.10 路径设置面板（v1.11 重排）。
 *
 * 业主原话：「这个路径设置很乱」。乱在三处：
 *   1) 几十条路径各占一张大卡片，扫一眼看不见几个；
 *   2) 「添加路径」埋在列表最底端，「看看里面有什么」的内容渲染在几十条之后，点了像没反应；
 *   3) 每点一次开关就整页重载一次统计，几十条路径时会有几十次请求。
 *
 * 现在的结构：
 *   - 头部固定：标题 + 计数 + 「添加路径」+「扫描全部」；
 *   - 工具条固定：搜索 + 状态筛选 + 批量操作（只作用于当前筛出来的路径）；
 *   - 列表按「上级目录」分组折叠，每条路径压成一行，行内只留必要信息；
 *   - 「看看里面有什么」改成面板内的二级视图（带返回键），不再堆在列表下面；
 *   - 「移除」收进行尾的更多菜单，再要一次行内确认，不会误点；
 *   - 开关就地生效，不重载统计。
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

/** 取统计时的并发上限：几十条路径时别一次打几十个请求 */
const STATS_CONCURRENCY = 8;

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

export const PathSettingsPanel: React.FC<PathSettingsPanelProps> = ({ onClose, onNotify, onChanged }) => {
  const [roots, setRoots] = useState<ScanRoot[]>([]);
  const [stats, setStats] = useState<Record<number, ScanRootStats>>({});
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RootFilter>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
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
  /** 展开了更多菜单的行 */
  const [menuFor, setMenuFor] = useState<number | null>(null);
  /** 正在做移除二次确认的行 */
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);

  const loadStats = useCallback(async (list: ScanRoot[]) => {
    const next: Record<number, ScanRootStats> = {};
    let cursor = 0;
    const worker = async () => {
      while (cursor < list.length) {
        const r = list[cursor++];
        try {
          next[r.id] = await api.getScanRootStats(r.id);
        } catch {
          // 单条统计失败不影响其余行
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(STATS_CONCURRENCY, list.length) }, () => worker()),
    );
    setStats(next);
  }, []);

  const loadRoots = useCallback(async () => {
    try {
      const list = await api.getScanRoots();
      setRoots(list);
      await loadStats(list);
    } catch (e: any) {
      onNotify(`读取扫描路径失败: ${e.message}`);
    }
  }, [loadStats, onNotify]);

  useEffect(() => {
    loadRoots();
  }, [loadRoots]);

  // Esc 关掉面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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

  /** 单条开关：就地生效，不整页重载（几十条路径时旧做法会打出几十个统计请求） */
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

  /** 批量：作用在一批路径上 */
  const patchMany = async (targets: ScanRoot[], patch: { enabled?: boolean; recursive?: boolean }) => {
    if (targets.length === 0) return;
    setBusy(true);
    try {
      await Promise.all(targets.map((r) => api.updateScanRoot(r.id, patch)));
      const ids = new Set(targets.map((t) => t.id));
      setRoots((rs) => rs.map((r) => (ids.has(r.id) ? { ...r, ...patch } : r)));
      onNotify(`已更新 ${targets.length} 条路径`);
    } catch (e: any) {
      onNotify(`批量修改失败: ${e.message}`);
      await loadRoots();
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (root: ScanRoot) => {
    setConfirmRemove(null);
    setMenuFor(null);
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
    setMenuFor(null);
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

  const toggleGroup = (key: string) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  return (
    <div className="ps-backdrop" onClick={onClose}>
      <div className="ps-card" onClick={(e) => e.stopPropagation()}>
        {/* ---------- 头部（固定） ---------- */}
        <div className="ps-header">
          <div className="ps-header-main">
            <div className="ps-title">路径设置</div>
            <div className="ps-sub">
              <span className="chip">{roots.length} 条</span>
              <span className="chip chip-accent">已启用 {enabledCount}</span>
              {unscannedCount > 0 && <span className="chip chip-warn">未扫描 {unscannedCount}</span>}
              <span className="chip">已索引 {indexedTotal} 项</span>
            </div>
          </div>
          <div className="ps-header-actions">
            <button
              className="btn btn-sm"
              onClick={() => {
                setAddOpen((v) => !v);
                setView('list');
              }}
            >
              <Plus size={12} /> 添加路径
            </button>
            <button className="btn btn-sm" onClick={handleScanAll} disabled={busy}>
              <RefreshCw size={12} /> 扫描全部
            </button>
            <button className="ps-icon-btn" onClick={onClose} title="关闭">
              <X size={13} />
            </button>
          </div>
        </div>

        {/* ---------- 添加路径（展开时占一条，不埋到列表底部） ---------- */}
        {addOpen && (
          <div className="ps-addbar">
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
        )}

        {/* ---------- 工具条（固定） ---------- */}
        {view === 'list' && (
          <div className="ps-toolbar">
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
            <div className="ps-batch">
              <span className="ps-batch-label">批量（当前 {visibleRoots.length} 条）</span>
              <button
                className="ps-chip-btn"
                disabled={busy || visibleRoots.length === 0}
                onClick={() => patchMany(visibleRoots, { enabled: true })}
              >
                全部启用
              </button>
              <button
                className="ps-chip-btn"
                disabled={busy || visibleRoots.length === 0}
                onClick={() => patchMany(visibleRoots, { enabled: false })}
              >
                全部停用
              </button>
              <button
                className="ps-chip-btn"
                disabled={busy || visibleRoots.length === 0}
                onClick={() => patchMany(visibleRoots, { recursive: true })}
              >
                全部含子目录
              </button>
              <button
                className="ps-chip-btn"
                disabled={busy || visibleRoots.length === 0}
                onClick={() => patchMany(visibleRoots, { recursive: false })}
              >
                全部仅本层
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
            /* ---- 主视图：路径列表 ---- */
            <div className="ps-list">
              {roots.length === 0 && (
                <div className="ps-empty">
                  还没有配置路径。点右上角「添加路径」，或直接粘贴一个目录进去。
                </div>
              )}

              {roots.length > 0 && visibleRoots.length === 0 && (
                <div className="ps-empty">没有符合当前筛选条件的路径。</div>
              )}

              {groups.map(([key, items]) => {
                const isCollapsed = !!collapsed[key];
                const groupEnabled = items.filter((r) => r.enabled).length;
                return (
                  <section key={key} className="ps-group">
                    <div className="ps-group-head" onClick={() => toggleGroup(key)}>
                      <span className="ps-chevron">{isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</span>
                      <span className="ps-group-path" title={key}>
                        {key}
                      </span>
                      <span className="ps-group-count">
                        {items.length} 条 · 已启用 {groupEnabled}
                      </span>
                      <span className="ps-group-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          className="ps-chip-btn"
                          disabled={busy}
                          onClick={() =>
                            patchMany(
                              items.filter((r) => !r.enabled),
                              { enabled: true },
                            )
                          }
                        >
                          启用
                        </button>
                        <button
                          className="ps-chip-btn"
                          disabled={busy}
                          onClick={() =>
                            patchMany(
                              items.filter((r) => r.enabled),
                              { enabled: false },
                            )
                          }
                        >
                          停用
                        </button>
                      </span>
                    </div>

                    {!isCollapsed && (
                      <div className="ps-group-body">
                        {items.map((r) => {
                          const st = stats[r.id];
                          const kinds = st
                            ? st.by_kind.filter((k) => k.count > 0).slice(0, 3)
                            : [];
                          const rowOpen = menuFor === r.id;
                          const rowConfirm = confirmRemove === r.id;
                          return (
                            <div key={r.id} className={`ps-row${r.enabled ? '' : ' off'}`}>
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

                              <div className="ps-row-main" title={`${r.path}\n上次扫描：${
                                r.last_scanned_at ? new Date(r.last_scanned_at).toLocaleString() : '未扫描'
                              }`}>
                                <div className="ps-row-name">
                                  {r.label || baseName(r.path)}
                                  {r.label && r.label !== baseName(r.path) && (
                                    <span className="ps-row-path-tail">{baseName(r.path)}</span>
                                  )}
                                </div>
                                <div className="ps-row-meta">
                                  {st ? (
                                    <>
                                      已索引 {st.total} 项
                                      {kinds.length > 0 && (
                                        <span className="ps-row-kinds">
                                          {kinds.map((k) => `${KIND_LABEL[k.media_kind] || k.media_kind} ${k.count}`).join(' / ')}
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    <span className="ps-row-kinds">统计读取中…</span>
                                  )}
                                  {!r.last_scanned_at && <span className="ps-warn-chip">未扫描</span>}
                                </div>
                              </div>

                              <button
                                className={`ps-toggle-chip${r.recursive ? ' on' : ''}`}
                                title={
                                  r.recursive
                                    ? '含子目录：扫描时会连子文件夹一起认（点一下改成仅本层）'
                                    : '仅本层：只认这个目录里的文件，不进子文件夹（点一下改成含子目录）'
                                }
                                onClick={() => handleToggle(r, { recursive: !r.recursive })}
                              >
                                {r.recursive ? '含子目录' : '仅本层'}
                              </button>

                              <div className="ps-row-actions">
                                <button
                                  className="ps-icon-btn"
                                  title="扫描这个路径"
                                  disabled={rowBusy !== null}
                                  onClick={() => handleScanRoot(r)}
                                >
                                  {rowBusy === r.id ? <RefreshCw size={12} className="ps-spin" /> : <RefreshCw size={12} />}
                                </button>
                                <button
                                  className="ps-icon-btn"
                                  title="看看里面有什么"
                                  onClick={() => openBrowse(r.path, r.recursive)}
                                >
                                  <Search size={12} />
                                </button>
                                <button
                                  className="ps-icon-btn"
                                  title="更多"
                                  onClick={() => {
                                    setConfirmRemove(null);
                                    setMenuFor(rowOpen ? null : r.id);
                                  }}
                                >
                                  <MoreHorizontal size={12} />
                                </button>
                              </div>

                              {rowOpen && (
                                <div className="ps-row-expand">
                                  <button
                                    className="ps-menu-item"
                                    onClick={() => {
                                      setMenuFor(null);
                                      handleScanRoot(r);
                                    }}
                                  >
                                    <RefreshCw size={11} /> 扫描这个路径
                                  </button>
                                  <button
                                    className="ps-menu-item"
                                    onClick={() => {
                                      setMenuFor(null);
                                      openBrowse(r.path, r.recursive);
                                    }}
                                  >
                                    <Search size={11} /> 看看里面有什么
                                  </button>
                                  <button
                                    className="ps-menu-item"
                                    onClick={() => {
                                      setMenuFor(null);
                                      setConfirmRemove(r.id);
                                    }}
                                  >
                                    <Trash2 size={11} /> 移除路径
                                  </button>
                                </div>
                              )}

                              {rowConfirm && (
                                <div className="ps-row-expand ps-confirm">
                                  <span className="ps-confirm-text">
                                    移除「{r.label || baseName(r.path)}」？只移除这条路径设置，库里已索引的素材不会动。
                                  </span>
                                  <button className="btn btn-danger btn-sm" onClick={() => handleRemove(r)}>
                                    确认移除
                                  </button>
                                  <button className="btn btn-sm" onClick={() => setConfirmRemove(null)}>
                                    取消
                                  </button>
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
