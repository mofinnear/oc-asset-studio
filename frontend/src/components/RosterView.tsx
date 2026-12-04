import React, { useEffect, useState } from 'react';
import { Copy, GitBranch, Layers, Sparkles, ArrowLeft } from 'lucide-react';
import { api } from '../api';
import type { AssetItem, CharacterItem } from '../types';

interface Props {
  characters: CharacterItem[];
  onOpenLineage: (assetId: number, compareId?: number) => void;
  onNotify: (msg: string) => void;
}

export const RosterView: React.FC<Props> = ({ characters, onOpenLineage, onNotify }) => {
  const [selected, setSelected] = useState<CharacterItem | null>(null);
  const [charAssets, setCharAssets] = useState<AssetItem[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);

  useEffect(() => {
    if (!selected) return;
    setLoadingAssets(true);
    api
      .getAssets({ character_id: selected.id, limit: 200 })
      .then((res) => setCharAssets(res.items))
      .catch((e) => onNotify(`加载角色资产失败: ${e.message}`))
      .finally(() => setLoadingAssets(false));
  }, [selected?.id]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    onNotify(`已复制${label}`);
  };

  const cleanMd = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

  if (selected) {
    // Deduplicate by asset id so cards never appear twice
    const uniqueAssets = Array.from(new Map(charAssets.map((a) => [a.id, a])).values());
    const sheets = uniqueAssets.filter((a) => a.asset_type === 'sheet').sort((a, b) => a.version_num - b.version_num);
    const scenes = uniqueAssets.filter((a) => a.asset_type !== 'sheet');

    return (
      <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button className="btn btn-sm" onClick={() => setSelected(null)}>
              <ArrowLeft size={14} /> 返回全部主角
            </button>
            <span className="chip chip-accent">#{selected.code}</span>
            <h2 style={{ margin: 0, fontSize: 18 }}>
              {selected.name_zh} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>({selected.name_en})</span>
            </h2>
            <span style={{ color: 'var(--text-muted)' }}>{selected.archetype}</span>
          </div>
          {selected.canonical_asset_id && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => onOpenLineage(selected.canonical_asset_id!)}
            >
              <GitBranch size={14} /> 查看演进树与对比
            </button>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.15fr) 1fr', gap: 16 }}>
          <div className="card">
            <div className="thumb-wrap" style={{ aspectRatio: '16 / 9' }}>
              {selected.canonical_asset_id ? (
                <img src={`/media/raw/${selected.canonical_asset_id}`} alt={selected.name_zh} />
              ) : (
                <div style={{ padding: 40, color: 'var(--text-dim)', textAlign: 'center' }}>暂无定妆设定表</div>
              )}
            </div>
            <div className="card-body">
              <div className="section-label">
                <span>代表色卡（点击复制 Hex）</span>
                {selected.canonical_path && (
                  <button
                    className="btn btn-sm"
                    onClick={() => copyText(selected.canonical_path!, '定妆表路径')}
                  >
                    <Copy size={12} /> 复制定妆路径
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {selected.palette.map((hex) => (
                  <button
                    key={hex}
                    className="btn btn-sm mono"
                    onClick={() => copyText(hex, `色值 ${hex}`)}
                    style={{ gap: 6 }}
                  >
                    <span className="swatch" style={{ background: hex, width: 12, height: 12 }} />
                    {hex}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="section-box">
              <div className="section-label">角色视觉档案</div>
              {selected.visual_hooks && (
                <div>
                  <b style={{ color: 'var(--accent)' }}>视觉记忆点：</b>
                  {cleanMd(selected.visual_hooks)}
                </div>
              )}
              {selected.outfit && (
                <div>
                  <b style={{ color: 'var(--accent-2)' }}>常服穿搭：</b>
                  {cleanMd(selected.outfit)}
                </div>
              )}
              {selected.scene_fit && (
                <div>
                  <b style={{ color: 'var(--final)' }}>适配场景：</b>
                  {cleanMd(selected.scene_fit)}
                </div>
              )}
            </div>

            <div className="section-box" style={{ flex: 1 }}>
              <div className="section-label">
                <span>锁定基线 Prompt（生图参考）</span>
                {selected.baseline_prompt && (
                  <button
                    className="btn btn-sm"
                    onClick={() => copyText(selected.baseline_prompt, '基线 Prompt')}
                  >
                    <Copy size={12} /> 复制 Prompt
                  </button>
                )}
              </div>
              <textarea
                className="textarea"
                rows={7}
                readOnly
                value={selected.baseline_prompt || '（暂未在 final-protagonist-prompts.md 中收录独立基线词，可在演进工作台补充）'}
              />
            </div>
          </div>
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>定妆设定表迭代（{sheets.length} 稿）</span>
            {sheets.length >= 2 && (
              <button
                className="btn btn-sm"
                onClick={() => onOpenLineage(sheets[sheets.length - 1].id, sheets[0].id)}
              >
                <Layers size={12} /> 首版 vs 终版对比
              </button>
            )}
          </div>
          {loadingAssets ? (
            <div style={{ color: 'var(--text-muted)' }}>加载中...</div>
          ) : (
            <div className="grid-cards">
              {sheets.map((a) => (
                <div key={a.id} className="card" onClick={() => onOpenLineage(a.id)} style={{ cursor: 'pointer' }}>
                  <div className="thumb-wrap">
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" />
                    <div className="thumb-badges">
                      <div className="thumb-badges-group">
                        {a.status === 'final' && <span className="chip chip-final">定稿</span>}
                        <span className="chip chip-accent">V{a.version_num}</span>
                      </div>
                      <span className="chip">{a.engine}</span>
                    </div>
                  </div>
                  <div className="card-body">
                    <div className="card-title">{a.filename}</div>
                    <div className="card-meta">
                      <span>{a.width}×{a.height}</span>
                      <span>{a.alias_count} 路径</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="section-box">
          <div className="section-label">
            <span>关联场景壁纸与画风实验（{scenes.length} 张）</span>
          </div>
          {scenes.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', padding: '12px 0' }}>
              该角色暂未关联场景壁纸，可前往「归集与入库」批量关联或直接拖拽素材到此角色分组。
            </div>
          ) : (
            <div className="grid-cards">
              {scenes.map((a) => (
                <div key={a.id} className="card" onClick={() => onOpenLineage(a.id)} style={{ cursor: 'pointer' }}>
                  <div className="thumb-wrap">
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" />
                    <div className="thumb-badges">
                      <div className="thumb-badges-group">
                        {a.status === 'final' && <span className="chip chip-final">定稿</span>}
                        <span className="chip chip-violet">V{a.version_num}</span>
                        {a.stack_count > 1 && <span className="chip">{a.stack_count}版</span>}
                      </div>
                      <span className="chip">{a.engine}</span>
                    </div>
                  </div>
                  <div className="card-body">
                    <div className="card-title">{a.filename}</div>
                    <div className="card-meta">
                      <span>{a.stack_key || a.folder_name}</span>
                      <span>{a.has_prompt ? '含 Prompt' : '无 Prompt'}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>原创主角图鉴（{characters.length} 位）</h2>
          <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            自动同步自 prompts/anime-protagonist-roster.md 与 final-protagonist-prompts.md，点击卡片查看定妆演进与全部入景壁纸
          </div>
        </div>
      </div>

      <div className="grid-cards">
        {characters.map((c) => (
          <div key={c.id} className="card" onClick={() => setSelected(c)} style={{ cursor: 'pointer' }}>
            <div className="thumb-wrap">
              {c.canonical_thumb ? (
                <img src={c.canonical_thumb} alt={c.name_zh} loading="lazy" />
              ) : (
                <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-dim)' }}>待绑定定妆表</div>
              )}
              <div className="thumb-badges">
                <span className="chip chip-accent" style={{ background: 'rgba(10,12,18,0.82)', color: '#67e8f9', borderColor: 'rgba(103,232,249,0.45)', backdropFilter: 'blur(4px)' }}>
                  #{c.code}
                </span>
                <div className="thumb-badges-group">
                  <span className="chip" style={{ background: 'rgba(10,12,18,0.82)', color: '#e2e8f0', borderColor: 'rgba(255,255,255,0.2)', backdropFilter: 'blur(4px)' }}>
                    定妆 {c.sheet_count}
                  </span>
                  <span className="chip chip-violet" style={{ background: 'rgba(10,12,18,0.82)', color: '#c4b5fd', borderColor: 'rgba(167,139,250,0.45)', backdropFilter: 'blur(4px)' }}>
                    场景 {c.wallpaper_count}
                  </span>
                </div>
              </div>
            </div>
            <div className="card-body">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div className="card-title">
                  {c.name_zh} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>{c.name_en}</span>
                </div>
                {c.baseline_prompt && (
                  <span className="chip chip-final" title="已收录完整基线 Prompt">
                    <Sparkles size={10} /> Prompt
                  </span>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {c.archetype}
              </div>
              <div className="card-meta" style={{ marginTop: 2 }}>
                <div className="swatch-row">
                  {c.palette.slice(0, 5).map((hex) => (
                    <span
                      key={hex}
                      className="swatch"
                      style={{ background: hex }}
                      title={hex}
                      onClick={(e) => {
                        e.stopPropagation();
                        copyText(hex, `色值 ${hex}`);
                      }}
                    />
                  ))}
                </div>
                <span>共 {c.total_assets} 图</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
