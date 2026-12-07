import React, { useEffect, useState } from 'react';
import { GitBranch, Layers, Search, Star, Trash2, Copy, Plus } from 'lucide-react';
import { api } from '../api';
import type { AssetDetail, AssetItem, CharacterItem } from '../types';
import { ASSET_STATUS_ORDER, statusLabel } from '../statusMeta';

interface Props {
  characters: CharacterItem[];
  onOpenLineage: (assetId: number, compareId?: number) => void;
  onNotify: (msg: string) => void;
  onRefreshSummary: () => void;
}

export const GalleryView: React.FC<Props> = ({
  characters,
  onOpenLineage,
  onNotify,
  onRefreshSummary,
}) => {
  const [q, setQ] = useState('');
  const [characterId, setCharacterId] = useState<string>('all');
  const [assetType, setAssetType] = useState<string>('all');
  const [engine, setEngine] = useState<string>('all');
  const [status, setStatus] = useState<string>('all');
  const [aspectRatio, setAspectRatio] = useState<string>('all');
  const [collapseStacks, setCollapseStacks] = useState(true);

  const [items, setItems] = useState<AssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [newPrompt, setNewPrompt] = useState('');

  const loadList = async () => {
    setLoading(true);
    try {
      const res = await api.getAssets({
        q,
        character_id: characterId !== 'all' ? Number(characterId) : undefined,
        asset_type: assetType,
        engine,
        status,
        aspect_ratio: aspectRatio,
        collapse_stacks: collapseStacks,
        limit: 160,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (e: any) {
      onNotify(`加载画廊失败: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(loadList, 160);
    return () => clearTimeout(t);
  }, [q, characterId, assetType, engine, status, aspectRatio, collapseStacks]);

  const loadDetail = async (id: number) => {
    setSelectedId(id);
    try {
      const d = await api.getAssetDetail(id);
      setDetail(d);
      setNoteInput(d.asset.iteration_note || '');
    } catch (e: any) {
      onNotify(`读取详情失败: ${e.message}`);
    }
  };

  const patchSelected = async (body: Record<string, unknown>) => {
    if (!selectedId) return;
    try {
      const d = await api.updateAsset(selectedId, body);
      setDetail(d);
      onNotify('已保存更新');
      loadList();
      onRefreshSummary();
    } catch (e: any) {
      onNotify(`更新失败: ${e.message}`);
    }
  };

  const handleAddPrompt = async () => {
    if (!selectedId || !newPrompt.trim()) return;
    try {
      const d = await api.addPrompt(selectedId, { prompt_text: newPrompt.trim() });
      setDetail(d);
      setNewPrompt('');
      onNotify('Prompt 已写入数据库');
      loadList();
      onRefreshSummary();
    } catch (e: any) {
      onNotify(`保存 Prompt 失败: ${e.message}`);
    }
  };

  const handleSafeRemove = async () => {
    if (!detail) return;
    const reason = window.prompt(
      `将通过 safe-rm 挪入 99_待删除（绝不真删）：\n${detail.asset.filename}\n\n请输入移出原因：`,
      '画廊人工筛选淘汰废稿'
    );
    if (!reason) return;
    try {
      const res = await api.safeRemoveAsset(detail.asset.id, reason, false);
      onNotify(`safe-rm 已移出 ${res.moved_files} 个文件`);
      setDetail(null);
      setSelectedId(null);
      // 删除后本地移除该条目，不整表重取（避免列表闪一下重新排）
      setItems((prev) => prev.filter((i) => i.id !== detail.asset.id));
      setTotal((prev) => Math.max(0, prev - 1));
      onRefreshSummary();
    } catch (e: any) {
      onNotify(`safe-rm 失败: ${e.message}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <div className="filter-bar">
        <div style={{ position: 'relative', minWidth: 220, flex: '1 1 220px' }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 9, top: 9, color: 'var(--text-dim)' }}
          />
          <input
            className="input"
            style={{ width: '100%', paddingLeft: 28 }}
            placeholder="全文检索文件名 / 角色 / 演进组 / Prompt..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>

        <select className="select" value={characterId} onChange={(e) => setCharacterId(e.target.value)}>
          <option value="all">全部角色</option>
          {characters.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.code} {c.name_zh} ({c.name_en})
            </option>
          ))}
        </select>

        <select className="select" value={assetType} onChange={(e) => setAssetType(e.target.value)}>
          <option value="all">全部类型</option>
          <option value="sheet">定妆设定表</option>
          <option value="wallpaper">场景壁纸</option>
          <option value="pilot">画风实验</option>
          <option value="concept">早期概念/OC</option>
        </select>

        <select className="select" value={engine} onChange={(e) => setEngine(e.target.value)}>
          <option value="all">全部引擎</option>
          <option value="codex">Codex</option>
          <option value="krea2">Krea2</option>
          <option value="mflux">mflux</option>
          <option value="sdxl">SDXL</option>
        </select>

        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">全部状态</option>
          <option value="final">精选定稿</option>
          <option value="candidate">候选</option>
          <option value="draft">过程稿</option>
          <option value="rejected">废弃</option>
        </select>

        <select className="select" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
          <option value="all">全部画幅</option>
          <option value="16:9">16:9 桌面</option>
          <option value="9:16">9:16 锁屏</option>
          <option value="21:9">21:9 带鱼屏</option>
          <option value="1:1">1:1</option>
        </select>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
          <input
            type="checkbox"
            checked={collapseStacks}
            onChange={(e) => setCollapseStacks(e.target.checked)}
          />
          <Layers size={13} /> 折叠 V1→V5 堆叠
        </label>

        <span className="chip">{loading ? '检索中...' : `命中 ${total} 项`}</span>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <div className="scroll-area">
          <div className="grid-cards">
            {items.map((a) => (
              <div
                key={a.id}
                className={`card ${selectedId === a.id ? 'selected' : ''}`}
                onClick={() => loadDetail(a.id)}
                style={{ cursor: 'pointer' }}
              >
                <div className="thumb-wrap">
                  <img src={a.thumb_url} alt={a.filename} loading="lazy" />
                  <div className="thumb-badges">
                    <div className="thumb-badges-group">
                      {a.status === 'final' && <span className="chip chip-final">定稿</span>}
                      {a.status === 'candidate' && <span className="chip chip-warn">候选</span>}
                      {a.status === 'rejected' && <span className="chip chip-danger">废弃</span>}
                      <span className="chip chip-accent">V{a.version_num}</span>
                      {a.stack_count > 1 && (
                        <span className="chip chip-violet">{a.stack_count}版堆叠</span>
                      )}
                    </div>
                    <div className="thumb-badges-group">
                      {a.alias_count > 1 && <span className="chip">{a.alias_count}副本</span>}
                      <span className="chip">{a.engine}</span>
                    </div>
                  </div>
                </div>
                <div className="card-body">
                  <div className="card-title" title={a.filename}>
                    {a.filename}
                  </div>
                  <div className="card-meta">
                    <span>
                      {a.characters.length > 0
                        ? a.characters.map((c) => c.name_zh).join(' / ')
                        : a.folder_name}
                    </span>
                    <span className="mono">{a.aspect_ratio}</span>
                  </div>
                  <div className="card-meta">
                    <div className="swatch-row">
                      {a.dominant_colors.slice(0, 4).map((hex) => (
                        <span key={hex} className="swatch" style={{ background: hex, width: 11, height: 11 }} />
                      ))}
                    </div>
                    <span style={{ color: a.has_prompt ? 'var(--final)' : 'var(--text-dim)' }}>
                      {a.has_prompt ? '✓ Prompt' : '待补词'}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {detail && (
          <aside className="inspector-pane">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <b style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {detail.asset.filename}
              </b>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => onOpenLineage(detail.asset.id)}
              >
                <GitBranch size={13} /> 演进对比台
              </button>
            </div>

            <div className="thumb-wrap" style={{ borderRadius: 8 }}>
              <img src={detail.asset.raw_url} alt={detail.asset.filename} />
            </div>

            <div className="section-box">
              <div className="section-label">状态与评分</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {ASSET_STATUS_ORDER.map((st) => (
                  <button
                    key={st}
                    className={`btn btn-sm ${detail.asset.status === st ? 'btn-primary' : ''}`}
                    title={st === 'rejected' ? '标为废弃（只打标记，不删文件）' : undefined}
                    onClick={() =>
                      patchSelected(st === 'rejected' ? { status: st, reviewed: 1 } : { status: st })
                    }
                  >
                    {statusLabel(st)}
                  </button>
                ))}
                <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginLeft: 'auto' }}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      className="btn btn-sm"
                      style={{ padding: '3px 5px', color: n <= detail.asset.rating ? 'var(--warn)' : 'var(--text-dim)' }}
                      onClick={() => patchSelected({ rating: n })}
                    >
                      <Star size={12} fill={n <= detail.asset.rating ? 'currentColor' : 'none'} />
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <select
                  className="select"
                  value={detail.asset.asset_type}
                  onChange={(e) => patchSelected({ asset_type: e.target.value })}
                >
                  <option value="sheet">定妆设定表</option>
                  <option value="wallpaper">场景壁纸</option>
                  <option value="pilot">画风实验</option>
                  <option value="concept">早期概念/OC</option>
                </select>
                <input
                  className="input"
                  placeholder="演进组 stack_key"
                  defaultValue={detail.asset.stack_key}
                  onBlur={(e) => {
                    if (e.target.value !== detail.asset.stack_key) {
                      patchSelected({ stack_key: e.target.value });
                    }
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="本版迭代备注（如 V5 去杂物）"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                />
                <button className="btn btn-sm" onClick={() => patchSelected({ iteration_note: noteInput })}>
                  保存
                </button>
              </div>
            </div>

            {detail.stack_siblings.length > 1 && (
              <div className="section-box">
                <div className="section-label">
                  <span>同组演进版本（{detail.stack_siblings.length}）</span>
                </div>
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4 }}>
                  {detail.stack_siblings.map((sib) => (
                    <div
                      key={sib.id}
                      onClick={() => loadDetail(sib.id)}
                      style={{
                        width: 96,
                        flexShrink: 0,
                        cursor: 'pointer',
                        border: sib.id === detail.asset.id ? '1px solid var(--accent)' : '1px solid var(--border)',
                        borderRadius: 6,
                        overflow: 'hidden',
                      }}
                    >
                      <img src={sib.thumb_url} style={{ width: '100%', height: 54, objectFit: 'cover', display: 'block' }} />
                      <div style={{ padding: '2px 5px', fontSize: 10 }}>
                        V{sib.version_num} {sib.status === 'final' ? '★' : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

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
                  <div className="mono" style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflowY: 'auto' }}>
                    {p.prompt_text}
                  </div>
                </div>
              ))}
              <textarea
                className="textarea"
                rows={3}
                placeholder="补充/粘贴此图使用的 Prompt..."
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
              />
              <button className="btn btn-sm" onClick={handleAddPrompt} disabled={!newPrompt.trim()}>
                <Plus size={12} /> 追加 Prompt 记录
              </button>
            </div>

            <div className="section-box">
              <div className="section-label">
                <span>磁盘路径与去重副本（{detail.aliases.length}）</span>
              </div>
              {detail.aliases.map((al) => (
                <div
                  key={al.id}
                  className="mono"
                  style={{
                    fontSize: 10,
                    wordBreak: 'break-all',
                    color: al.is_archived_copy ? 'var(--accent-2)' : 'var(--text-muted)',
                    padding: '4px 6px',
                    background: 'var(--bg)',
                    borderRadius: 5,
                  }}
                >
                  {al.is_archived_copy ? '[归集副本] ' : '[原批次] '}
                  {al.file_path}
                </div>
              ))}
              <button className="btn btn-danger btn-sm" onClick={handleSafeRemove}>
                <Trash2 size={13} /> safe-rm 移入 99_待删除
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
