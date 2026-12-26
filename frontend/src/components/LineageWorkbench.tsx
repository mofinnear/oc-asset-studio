import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns,
  Copy,
  FileText,
  FolderPlus,
  GitBranch,
  Image as ImageIcon,
  Link2,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../api';
import { notifyAssetsChanged } from '../dragdrop';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { ProcessAttachModal } from './ProcessAttachModal';
import type { AssetDetail, AssetItem, AssetTopicDetail, LineageGraph, TagItem } from '../types';

const COMPARE_STORAGE_KEY = 'studio.lineage.compareEnabled';

function readComparePref(): boolean {
  try {
    return localStorage.getItem(COMPARE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

const SafeAssetImage: React.FC<{
  asset: AssetItem;
  style: React.CSSProperties;
}> = ({ asset, style }) => {
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    setFallback(false);
  }, [asset.id, asset.raw_url]);
  const src = fallback && asset.thumb_url ? asset.thumb_url : asset.raw_url;
  return (
    <>
      <img
        src={src}
        alt={asset.filename}
        style={style}
        onError={() => {
          if (!fallback && asset.thumb_url) setFallback(true);
        }}
      />
      {fallback && (
        <div
          style={{
            position: 'absolute',
            top: 44,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '3px 10px',
            borderRadius: 999,
            fontSize: 11,
            background: 'rgba(245, 158, 11, 0.22)',
            border: '1px solid rgba(251, 191, 36, 0.45)',
            color: '#fcd34d',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            zIndex: 5,
          }}
        >
          原图已移出原路径 · 当前显示缓存缩略图
        </div>
      )}
    </>
  );
};

interface Props {
  focusAssetId: number | null;
  initialCompareId?: number | null;
  navAssetIds?: number[];
  tags?: TagItem[];
  onRefreshTags?: () => void;
  returnLabel?: string;
  onBack?: () => void;
  onGoLibrary?: () => void;
  onSelectFocus: (id: number) => void;
  onNotify: (msg: string) => void;
}

export const LineageWorkbench: React.FC<Props> = ({
  focusAssetId,
  initialCompareId,
  navAssetIds,
  tags = [],
  onRefreshTags: _onRefreshTags,
  returnLabel,
  onBack,
  onGoLibrary,
  onSelectFocus,
  onNotify,
}) => {
  const [graph, setGraph] = useState<LineageGraph | null>(null);
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [assetTopics, setAssetTopics] = useState<AssetTopicDetail[]>([]);
  const loadSeqRef = useRef(0);

  const [leftId, setLeftId] = useState<number | null>(null);
  const [rightId, setRightId] = useState<number | null>(null);
  const [compareEnabled, setCompareEnabled] = useState<boolean>(() =>
    initialCompareId ? true : readComparePref()
  );
  const [compareMode, setCompareMode] = useState<'side' | 'curtain'>('side');
  const [curtainPct, setCurtainPct] = useState(50);

  const toggleCompareEnabled = (next: boolean) => {
    setCompareEnabled(next);
    try {
      localStorage.setItem(COMPARE_STORAGE_KEY, next ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  };

  useEffect(() => {
    if (initialCompareId) {
      setCompareEnabled(true);
    }
  }, [initialCompareId]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragging = useRef(false);
  const dragOrigin = useRef({ x: 0, y: 0 });

  const [newPrompt, setNewPrompt] = useState('');
  const [edgeTargetId, setEdgeTargetId] = useState('');
  const [edgeRel, setEdgeRel] = useState('evolved_from');
  const [edgeNote, setEdgeNote] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; asset: AssetItem } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem('studio.lineage.inspectorOpen');
      return v === null ? true : v === '1';
    } catch {
      return true;
    }
  });
  const [showAddLink, setShowAddLink] = useState(false);
  const [showAddPrompt, setShowAddPrompt] = useState(false);
  const [showVersionModal, setShowVersionModal] = useState(false);
  const [showAdvancedLineage, setShowAdvancedLineage] = useState(false);

  const toggleInspector = (next: boolean) => {
    setInspectorOpen(next);
    try {
      localStorage.setItem('studio.lineage.inspectorOpen', next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };

  const topicNavIds =
    assetTopics.length > 0 && assetTopics[0].entries.length > 1
      ? assetTopics[0].entries.map((e) => e.asset_id)
      : [];
  const navList =
    navAssetIds && navAssetIds.length > 1
      ? navAssetIds
      : topicNavIds.length > 1
        ? topicNavIds
        : graph?.nodes && graph.nodes.length > 1
          ? graph.nodes.map((n) => n.id)
          : [];
  const curNavIdx = focusAssetId !== null ? navList.indexOf(focusAssetId) : -1;
  const prevAssetId = curNavIdx > 0 ? navList[curNavIdx - 1] : null;
  const nextAssetId = curNavIdx >= 0 && curNavIdx < navList.length - 1 ? navList[curNavIdx + 1] : null;

  const goNav = (id: number | null) => {
    if (id === null) return;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    onSelectFocus(id);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showVersionModal || ctxMenu) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      if (e.key === 'Escape' && onBack) {
        e.preventDefault();
        onBack();
        return;
      }
      if (navList.length <= 1) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft' && prevAssetId !== null) {
        e.preventDefault();
        goNav(prevAssetId);
      } else if (e.key === 'ArrowRight' && nextAssetId !== null) {
        e.preventDefault();
        goNav(nextAssetId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prevAssetId, nextAssetId, navList.length, showVersionModal, ctxMenu, onBack]);

  useEffect(() => {
    const clearDrag = () => {
      dragging.current = false;
    };
    window.addEventListener('blur', clearDrag);
    window.addEventListener('mouseup', clearDrag);
    return () => {
      window.removeEventListener('blur', clearDrag);
      window.removeEventListener('mouseup', clearDrag);
    };
  }, []);

  const loadAll = async (id: number) => {
    const seq = ++loadSeqRef.current;
    try {
      const [g, d, topics] = await Promise.all([
        api.getLineage(id),
        api.getAssetDetail(id),
        api.getAssetTopics(id).catch(() => [] as AssetTopicDetail[]),
      ]);
      if (seq !== loadSeqRef.current) return;
      setGraph(g);
      setDetail(d);
      setAssetTopics(topics);
      setRightId(id);

      if (initialCompareId && initialCompareId !== id) {
        setLeftId(initialCompareId);
      } else if (d.parents.length > 0) {
        // Prefer evolved_from parent first, then ref_character
        const evo = d.parents.find((p) => p.relation_type === 'evolved_from') || d.parents[0];
        setLeftId(evo.asset.id);
      } else if (d.stack_siblings.length > 1) {
        const other = d.stack_siblings.find((s) => s.id !== id);
        setLeftId(other ? other.id : id);
      } else if (topics.length > 0 && topics[0].entries.length > 1) {
        const entries = topics[0].entries;
        const curIdx = entries.findIndex((e) => e.asset_id === id);
        const prevEntry = curIdx > 0 ? entries[curIdx - 1] : entries.find((e) => e.asset_id !== id);
        setLeftId(prevEntry ? prevEntry.asset_id : id);
      } else {
        setLeftId(id);
      }
    } catch (e: any) {
      if (seq !== loadSeqRef.current) return;
      onNotify(`加载演进树失败: ${e.message}`);
    }
  };

  useEffect(() => {
    if (focusAssetId) {
      loadAll(focusAssetId);
    }
  }, [focusAssetId]);

  const nodeMap = new Map<number, AssetItem>();
  for (const tp of assetTopics) {
    for (const ent of tp.entries) {
      if (!nodeMap.has(ent.asset_id)) {
        nodeMap.set(ent.asset_id, {
          id: ent.asset_id,
          sha256: ent.sha256 || '',
          primary_path: ent.primary_path || '',
          filename: ent.filename,
          folder_name: '',
          width: ent.width || 0,
          height: ent.height || 0,
          aspect_ratio: '',
          file_size: 0,
          media_kind: 'image',
          asset_type: 'wallpaper',
          style_line: '',
          engine: '',
          status: 'active',
          rating: 0,
          stack_key: '',
          version_num: ent.version_num,
          stack_count: tp.entries.length,
          iteration_note: ent.note || '',
          dominant_colors: [],
          thumb_url: ent.thumb_url,
          raw_url: ent.raw_url,
          alias_count: 1,
          has_prompt: false,
          characters: [],
          tags: [],
          ai_tags: [],
          collection_ids: [],
          created_at: ent.created_at || ent.added_at || '',
          reviewed: 0,
        });
      }
    }
  }
  if (graph) {
    for (const n of graph.nodes) nodeMap.set(n.id, n);
  }
  if (detail) {
    nodeMap.set(detail.asset.id, detail.asset);
    for (const s of detail.stack_siblings) nodeMap.set(s.id, s);
  }

  const leftAsset = leftId ? nodeMap.get(leftId) : null;
  const rightAsset = rightId ? nodeMap.get(rightId) : null;

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    setZoom((z) => Math.max(1, Math.min(6, Number((z + delta).toFixed(2)))));
  };

  const onMouseDown = (e: React.MouseEvent) => {
    // 仅允许鼠标左键拖拽，且右键菜单打开时忽略左键（防止取消菜单时误粘连拖拽）
    if (e.button !== 0 || ctxMenu) return;
    dragging.current = true;
    dragOrigin.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging.current) return;
    if (!(e.buttons & 1)) {
      dragging.current = false;
      return;
    }
    setPan({ x: e.clientX - dragOrigin.current.x, y: e.clientY - dragOrigin.current.y });
  };

  const onMouseUp = () => {
    dragging.current = false;
  };

  const openAssetContextMenu = (e: React.MouseEvent, asset: AssetItem | null | undefined) => {
    e.preventDefault();
    e.stopPropagation();
    dragging.current = false;
    if (!asset) return;
    setCtxMenu({ x: e.clientX, y: e.clientY, asset });
  };

  const buildContextMenuItems = (asset: AssetItem): ContextMenuItem[] => [
    {
      id: 'copy-image',
      label: '复制图片',
      icon: '🖼️',
      onClick: async () => {
        try {
          await api.copyAssetImage(asset.id);
          onNotify('已复制图片到剪贴板，可直接粘贴');
        } catch (err: any) {
          onNotify(`复制图片失败: ${err.message}`);
        }
      },
    },
    {
      id: 'copy-path',
      label: '复制地址',
      icon: '📋',
      onClick: () => {
        navigator.clipboard?.writeText(asset.primary_path);
        onNotify('已复制文件地址');
      },
    },
    {
      id: 'reveal',
      label: '在访达中显示',
      icon: '📂',
      onClick: async () => {
        try {
          await api.revealInFinder(asset.id);
        } catch (err: any) {
          onNotify(`打开访达失败: ${err.message}`);
        }
      },
    },
    {
      id: 'duplicate',
      label: '创建副本（同目录）',
      icon: '📄',
      dividerBefore: true,
      onClick: async () => {
        try {
          const res = await api.duplicateFs(asset.primary_path);
          notifyAssetsChanged();
          onNotify(`已创建副本：${res.new_name}`);
        } catch (err: any) {
          onNotify(`复制副本失败: ${err.message}`);
        }
      },
    },
    {
      id: 'rename',
      label: '重命名文件…',
      icon: '✏️',
      onClick: async () => {
        const nextName = window.prompt('输入新文件名（含扩展名）：', asset.filename);
        if (!nextName || !nextName.trim() || nextName.trim() === asset.filename) return;
        try {
          const res = await api.renameFs(asset.primary_path, nextName.trim());
          notifyAssetsChanged();
          onNotify(`已重命名为 ${res.new_name}`);
          if (focusAssetId) loadAll(focusAssetId);
        } catch (err: any) {
          onNotify(`重命名失败: ${err.message}`);
        }
      },
    },
    {
      id: 'toggle-compare',
      label: compareEnabled ? '切回单图预览' : '开启并排同步缩放对比',
      icon: compareEnabled ? '🖼️' : '⚖️',
      dividerBefore: true,
      onClick: () => {
        if (compareEnabled) {
          toggleCompareEnabled(false);
        } else {
          toggleCompareEnabled(true);
          setCompareMode('side');
        }
      },
    },
    {
      id: 'reset-view',
      label: '重置缩放与位置',
      icon: '🔄',
      onClick: resetView,
    },
    {
      id: 'safe-remove',
      label: '移入待删除区（safe-rm）',
      icon: '🗑️',
      danger: true,
      dividerBefore: true,
      onClick: async () => {
        if (!window.confirm(`确认将「${asset.filename}」移入待删除区？可在待删除区随时还原。`)) return;
        try {
          await api.safeRemoveAsset(asset.id, '单图预览右键移入待删除区');
          notifyAssetsChanged();
          onNotify(`已移入待删除区：${asset.filename}`);
          if (onBack) onBack();
        } catch (err: any) {
          onNotify(`移入待删除区失败: ${err.message}`);
        }
      },
    },
  ];

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const copyCodexHandoff = () => {
    if (!detail) return;
    const refs = detail.parents
      .filter((p) => p.relation_type === 'ref_character')
      .map((p) => p.asset.primary_path);
    const latestPrompt = detail.prompts[0]?.prompt_text || '（待补充本轮生图 Prompt）';
    const block = [
      `### Codex 续写参考上下文`,
      `- 当前版本图：\`${detail.asset.primary_path}\``,
      refs.length > 0 ? `- 角色定妆参考图：${refs.map((r) => `\`${r}\``).join(', ')}` : `- 角色定妆参考图：（请附对应主角定妆表 PNG）`,
      `- 演进组：\`${detail.asset.stack_key || '未分组'}\` (当前 V${detail.asset.version_num})`,
      `- 迭代目标：基于上一版保留构图与角色特征，优化细节`,
      ``,
      `#### 上一版 Prompt`,
      '```text',
      latestPrompt,
      '```',
    ].join('\n');
    navigator.clipboard.writeText(block);
    onNotify('已复制 Codex 续写指令（含参考图路径与 Prompt）');
  };

  const handleAddPrompt = async () => {
    if (!focusAssetId || !newPrompt.trim()) return;
    try {
      const d = await api.addPrompt(focusAssetId, { prompt_text: newPrompt.trim() });
      setDetail(d);
      setNewPrompt('');
      onNotify('Prompt 已保存');
    } catch (e: any) {
      onNotify(`保存失败: ${e.message}`);
    }
  };

  const handleAddEdge = async () => {
    if (!focusAssetId || !edgeTargetId.trim()) return;
    const pid = Number(edgeTargetId.trim());
    if (Number.isNaN(pid)) return;
    try {
      await api.addLineage({
        parent_asset_id: pid,
        child_asset_id: focusAssetId,
        relation_type: edgeRel,
        note: edgeNote.trim(),
      });
      setEdgeTargetId('');
      setEdgeNote('');
      onNotify('已添加血缘连线');
      loadAll(focusAssetId);
    } catch (e: any) {
      onNotify(`添加失败: ${e.message}`);
    }
  };

  const handleDeleteEdge = async (edgeId: number) => {
    if (!focusAssetId) return;
    try {
      await api.deleteLineage(edgeId);
      onNotify('已移除血缘连线');
      loadAll(focusAssetId);
    } catch (e: any) {
      onNotify(`删除失败: ${e.message}`);
    }
  };

  if (!focusAssetId || !detail) {
    return (
      <div className="scroll-area" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
        <div className="empty-onboarding">
          <div className="empty-onboarding-icon"><GitBranch size={28} /></div>
          <div className="empty-onboarding-title">选择一个素材开始对比</div>
          <div className="empty-onboarding-desc">
            请先从「素材库」或「角色图鉴」选择一张定妆表或壁纸，再从详情里的演进按钮进入对比台。
          </div>
          <div className="empty-onboarding-actions">
            {onGoLibrary && (
              <button className="btn btn-primary btn-sm" onClick={onGoLibrary}>
                去素材库选择素材
              </button>
            )}
            {onBack && (
              <button className="btn btn-sm" onClick={onBack}>
                <ArrowLeft size={13} /> {returnLabel || '返回上一页'}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const imgTransform = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    transformOrigin: 'center center',
    maxWidth: '100%',
    maxHeight: '100%',
    objectFit: 'contain' as const,
    transition: dragging.current ? 'none' : 'transform 0.05s linear',
    pointerEvents: 'none' as const,
  };

  return (
    <div className="workbench-layout">
      <div className="workbench-main">
        {/* Compare Viewport (full height without top lineage strip) */}
        <div className="compare-stage">
          <div className="compare-toolbar">
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              {onBack && (
                <button
                  className="btn btn-sm"
                  style={{ borderColor: 'rgba(103, 232, 249, 0.45)', color: 'var(--accent)' }}
                  onClick={onBack}
                >
                  <ArrowLeft size={13} /> {returnLabel || '返回上一页'}
                </button>
              )}
              {navList.length > 1 && curNavIdx >= 0 && (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <button
                    className="btn btn-sm"
                    disabled={prevAssetId === null}
                    onClick={() => goNav(prevAssetId)}
                    title="上一张图片（←）"
                    aria-label="上一张图片"
                    style={{ padding: '4px 7px' }}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)', minWidth: 44, textAlign: 'center' }}>
                    {curNavIdx + 1} / {navList.length}
                  </span>
                  <button
                    className="btn btn-sm"
                    disabled={nextAssetId === null}
                    onClick={() => goNav(nextAssetId)}
                    title="下一张图片（→）"
                    aria-label="下一张图片"
                    style={{ padding: '4px 7px' }}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
              <button
                className={`btn btn-sm ${!compareEnabled ? 'btn-primary' : ''}`}
                onClick={() => toggleCompareEnabled(false)}
                title="只看当前大图，关闭双图对比"
              >
                <ImageIcon size={13} /> 单图预览
              </button>
              <button
                className={`btn btn-sm ${compareEnabled && compareMode === 'side' ? 'btn-primary' : ''}`}
                onClick={() => {
                  toggleCompareEnabled(true);
                  setCompareMode('side');
                }}
                title="左右并排同步放大对比两版差异"
              >
                <Columns size={13} /> 并排同步缩放
              </button>
              <button
                className={`btn btn-sm ${compareEnabled && compareMode === 'curtain' ? 'btn-primary' : ''}`}
                onClick={() => {
                  toggleCompareEnabled(true);
                  setCompareMode('curtain');
                }}
                title="叠图左右拉滑块对比两版差异"
              >
                <SlidersHorizontal size={13} /> 卷帘滑块对比
              </button>
              {compareEnabled && (
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setLeftId(rightId);
                    setRightId(leftId);
                  }}
                >
                  <ArrowLeftRight size={13} /> 交换 A/B
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button className="btn btn-sm" onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}>
                <ZoomOut size={13} />
              </button>
              <span className="mono" style={{ minWidth: 44, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button className="btn btn-sm" onClick={() => setZoom((z) => Math.min(6, Number((z + 0.5).toFixed(2))))}>
                <ZoomIn size={13} />
              </button>
              <button className="btn btn-sm" onClick={resetView}>
                <RotateCcw size={13} /> 重置视角
              </button>
              <button
                className="btn btn-sm"
                onClick={() => toggleInspector(!inspectorOpen)}
                title={inspectorOpen ? '收起右侧信息栏' : '展开右侧信息栏'}
              >
                {inspectorOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
              </button>
            </div>
          </div>

          <div
            className="compare-canvas-wrap"
            onWheel={onWheel}
            onMouseDown={onMouseDown}
            onMouseMove={onMouseMove}
            onMouseUp={onMouseUp}
            onMouseLeave={onMouseUp}
          >
            {!compareEnabled ? (
              <div
                className="compare-cell"
                style={{ width: '100%', height: '100%' }}
                onContextMenu={(e) => openAssetContextMenu(e, rightAsset)}
              >
                {rightAsset && (
                  <>
                    <div className="compare-label">
                      <b style={{ color: 'var(--accent)' }}>单图预览</b> · {rightAsset.filename} (V{rightAsset.version_num})
                    </div>
                    <SafeAssetImage asset={rightAsset} style={imgTransform} />
                    {prevAssetId !== null && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          goNav(prevAssetId);
                        }}
                        title="上一张图片（←）"
                        aria-label="上一张图片"
                        style={{
                          position: 'absolute',
                          left: 14,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          zIndex: 8,
                          width: 38,
                          height: 38,
                          borderRadius: '50%',
                          border: '1px solid rgba(255,255,255,0.18)',
                          background: 'rgba(15, 18, 28, 0.72)',
                          backdropFilter: 'blur(8px)',
                          color: '#eef1f8',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <ChevronLeft size={20} />
                      </button>
                    )}
                    {nextAssetId !== null && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          goNav(nextAssetId);
                        }}
                        title="下一张图片（→）"
                        aria-label="下一张图片"
                        style={{
                          position: 'absolute',
                          right: 14,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          zIndex: 8,
                          width: 38,
                          height: 38,
                          borderRadius: '50%',
                          border: '1px solid rgba(255,255,255,0.18)',
                          background: 'rgba(15, 18, 28, 0.72)',
                          backdropFilter: 'blur(8px)',
                          color: '#eef1f8',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <ChevronRight size={20} />
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : compareMode === 'side' ? (
              <div className="side-by-side">
                <div className="compare-cell" onContextMenu={(e) => openAssetContextMenu(e, leftAsset)}>
                  {leftAsset && (
                    <>
                      <div className="compare-label">
                        <b style={{ color: 'var(--accent)' }}>A</b> · {leftAsset.filename} (V{leftAsset.version_num})
                      </div>
                      <SafeAssetImage asset={leftAsset} style={imgTransform} />
                    </>
                  )}
                </div>
                <div className="compare-cell" onContextMenu={(e) => openAssetContextMenu(e, rightAsset)}>
                  {rightAsset && (
                    <>
                      <div className="compare-label">
                        <b style={{ color: 'var(--accent-2)' }}>B</b> · {rightAsset.filename} (V{rightAsset.version_num})
                      </div>
                      <SafeAssetImage asset={rightAsset} style={imgTransform} />
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="curtain-stage" onContextMenu={(e) => openAssetContextMenu(e, rightAsset)}>
                {rightAsset && (
                  <div className="curtain-layer">
                    <SafeAssetImage asset={rightAsset} style={imgTransform} />
                  </div>
                )}
                {leftAsset && (
                  <div
                    className="curtain-layer"
                    style={{ clipPath: `inset(0 ${100 - curtainPct}% 0 0)` }}
                  >
                    <SafeAssetImage asset={leftAsset} style={imgTransform} />
                  </div>
                )}
                <div className="curtain-divider" style={{ left: `${curtainPct}%` }} />
                {leftAsset && (
                  <div className="compare-label" style={{ left: 12 }}>
                    <b style={{ color: 'var(--accent)' }}>左 A</b> · {leftAsset.filename}
                  </div>
                )}
                {rightAsset && (
                  <div className="compare-label" style={{ left: 'auto', right: 12 }}>
                    <b style={{ color: 'var(--accent-2)' }}>右 B</b> · {rightAsset.filename}
                  </div>
                )}
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={curtainPct}
                  onChange={(e) => setCurtainPct(Number(e.target.value))}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="curtain-range"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Right Inspector (collapsible, topics + unified tag-group focused) */}
      {inspectorOpen && (
      <aside className="inspector-pane">
        {/* 所属题材与 V1→Vn 演进模块 */}
        <div className="section-box" style={{ gap: 8 }}>
          <div className="section-label">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <BookOpen size={13} style={{ color: 'var(--accent)' }} />
              所属题材与演进（{assetTopics.length}）
            </span>
          </div>
          {assetTopics.length === 0 ? (
            <div style={{ fontSize: 11.5, color: 'var(--text-dim)', lineHeight: 1.5 }}>
              暂未归入题材（可在角色图鉴右侧「题材」面板归类，或由 AI 对话通过 oc-studio 归档）
            </div>
          ) : (
            assetTopics.map((topic) => (
              <div
                key={topic.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: 8,
                  borderRadius: 8,
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text)', lineHeight: 1.35 }}>
                      {topic.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
                      共 {topic.entries.length} 版演进记录
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ flexShrink: 0, padding: '3px 7px', fontSize: 11 }}
                    onClick={() => window.open(`/api/topics/${topic.id}/export-report`, '_blank', 'noopener')}
                    title="打开可打印/另存为 PDF 的 V1→Vn 原创证明报告"
                  >
                    <FileText size={11} /> 导出证明
                  </button>
                </div>

                {topic.description && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                      lineHeight: 1.45,
                      padding: '5px 7px',
                      borderRadius: 6,
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid rgba(255,255,255,0.05)',
                    }}
                  >
                    {topic.description}
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                    maxHeight: 340,
                    overflowY: 'auto',
                    paddingRight: 2,
                  }}
                >
                  {topic.entries.map((entry) => {
                    const isCurrent = entry.asset_id === detail.asset.id;
                    const isCompareLeft = compareEnabled && leftId === entry.asset_id && !isCurrent;
                    return (
                      <div
                        key={entry.asset_id}
                        onClick={() => {
                          if (!isCurrent) goNav(entry.asset_id);
                        }}
                        style={{
                          display: 'flex',
                          gap: 8,
                          padding: 6,
                          borderRadius: 6,
                          cursor: isCurrent ? 'default' : 'pointer',
                          border: `1px solid ${
                            isCurrent
                              ? 'var(--accent)'
                              : isCompareLeft
                                ? 'rgba(167, 139, 250, 0.7)'
                                : 'var(--border)'
                          }`,
                          background: isCurrent
                            ? 'rgba(103, 232, 249, 0.10)'
                            : isCompareLeft
                              ? 'rgba(167, 139, 250, 0.10)'
                              : 'rgba(255, 255, 255, 0.02)',
                        }}
                        title={isCurrent ? '当前正在查看的版本' : `点击切换到 V${entry.version_num}`}
                      >
                        <img
                          src={entry.thumb_url}
                          alt={entry.filename}
                          style={{
                            width: 46,
                            height: 36,
                            objectFit: 'cover',
                            borderRadius: 4,
                            flexShrink: 0,
                            background: '#0b0e14',
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: isCurrent ? 'var(--accent)' : 'rgba(103, 232, 249, 0.16)',
                                color: isCurrent ? '#071018' : 'var(--accent)',
                                flexShrink: 0,
                              }}
                            >
                              V{entry.version_num}
                            </span>
                            {isCurrent && (
                              <span style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 600, flexShrink: 0 }}>
                                当前
                              </span>
                            )}
                            <span
                              style={{
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                flex: 1,
                              }}
                            >
                              {entry.filename}
                            </span>
                            {!isCurrent && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ padding: '1px 6px', fontSize: 10.5, flexShrink: 0 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLeftId(entry.asset_id);
                                  setRightId(detail.asset.id);
                                  toggleCompareEnabled(true);
                                }}
                                title={`将 V${entry.version_num} 与当前图并排/滑块对比`}
                              >
                                对比
                              </button>
                            )}
                          </div>
                          {entry.note && (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: isCurrent ? 'var(--text)' : 'var(--text-muted)',
                                lineHeight: 1.4,
                                wordBreak: 'break-word',
                              }}
                            >
                              {entry.note}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Clean Tag-Group Tagger */}
        <div className="section-box" style={{ gap: 10 }}>
          <div className="section-label">
            <span>图片标签（点击打标 / 取消）</span>
          </div>
          {(() => {
            const currentTagIds = new Set((detail.asset.tags || []).map((t) => t.id));
            const preferredOrder = ['角色设定', '画面类型', '角度', '版本'];
            const grouped = new Map<string, TagItem[]>();
            for (const tg of tags) {
              const g = tg.group_name || '通用';
              if (!grouped.has(g)) grouped.set(g, []);
              grouped.get(g)!.push(tg);
            }
            const groupNames = Array.from(grouped.keys()).sort((a, b) => {
              const ia = preferredOrder.indexOf(a);
              const ib = preferredOrder.indexOf(b);
              if (ia >= 0 && ib >= 0) return ia - ib;
              if (ia >= 0) return -1;
              if (ib >= 0) return 1;
              return a.localeCompare(b, 'zh-CN');
            });

            const toggleTag = async (tg: TagItem) => {
              const has = currentTagIds.has(tg.id);
              try {
                await api.batchUpdateAssets({
                  asset_ids: [detail.asset.id],
                  ...(has ? { remove_tag_ids: [tg.id] } : { add_tag_ids: [tg.id] }),
                });
                notifyAssetsChanged();
                if (focusAssetId) await loadAll(focusAssetId);
                onNotify(has ? `已移除标签「${tg.name}」` : `已打上标签「${tg.name}」`);
              } catch (err: any) {
                onNotify(`更新标签失败: ${err?.message || err}`);
              }
            };

            if (groupNames.length === 0) {
              return <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>暂无可用标签</div>;
            }
            return groupNames.map((gName) => {
              const list = grouped.get(gName) || [];
              return (
                <div key={gName} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)', fontWeight: 600 }}>{gName}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {list.map((tg) => {
                      const active = currentTagIds.has(tg.id);
                      return (
                        <button
                          key={tg.id}
                          type="button"
                          onClick={() => void toggleTag(tg)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '3px 8px',
                            borderRadius: 999,
                            fontSize: 11.5,
                            cursor: 'pointer',
                            border: `1px solid ${active ? tg.color : 'var(--border)'}`,
                            background: active ? 'rgba(103, 232, 249, 0.16)' : 'var(--bg)',
                            color: active ? '#fff' : 'var(--text-muted)',
                          }}
                        >
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: '50%',
                              background: tg.color,
                              flexShrink: 0,
                            }}
                          />
                          {tg.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            });
          })()}
        </div>

        {/* Folded Advanced Lineage & Prompts (clean by default) */}
        <button
          className="btn btn-sm"
          style={{ justifyContent: 'flex-start' }}
          onClick={() => setShowAdvancedLineage((v) => !v)}
        >
          {showAdvancedLineage ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          高级：版本关联与提示词
        </button>

        {showAdvancedLineage && (
          <>
        <button
          className="btn btn-sm"
          onClick={() => setShowVersionModal(true)}
          title="打开专属拖拽窗口，批量拖入过程稿并设置 V1/V2/V3 版本号"
        >
          <FolderPlus size={14} /> 拖入过程稿并设置版本（V1/V2…）
        </button>

        <div className="section-box">
          <div className="section-label">
            <span>参考图与上一版（{detail.parents.length}）</span>
          </div>
          {detail.parents.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>暂无关联的参考图或上一版</div>
          ) : (
            detail.parents.map((p) => (
              <div
                key={p.edge_id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'var(--bg)',
                  padding: 6,
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                }}
              >
                <img
                  src={p.asset.thumb_url}
                  style={{ width: 52, height: 32, objectFit: 'cover', borderRadius: 4, cursor: 'pointer' }}
                  onClick={() => onSelectFocus(p.asset.id)}
                  title="点击切换到此图"
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.asset.filename}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {p.relation_type === 'ref_character' ? '角色定妆参考' : p.relation_type === 'style_branch' ? '不同画风尝试' : '上一版改图'}
                    {p.note ? ` · ${p.note}` : ''}
                  </div>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setLeftId(p.asset.id);
                    toggleCompareEnabled(true);
                    setCompareMode('side');
                  }}
                  title="与当前图并排对比"
                >
                  对比
                </button>
                <button className="btn btn-danger btn-sm" onClick={() => handleDeleteEdge(p.edge_id)} title="取消关联">
                  <Trash2 size={11} />
                </button>
              </div>
            ))
          )}

          <button
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start', marginTop: 2 }}
            onClick={() => setShowAddLink((v) => !v)}
          >
            {showAddLink ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 手动关联参考图 / 上一版
          </button>

          {showAddLink && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '86px 1fr', gap: 6 }}>
                <input
                  className="input"
                  placeholder="图片编号"
                  value={edgeTargetId}
                  onChange={(e) => setEdgeTargetId(e.target.value)}
                />
                <select className="select" value={edgeRel} onChange={(e) => setEdgeRel(e.target.value)}>
                  <option value="evolved_from">上一版改图</option>
                  <option value="ref_character">角色定妆参考</option>
                  <option value="style_branch">不同画风尝试</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="改动说明（如：去杂背景）"
                  value={edgeNote}
                  onChange={(e) => setEdgeNote(e.target.value)}
                />
                <button className="btn btn-sm" onClick={handleAddEdge}>
                  <Link2 size={12} /> 关联
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>后续版本（{detail.children.length}）</span>
          </div>
          {detail.children.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>当前已是最新版本</div>
          ) : (
            detail.children.map((c) => (
              <div
                key={c.edge_id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  background: 'var(--bg)',
                  padding: 6,
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  cursor: 'pointer',
                }}
                onClick={() => onSelectFocus(c.asset.id)}
              >
                <img src={c.asset.thumb_url} style={{ width: 52, height: 32, objectFit: 'cover', borderRadius: 4 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.asset.filename}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {c.note || (c.relation_type === 'evolved_from' ? '下一版改图' : '衍生图')}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>生成提示词（{detail.prompts.length}）</span>
          </div>
          {detail.prompts.length === 0 && !showAddPrompt && (
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>暂无提示词记录</div>
          )}
          {detail.prompts.map((p) => (
            <div key={p.id} style={{ background: 'var(--bg)', padding: 8, borderRadius: 6, border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                <span>{p.model_name || '提示词'}</span>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    navigator.clipboard.writeText(p.prompt_text);
                    onNotify('已复制提示词');
                  }}
                >
                  <Copy size={11} /> 复制
                </button>
              </div>
              <div className="mono" style={{ whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto' }}>
                {p.prompt_text}
              </div>
            </div>
          ))}
          <button
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => setShowAddPrompt((v) => !v)}
          >
            {showAddPrompt ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 补充提示词
          </button>
          {showAddPrompt && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                className="textarea"
                rows={3}
                placeholder="贴入这张图的生成提示词…"
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
              />
              <button className="btn btn-sm" onClick={handleAddPrompt} disabled={!newPrompt.trim()}>
                <Plus size={12} /> 保存提示词
              </button>
            </div>
          )}
        </div>

        <button className="btn btn-sm" onClick={copyCodexHandoff} title="复制当前图路径、参考图与提示词，方便发给 AI 继续修改">
          <Copy size={13} /> 复制上下文给 AI 继续改图
        </button>
          </>
        )}
      </aside>
      )}
      {showVersionModal && detail && (
        <ProcessAttachModal
          characterId={detail.asset.characters?.[0]?.id}
          characterLabel={
            detail.asset.characters?.[0]
              ? `#${detail.asset.characters[0].code} ${detail.asset.characters[0].name_zh}`
              : detail.asset.filename
          }
          canonicalAssetId={detail.asset.id}
          onClose={() => setShowVersionModal(false)}
          onAttached={() => {
            if (focusAssetId) loadAll(focusAssetId);
          }}
          onNotify={onNotify}
        />
      )}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          header={`${ctxMenu.asset.filename} (V${ctxMenu.asset.version_num})`}
          ratingBar={{
            current: ctxMenu.asset.rating || 0,
            onRate: async (rating) => {
              try {
                await api.updateAsset(ctxMenu.asset.id, { rating });
                notifyAssetsChanged();
                onNotify(rating > 0 ? `已评 ${rating} 星` : '已清除星级');
                if (focusAssetId) loadAll(focusAssetId);
              } catch (err: any) {
                onNotify(`评分失败: ${err.message}`);
              }
            },
          }}
          colorLabelBar={{
            current: ctxMenu.asset.color_label || '',
            onSelect: async (color_label) => {
              try {
                await api.updateAsset(ctxMenu.asset.id, { color_label });
                notifyAssetsChanged();
                onNotify(color_label ? '已更新色标' : '已清除色标');
                if (focusAssetId) loadAll(focusAssetId);
              } catch (err: any) {
                onNotify(`设置色标失败: ${err.message}`);
              }
            },
          }}
          items={buildContextMenuItems(ctxMenu.asset)}
          onClose={() => {
            dragging.current = false;
            setCtxMenu(null);
          }}
        />
      )}
    </div>
  );
};
