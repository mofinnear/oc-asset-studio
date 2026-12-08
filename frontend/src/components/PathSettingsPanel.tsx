import React, { useCallback, useEffect, useState } from 'react';
import { FolderOpen, FolderTree, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { api, type FsEntry } from '../api';
import type { ScanRoot, ScanRootStats } from '../types';

/**
 * v1.10 路径设置面板。
 *
 * 业主要做的事：选几个路径 → 让程序去认这些路径里的文件夹、子文件夹里的图和其他文件，
 * 并且能选「要不要穿透子文件夹」。
 *
 * 这里只做三件事，都摆在一个面板里：
 *   1) 增删扫描路径（每个路径一个「启用」开关、一个「穿透子文件夹」开关）
 *   2) 看这个路径下面已经索引了多少素材、都是些什么类型
 *   3) 用文件浏览把路径里的文件夹、子文件夹和文件列出来（认路径用）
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

const BACKDROP: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1300,
  background: 'rgba(5, 7, 12, 0.72)',
  backdropFilter: 'blur(6px)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

const CARD: React.CSSProperties = {
  width: '100%',
  maxWidth: 880,
  maxHeight: '88vh',
  borderRadius: 14,
  border: '1px solid rgba(255,255,255,0.14)',
  background: '#161923',
  color: '#e2e8f0',
  boxShadow: '0 24px 64px rgba(0,0,0,0.75)',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  overflow: 'hidden',
};

export const PathSettingsPanel: React.FC<PathSettingsPanelProps> = ({ onClose, onNotify, onChanged }) => {
  const [roots, setRoots] = useState<ScanRoot[]>([]);
  const [stats, setStats] = useState<Record<number, ScanRootStats>>({});
  const [newPath, setNewPath] = useState('');
  const [newRecursive, setNewRecursive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [browse, setBrowse] = useState<BrowseState | null>(null);
  const [browsePath, setBrowsePath] = useState<string>('/');
  const [browseLoading, setBrowseLoading] = useState(false);
  // v1.10：浏览预览时要不要穿透子文件夹（跟扫描时的「穿透」开关是两件事）
  const [browseRecursive, setBrowseRecursive] = useState(false);

  const loadRoots = useCallback(async () => {
    try {
      const list = await api.getScanRoots();
      setRoots(list);
      // 逐个取统计：失败不影响其余行
      const entries = await Promise.all(
        list.map(async (r) => {
          try {
            const s = await api.getScanRootStats(r.id);
            return [r.id, s] as const;
          } catch {
            return null;
          }
        }),
      );
      const next: Record<number, ScanRootStats> = {};
      for (const e of entries) {
        if (e) next[e[0]] = e[1];
      }
      setStats(next);
    } catch (e: any) {
      onNotify(`读取扫描路径失败: ${e.message}`);
    }
  }, [onNotify]);

  useEffect(() => {
    loadRoots();
  }, [loadRoots]);

  const openBrowse = async (path: string, recursive?: boolean) => {
    const useRecursive = recursive === undefined ? browseRecursive : recursive;
    setBrowseLoading(true);
    try {
      const res = await api.browseFs(path, false, useRecursive);
      setBrowse(res);
      setBrowsePath(res.current_path);
      setBrowseRecursive(useRecursive);
    } catch (e: any) {
      onNotify(`读取目录失败: ${e.message}`);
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

  const handleToggle = async (root: ScanRoot, patch: { enabled?: boolean; recursive?: boolean }) => {
    try {
      await api.updateScanRoot(root.id, patch);
      await loadRoots();
    } catch (e: any) {
      onNotify(`修改路径设置失败: ${e.message}`);
    }
  };

  const handleRemove = async (root: ScanRoot) => {
    if (!window.confirm(`移除扫描路径「${root.label || root.path}」？\n只移除这条路径设置，库里已索引的素材不会动。`)) return;
    try {
      await api.deleteScanRoot(root.id);
      onNotify(`已移除路径：${root.path}`);
      await loadRoots();
      onChanged();
    } catch (e: any) {
      onNotify(`移除路径失败: ${e.message}`);
    }
  };

  const handleScanRoot = async (root: ScanRoot) => {
    setBusy(true);
    try {
      const s = await api.triggerScan(root.id);
      onNotify(`扫描完成：${s.scanned_files} 个文件，新增 ${s.new_assets} 个素材`);
      await loadRoots();
      onChanged();
    } catch (e: any) {
      onNotify(`扫描失败: ${e.message}`);
    } finally {
      setBusy(false);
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

  return (
    <div style={BACKDROP} onClick={onClose}>
      <div style={CARD} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
          <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: '#fff' }}>
            路径设置 · 选择要认的路径、要不要穿透子文件夹
          </h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 15 }}
          >
            ✕
          </button>
        </div>

        <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14, paddingRight: 4 }}>
          {/* ---- 已配置的路径 ---- */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: '#cbd5e1' }}>
                已配置的路径（{roots.length}）
              </div>
              <button className="btn btn-sm" onClick={handleScanAll} disabled={busy}>
                <RefreshCw size={12} /> 扫描全部
              </button>
            </div>

            {roots.length === 0 && (
              <div style={{ fontSize: 12, color: '#94a3b8', padding: '8px 0' }}>
                还没有配置路径。下面添加一个。
              </div>
            )}

            {roots.map((r) => {
              const st = stats[r.id];
              return (
                <div
                  key={r.id}
                  style={{
                    border: '1px solid rgba(255,255,255,0.1)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    background: r.enabled ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.01)',
                    opacity: r.enabled ? 1 : 0.6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <FolderOpen size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, color: '#e2e8f0', wordBreak: 'break-all' }}>
                        {r.label || r.path}
                      </div>
                      <div style={{ fontSize: 11, color: '#94a3b8', wordBreak: 'break-all' }}>{r.path}</div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={(e) => handleToggle(r, { enabled: e.target.checked })}
                      />
                      启用
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={r.recursive}
                        onChange={(e) => handleToggle(r, { recursive: e.target.checked })}
                      />
                      穿透子文件夹
                    </label>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      {r.recursive ? '会看到所有子文件夹里的文件' : '只看这一层，不进子文件夹'}
                    </span>
                  </div>

                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                    已索引 {st ? st.total : '…'} 项
                    {st && st.by_kind.length > 0 && (
                      <>
                        {' · '}
                        {st.by_kind.map((k) => `${KIND_LABEL[k.media_kind] || k.media_kind} ${k.count}`).join(' / ')}
                      </>
                    )}
                    {r.last_scanned_at && <span> · 上次扫描 {new Date(r.last_scanned_at).toLocaleString()}</span>}
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn btn-sm" onClick={() => handleScanRoot(r)} disabled={busy}>
                      <RefreshCw size={12} /> 扫描这个路径
                    </button>
                    <button className="btn btn-sm" onClick={() => openBrowse(r.path, r.recursive)}>
                      <Search size={12} /> 看看里面有什么
                    </button>
                    <button className="btn btn-sm" onClick={() => handleRemove(r)}>
                      <Trash2 size={12} /> 移除
                    </button>
                  </div>
                </div>
              );
            })}
          </section>

          {/* ---- 添加新路径 ---- */}
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 12 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#cbd5e1' }}>添加路径</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ flex: '1 1 320px', minWidth: 220 }}
                placeholder="粘贴一个目录的绝对路径，例如 /Volumes/JD_SSD/10_代码/素材"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                <input
                  type="checkbox"
                  checked={newRecursive}
                  onChange={(e) => setNewRecursive(e.target.checked)}
                />
                穿透子文件夹
              </label>
              <button className="btn btn-primary btn-sm" onClick={handleAdd} disabled={busy}>
                添加
              </button>
              <button className="btn btn-sm" onClick={() => openBrowse(newPath.trim() || '/')}>
                <FolderTree size={12} /> 浏览选择
              </button>
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>
              「浏览选择」会打开文件夹导航，点文件夹进去、最后点「就选这个文件夹」。
            </div>
          </section>

          {/* ---- 文件夹识别预览 ---- */}
          {browse && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#cbd5e1' }}>路径里有什么</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <label
                    style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer', whiteSpace: 'nowrap' }}
                    title="勾上：连子文件夹里的内容一起列出来并统计"
                  >
                    <input
                      type="checkbox"
                      checked={browseRecursive}
                      onChange={(e) => openBrowse(browse.current_path, e.target.checked)}
                    />
                    穿透子文件夹看
                  </label>
                  <button
                    className="btn btn-sm"
                    disabled={!browse.parent_path}
                    onClick={() => browse.parent_path && openBrowse(browse.parent_path)}
                  >
                    上一级
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      setNewPath(browse.current_path);
                      onNotify(`已把「${browse.current_path}」填进上面的输入框，确认后点「添加」`);
                    }}
                  >
                    就选这个文件夹
                  </button>
                </div>
              </div>

              <div style={{ fontSize: 11, color: '#94a3b8', wordBreak: 'break-all' }}>{browse.current_path}</div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                  <div style={{ fontSize: 11.5, color: '#cbd5e1', marginBottom: 4 }}>
                    文件夹（{browse.folders.length}）
                  </div>
                  <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: 6 }}>
                    {browse.folders.length === 0 && <div style={{ fontSize: 11, color: '#64748b' }}>（没有子文件夹）</div>}
                    {browse.folders.map((f) => (
                      <div
                        key={f.path}
                        onClick={() => openBrowse(f.path)}
                        style={{
                          fontSize: 11.5, color: '#e2e8f0', cursor: 'pointer', padding: '2px 4px', borderRadius: 4,
                          wordBreak: 'break-all', display: 'flex', gap: 6, alignItems: 'center',
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        <FolderOpen size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        {f.name}
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                  <div style={{ fontSize: 11.5, color: '#cbd5e1', marginBottom: 4 }}>
                    这一层的文件（{browse.files.length}）
                    {Object.entries(browseKindCount(browse.files)).length > 0 && (
                      <span style={{ color: '#94a3b8' }}>
                        {' · '}
                        {Object.entries(browseKindCount(browse.files))
                          .map(([k, v]) => `${KIND_LABEL[k] || k} ${v}`)
                          .join(' / ')}
                      </span>
                    )}
                  </div>
                  <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: 6 }}>
                    {browse.files.length === 0 && <div style={{ fontSize: 11, color: '#64748b' }}>（这一层没有文件）</div>}
                    {browse.files.slice(0, 300).map((f) => (
                      <div key={f.path} style={{ fontSize: 11.5, color: '#cbd5e1', padding: '2px 4px', wordBreak: 'break-all' }}>
                        {f.name}
                        <span style={{ color: '#64748b', marginLeft: 6 }}>{KIND_LABEL[f.media_kind] || f.media_kind}</span>
                      </div>
                    ))}
                    {browse.files.length > 300 && (
                      <div style={{ fontSize: 11, color: '#64748b', padding: '2px 4px' }}>
                        只列出前 300 个，共 {browse.files.length} 个
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {browse.tree && (
                <div
                  style={{
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: 8,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                    连子文件夹一起看：{browse.tree.folder_count} 个文件夹 · {browse.tree.file_count} 个文件
                    {browse.tree.by_kind.length > 0 && (
                      <span style={{ color: '#94a3b8' }}>
                        {' · '}
                        {browse.tree.by_kind.map(([k, v]) => `${KIND_LABEL[k] || k} ${v}`).join(' / ')}
                      </span>
                    )}
                  </div>
                  {browse.tree.truncated && (
                    <div style={{ fontSize: 11, color: '#fbbf24' }}>
                      目录太大或太深，只统计到第 {browse.tree.max_depth} 层，这个汇总不完整。
                    </div>
                  )}
                  <div
                    style={{
                      maxHeight: 180,
                      overflowY: 'auto',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: 8,
                      padding: 6,
                    }}
                  >
                    {browse.tree.folders.length === 0 && (
                      <div style={{ fontSize: 11, color: '#64748b' }}>（这个路径下面没有子文件夹）</div>
                    )}
                    {browse.tree.folders.map((f) => (
                      <div
                        key={f.path}
                        onClick={() => openBrowse(f.path, browseRecursive)}
                        style={{
                          fontSize: 11.5,
                          color: '#e2e8f0',
                          cursor: 'pointer',
                          padding: '2px 4px',
                          borderRadius: 4,
                          display: 'flex',
                          gap: 6,
                          alignItems: 'center',
                          marginLeft: (f.depth - 1) * 14,
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'rgba(255,255,255,0.06)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        <FolderOpen size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                        {f.name}
                        <span style={{ color: '#64748b' }}>（下面共 {f.file_count} 个文件）</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {browseLoading && <div style={{ fontSize: 11, color: '#94a3b8' }}>读取中…</div>}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
