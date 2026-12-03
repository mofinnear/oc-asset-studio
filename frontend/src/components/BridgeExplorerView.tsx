import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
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

interface Props {
  lang: Lang;
  onRefreshLibrary: () => void;
  onNotify: (msg: string) => void;
}

const PINNED_DEFAULTS = [
  { name: '壁纸归集总库', path: '/Volumes/JD_SSD/00_Agents/Antigravity/输出/2026-12-03-codex-wallpaper-session-archive' },
  { name: 'Antigravity 输出', path: '/Volumes/JD_SSD/00_Agents/Antigravity/输出' },
  { name: 'x-wallpaper-studio', path: '/Volumes/JD_SSD/00_Agents/Antigravity/工作区/x-wallpaper-studio' },
];

function formatBytes(bytes: number): string {
  if (bytes === 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const BridgeExplorerView: React.FC<Props> = ({ lang, onRefreshLibrary, onNotify }) => {
  const [roots, setRoots] = useState<{ name: string; path: string; kind: string }[]>([]);
  const [currentPath, setCurrentPath] = useState<string>('');
  const [pathInput, setPathInput] = useState<string>('');
  const [editingPath, setEditingPath] = useState(false);

  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number>(-1);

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

  const [selected, setSelected] = useState<FsEntry | null>(null);
  const [textPreview, setTextPreview] = useState<string>('');
  const [tagDraft, setTagDraft] = useState<string>('');

  const handleAnnotate = async (patch: {
    rating?: number;
    status?: string;
    add_tag?: string;
    remove_tag?: string;
  }) => {
    if (!selected) return;
    try {
      await api.annotateFs({ path: selected.path, ...patch, sync_manifest: hasManifest });
      const res = await api.browseFs(currentPath);
      setFiles(res.files);
      const updated = res.files.find((f) => f.path === selected.path) || selected;
      setSelected(updated);
      onRefreshLibrary();
      onNotify(hasManifest ? '已保存并同步 .studio-index.md' : '已保存标记（原文件名未改动）');
    } catch (e: any) {
      onNotify(`保存失败: ${e.message}`);
    }
  };

  const handleStageDeleteSelected = async () => {
    if (!selected) return;
    const reason = window.prompt(
      `将「${selected.name}」通过 safe-rm 安全移入 99_待删除（绝不真删，随时可一键还原）。请输入原因：`,
      'Bridge 浏览筛选移入待删'
    );
    if (!reason) return;
    try {
      await api.stageDeleteFs(selected.path, reason);
      onNotify(`已安全移入待删除区：${selected.name}`);
      onRefreshLibrary();
      navigateTo(currentPath, false);
    } catch (e: any) {
      onNotify(`移入待删失败: ${e.message}`);
    }
  };

  const navigateTo = async (targetPath: string, pushHistory = true) => {
    setLoading(true);
    try {
      const res = await api.browseFs(targetPath);
      setCurrentPath(res.current_path);
      setPathInput(res.current_path);
      setBreadcrumbs(res.breadcrumbs);
      setParentPath(res.parent_path);
      setHasManifest(res.has_manifest);
      setFolders(res.folders);
      setFiles(res.files);
      setSelected(res.files[0] ?? null);
      if (pushHistory) {
        const nextHist = history.slice(0, histIdx + 1);
        nextHist.push(res.current_path);
        setHistory(nextHist);
        setHistIdx(nextHist.length - 1);
      }
    } catch (e: any) {
      onNotify(`无法打开目录: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.getFsRoots().then((r) => {
      setRoots(r);
      const start =
        PINNED_DEFAULTS[0]?.path ||
        r.find((x) => x.kind === 'volume')?.path ||
        r[0]?.path;
      if (start) {
        navigateTo(start).catch(() => {
          if (r[0]?.path) navigateTo(r[0].path);
        });
      }
    });
  }, []);

  useEffect(() => {
    setTextPreview('');
    if (
      selected &&
      selected.media_kind === 'document' &&
      ['md', 'txt', 'json', 'yaml', 'yml', 'csv'].includes(selected.ext)
    ) {
      fetch(selected.raw_url)
        .then((r) => r.text())
        .then((txt) => setTextPreview(txt.slice(0, 8000)))
        .catch(() => {});
    }
  }, [selected?.path]);

  const handleBack = () => {
    if (histIdx > 0) {
      const ni = histIdx - 1;
      setHistIdx(ni);
      navigateTo(history[ni], false);
    }
  };

  const handleForward = () => {
    if (histIdx < history.length - 1) {
      const ni = histIdx + 1;
      setHistIdx(ni);
      navigateTo(history[ni], false);
    }
  };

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
    if (textPreview) {
      return (
        <pre
          className="mono"
          style={{
            width: '100%',
            height: '100%',
            overflow: 'auto',
            margin: 0,
            padding: 14,
            background: 'var(--surface)',
            borderRadius: 8,
            whiteSpace: 'pre-wrap',
            lineHeight: 1.55,
          }}
        >
          {textPreview}
        </pre>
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

  return (
    <div className="dam-layout">
      {showLeft && (
        <aside className="dam-sidebar">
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
        <div className="dam-toolbar" style={{ justifyContent: 'space-between', padding: '7px 12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
            <button className="icon-btn" onClick={() => setShowLeft((v) => !v)}>
              {showLeft ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
            </button>
            <button className="icon-btn" onClick={handleBack} disabled={histIdx <= 0}>
              <ArrowLeft size={14} />
            </button>
            <button className="icon-btn" onClick={handleForward} disabled={histIdx >= history.length - 1}>
              <ArrowRight size={14} />
            </button>
            <button className="icon-btn" onClick={() => parentPath && navigateTo(parentPath)} disabled={!parentPath}>
              <ArrowUp size={14} />
            </button>

            {editingPath ? (
              <input
                className="input mono"
                style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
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
                onClick={() => setEditingPath(true)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 2,
                  overflowX: 'auto',
                  padding: '4px 8px',
                  borderRadius: 7,
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  cursor: 'text',
                }}
                title="点击可直接输入任意路径"
              >
                {breadcrumbs.map(([label, full], i) => (
                  <React.Fragment key={full}>
                    {i > 0 && <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>/</span>}
                    <button
                      style={{
                        background: 'none',
                        border: 'none',
                        color: i === breadcrumbs.length - 1 ? 'var(--text)' : 'var(--text-muted)',
                        fontSize: 12,
                        padding: '1px 4px',
                        borderRadius: 4,
                        whiteSpace: 'nowrap',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        navigateTo(full);
                      }}
                    >
                      {label === '/' ? 'Root' : label}
                    </button>
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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

            <div className="segmented">
              <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => setViewMode('grid')} title={t(lang, 'view_grid')}>
                <Grid size={13} />
              </button>
              <button className={viewMode === 'masonry' ? 'active' : ''} onClick={() => setViewMode('masonry')} title={t(lang, 'view_masonry')}>
                <LayoutGrid size={13} />
              </button>
              <button className={viewMode === 'filmstrip' ? 'active' : ''} onClick={() => setViewMode('filmstrip')} title={t(lang, 'view_filmstrip')}>
                <Film size={13} />
              </button>
              <button className={viewMode === 'list' ? 'active' : ''} onClick={() => setViewMode('list')} title={t(lang, 'view_list')}>
                <List size={13} />
              </button>
            </div>

            {(viewMode === 'grid' || viewMode === 'masonry') && (
              <input
                type="range"
                min={140}
                max={320}
                value={tileSize}
                onChange={(e) => setTileSize(Number(e.target.value))}
                style={{ width: 64, accentColor: 'var(--accent)' }}
              />
            )}

            <button className="icon-btn" onClick={() => setShowRight((v) => !v)}>
              {showRight ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
            </button>
          </div>
        </div>

        {viewMode === 'filmstrip' ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, background: '#07080b', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, overflow: 'hidden' }}>
              {selected ? renderLargePreview(selected) : <div style={{ color: 'var(--text-dim)' }}>{t(lang, 'empty_dir')}</div>}
            </div>
            <div style={{ height: 140, borderTop: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, padding: 10, overflowX: 'auto', alignItems: 'center' }}>
              {folders.map((f) => (
                <div
                  key={f.path}
                  onDoubleClick={() => navigateTo(f.path)}
                  style={{ width: 112, height: 112, flexShrink: 0, borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 6, cursor: 'pointer' }}
                >
                  <Folder size={30} color="var(--accent)" />
                  <div className="dam-tile-name" style={{ width: '100%', textAlign: 'center', fontSize: 11 }}>{f.name}</div>
                </div>
              ))}
              {files.map((f) => (
                <div
                  key={f.path}
                  onClick={() => setSelected(f)}
                  onDoubleClick={() => api.openFsFile(f.path)}
                  style={{
                    width: 140,
                    height: 112,
                    flexShrink: 0,
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: '#08090d',
                    border: selected?.path === f.path ? '2px solid var(--accent)' : '1px solid var(--border)',
                    display: 'flex',
                    flexDirection: 'column',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                    {f.thumb_url ? (
                      <img src={f.thumb_url} alt={f.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} loading="lazy" />
                    ) : (
                      renderMediaIcon(f, 28)
                    )}
                  </div>
                  <div className="dam-tile-name" style={{ padding: '3px 6px', fontSize: 10.5, background: 'var(--surface-2)' }}>{f.name}</div>
                </div>
              ))}
            </div>
          </div>
        ) : viewMode === 'list' ? (
          <div className="dam-canvas" style={{ padding: 0 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                  <th style={{ padding: '8px 14px' }}>{t(lang, 'col_name')}</th>
                  <th style={{ padding: '8px 10px', width: 90 }}>{t(lang, 'col_type')}</th>
                  <th style={{ padding: '8px 10px', width: 90 }}>{t(lang, 'col_size')}</th>
                  <th style={{ padding: '8px 10px', width: 135 }}>{t(lang, 'col_modified')}</th>
                  <th style={{ padding: '8px 10px', width: 85 }}>{t(lang, 'col_rating')}</th>
                  <th style={{ padding: '8px 10px' }}>{t(lang, 'col_tags')}</th>
                </tr>
              </thead>
              <tbody>
                {folders.map((f) => (
                  <tr key={f.path} onDoubleClick={() => navigateTo(f.path)} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)', cursor: 'pointer' }}>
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
                {files.map((f) => (
                  <tr
                    key={f.path}
                    onClick={() => setSelected(f)}
                    onDoubleClick={() => api.openFsFile(f.path)}
                    style={{
                      borderBottom: '1px solid rgba(255,255,255,0.04)',
                      background: selected?.path === f.path ? 'rgba(103,232,249,0.09)' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <td style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
                      {f.thumb_url ? (
                        <img src={f.thumb_url} style={{ width: 28, height: 20, objectFit: 'cover', borderRadius: 3 }} loading="lazy" />
                      ) : (
                        renderMediaIcon(f, 15)
                      )}
                      <span>{f.name}</span>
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
          <div className="dam-canvas">
            <div style={{ fontSize: 11.5, color: 'var(--text-dim)', marginBottom: 10 }}>
              {loading ? '读取中...' : `${folders.length} ${t(lang, 'folders_count')} · ${files.length} ${t(lang, 'files_count')}`}
              {hasManifest && ' · ✓ 已含 .studio-index.md'}
            </div>

            {folders.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(150, tileSize - 20)}px, 1fr))`, gap: 10, marginBottom: 16 }}>
                {folders.map((f) => (
                  <div
                    key={f.path}
                    onClick={() => navigateTo(f.path)}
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

            <div
              className={viewMode === 'masonry' ? 'dam-masonry' : 'dam-grid'}
              style={
                viewMode === 'masonry'
                  ? { columnCount: Math.max(2, Math.floor(1100 / tileSize)) }
                  : { gridTemplateColumns: `repeat(auto-fill, minmax(${tileSize}px, 1fr))` }
              }
            >
              {files.map((f) => (
                <div
                  key={f.path}
                  className={`dam-tile ${selected?.path === f.path ? 'active' : ''}`}
                  onClick={() => setSelected(f)}
                  onDoubleClick={() => api.openFsFile(f.path)}
                >
                  <div className="dam-tile-media" style={!f.thumb_url ? { height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center' } : undefined}>
                    {f.thumb_url ? (
                      <img src={f.thumb_url} alt={f.name} loading="lazy" />
                    ) : (
                      renderMediaIcon(f, 34)
                    )}
                    {f.status === 'final' && (
                      <div className="dam-tile-top-right">
                        <span className="dam-pill final">定稿</span>
                      </div>
                    )}
                  </div>
                  <div className="dam-tile-footer">
                    <div className="dam-tile-name" title={f.name}>{f.name}</div>
                    <div className="dam-tile-sub">
                      <span>{f.ext.toUpperCase() || f.media_kind}</span>
                      <span>{formatBytes(f.size)}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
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
                  title="安全移入 99_待删除（绝不真删）"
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
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div className="segmented">
                    {(['draft', 'candidate', 'final'] as const).map((st) => (
                      <button
                        key={st}
                        className={(selected.status || 'draft') === st ? 'active' : ''}
                        onClick={() => handleAnnotate({ status: st })}
                      >
                        {st === 'final' ? '定稿' : st === 'candidate' ? '候选' : '草稿'}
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
    </div>
  );
};
