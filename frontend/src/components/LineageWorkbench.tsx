import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  Columns,
  Copy,
  Image as ImageIcon,
  Link2,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../api';
import type { AssetDetail, AssetItem, LineageGraph } from '../types';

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
            bottom: 10,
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
  returnLabel?: string;
  onBack?: () => void;
  onSelectFocus: (id: number) => void;
  onNotify: (msg: string) => void;
}

export const LineageWorkbench: React.FC<Props> = ({
  focusAssetId,
  initialCompareId,
  returnLabel,
  onBack,
  onSelectFocus,
  onNotify,
}) => {
  const [graph, setGraph] = useState<LineageGraph | null>(null);
  const [detail, setDetail] = useState<AssetDetail | null>(null);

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

  const loadAll = async (id: number) => {
    try {
      const [g, d] = await Promise.all([api.getLineage(id), api.getAssetDetail(id)]);
      setGraph(g);
      setDetail(d);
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
      } else {
        setLeftId(id);
      }
    } catch (e: any) {
      onNotify(`加载演进树失败: ${e.message}`);
    }
  };

  useEffect(() => {
    if (focusAssetId) {
      loadAll(focusAssetId);
    }
  }, [focusAssetId]);

  const nodeMap = new Map<number, AssetItem>();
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
    dragging.current = true;
    dragOrigin.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging.current) return;
    setPan({ x: e.clientX - dragOrigin.current.x, y: e.clientY - dragOrigin.current.y });
  };

  const onMouseUp = () => {
    dragging.current = false;
  };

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
        请先从「角色图鉴」或「资产画廊」任选一张定妆表或壁纸进入演进对比台。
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

  const sheetNodes = (graph?.nodes || []).filter((n) => n.asset_type === 'sheet');
  const otherNodes = (graph?.nodes || []).filter((n) => n.asset_type !== 'sheet');

  return (
    <div className="workbench-layout">
      <div className="workbench-main">
        {/* Top Lineage DAG Strip (only shown in A/B compare mode) */}
        {compareEnabled && (
        <div className="lineage-strip">
          <div className="section-label" style={{ marginBottom: 8 }}>
            <span>
              演进血缘图谱（共 {graph?.nodes.length || 1} 节点 · {graph?.edges.length || 0} 条边 · 点击节点设为 A/B 对比）
            </span>
            <span className="mono" style={{ color: 'var(--accent)' }}>
              当前焦点 #{detail.asset.id} · {detail.asset.stack_key || detail.asset.filename}
            </span>
          </div>

          <div className="dag-flow">
            {[...sheetNodes, ...otherNodes].map((node) => {
              const isFocus = node.id === focusAssetId;
              const isA = node.id === leftId;
              const isB = node.id === rightId;
              return (
                <div key={node.id} className={`dag-node ${isFocus ? 'focus' : ''}`}>
                  <img
                    src={node.thumb_url}
                    alt={node.filename}
                    onClick={() => onSelectFocus(node.id)}
                    style={{ cursor: 'pointer' }}
                  />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        cursor: 'pointer',
                      }}
                      title={node.filename}
                      onClick={() => onSelectFocus(node.id)}
                    >
                      {node.filename}
                    </div>
                    <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                      <span className="chip" style={{ padding: '1px 5px', fontSize: 10 }}>
                        {node.asset_type === 'sheet' ? '定妆' : `V${node.version_num}`}
                      </span>
                      <button
                        className={`btn btn-sm ${isA ? 'btn-primary' : ''}`}
                        style={{ padding: '1px 5px', fontSize: 10 }}
                        onClick={() => setLeftId(node.id)}
                      >
                        A
                      </button>
                      <button
                        className={`btn btn-sm ${isB ? 'btn-primary' : ''}`}
                        style={{ padding: '1px 5px', fontSize: 10 }}
                        onClick={() => setRightId(node.id)}
                      >
                        B
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        )}

        {/* Compare Viewport */}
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
              <div className="compare-cell" style={{ width: '100%', height: '100%' }}>
                {rightAsset && (
                  <>
                    <div className="compare-label">
                      <b style={{ color: 'var(--accent)' }}>单图预览</b> · {rightAsset.filename} (V{rightAsset.version_num})
                    </div>
                    <SafeAssetImage asset={rightAsset} style={imgTransform} />
                  </>
                )}
              </div>
            ) : compareMode === 'side' ? (
              <div className="side-by-side">
                <div className="compare-cell">
                  {leftAsset && (
                    <>
                      <div className="compare-label">
                        <b style={{ color: 'var(--accent)' }}>A</b> · {leftAsset.filename} (V{leftAsset.version_num})
                      </div>
                      <SafeAssetImage asset={leftAsset} style={imgTransform} />
                    </>
                  )}
                </div>
                <div className="compare-cell">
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
              <div className="curtain-stage">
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

      {/* Right Inspector */}
      <aside className="inspector-pane">
        <button className="btn btn-primary" onClick={copyCodexHandoff}>
          <Copy size={14} /> 一键复制 Codex 续写指令
        </button>

        <div className="section-box">
          <div className="section-label">
            <span>上游参考图 / 父版本（{detail.parents.length}）</span>
          </div>
          {detail.parents.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>无上游记录</div>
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
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.asset.filename}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {p.relation_type === 'ref_character' ? '定妆参考图' : '迭代父稿'} · {p.note}
                  </div>
                </div>
                <button className="btn btn-sm" onClick={() => setLeftId(p.asset.id)} title="设为左侧 A 对比">
                  设A
                </button>
                <button className="btn btn-danger btn-sm" onClick={() => handleDeleteEdge(p.edge_id)} title="移除此边">
                  <Trash2 size={11} />
                </button>
              </div>
            ))
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: 6, marginTop: 4 }}>
            <input
              className="input"
              placeholder="父资产ID"
              value={edgeTargetId}
              onChange={(e) => setEdgeTargetId(e.target.value)}
            />
            <select className="select" value={edgeRel} onChange={(e) => setEdgeRel(e.target.value)}>
              <option value="evolved_from">迭代父稿 (evolved_from)</option>
              <option value="ref_character">参考图 (ref_character)</option>
              <option value="style_branch">画风分叉 (style_branch)</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="边备注（如 V3 去杂背景）"
              value={edgeNote}
              onChange={(e) => setEdgeNote(e.target.value)}
            />
            <button className="btn btn-sm" onClick={handleAddEdge}>
              <Link2 size={12} /> 关联
            </button>
          </div>
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>下游衍生稿（{detail.children.length}）</span>
          </div>
          {detail.children.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>当前为叶节点（最新终版）</div>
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
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{c.note || c.relation_type}</div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>Prompt 记录（{detail.prompts.length}）</span>
          </div>
          {detail.prompts.map((p) => (
            <div key={p.id} style={{ background: 'var(--bg)', padding: 8, borderRadius: 6, border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 11, color: 'var(--text-muted)' }}>
                <span>{p.model_name || 'prompt'}</span>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    navigator.clipboard.writeText(p.prompt_text);
                    onNotify('已复制 Prompt');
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
          <textarea
            className="textarea"
            rows={3}
            placeholder="为当前焦点图补录 Prompt..."
            value={newPrompt}
            onChange={(e) => setNewPrompt(e.target.value)}
          />
          <button className="btn btn-sm" onClick={handleAddPrompt} disabled={!newPrompt.trim()}>
            <Plus size={12} /> 写入 Prompt
          </button>
        </div>
      </aside>
    </div>
  );
};
