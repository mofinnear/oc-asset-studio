import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Copy,
  GitBranch,
  Globe,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from '../api';
import type { AssetItem, CharacterItem, CharacterWorldContext, WorldSummary } from '../types';
import { WorldDetailView } from './WorldDetailView';

const ROSTER_SIDEBAR_KEY = 'studio.roster.sidebarOpen';

function readSidebarOpen(): boolean {
  try {
    const v = localStorage.getItem(ROSTER_SIDEBAR_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

interface Props {
  characters: CharacterItem[];
  selectedCharId?: number | null;
  onSelectCharId?: (id: number | null) => void;
  onOpenLineage: (assetId: number, compareId?: number) => void;
  onNotify: (msg: string) => void;
}

export const RosterView: React.FC<Props> = ({
  characters,
  selectedCharId,
  onSelectCharId,
  onOpenLineage,
  onNotify,
}) => {
  const [internalSelected, setInternalSelected] = useState<CharacterItem | null>(null);
  const selected =
    selectedCharId !== undefined
      ? characters.find((c) => c.id === selectedCharId) || null
      : internalSelected;
  const setSelected = (c: CharacterItem | null) => {
    if (onSelectCharId) {
      onSelectCharId(c ? c.id : null);
    } else {
      setInternalSelected(c);
    }
  };
  const [charAssets, setCharAssets] = useState<AssetItem[]>([]);
  const [charWorldCtx, setCharWorldCtx] = useState<CharacterWorldContext | null>(null);
  const [loadingAssets, setLoadingAssets] = useState(false);

  // Collapsible left sidebar state (persisted)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(readSidebarOpen);
  const [sidebarQuery, setSidebarQuery] = useState<string>('');
  const toggleSidebar = (next: boolean) => {
    setSidebarOpen(next);
    try {
      localStorage.setItem(ROSTER_SIDEBAR_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };
  const filteredSidebarChars = useMemo(() => {
    const kw = sidebarQuery.trim().toLowerCase();
    if (!kw) return characters;
    return characters.filter(
      (c) =>
        c.code.toLowerCase().includes(kw) ||
        c.name_zh.toLowerCase().includes(kw) ||
        c.name_en.toLowerCase().includes(kw) ||
        c.archetype.toLowerCase().includes(kw)
    );
  }, [characters, sidebarQuery]);

  // World / Series view state
  const [viewMode, setViewMode] = useState<'characters' | 'worlds'>('characters');
  const [worlds, setWorlds] = useState<WorldSummary[]>([]);
  const [activeWorldId, setActiveWorldId] = useState<number | null>(null);
  const [showNewWorld, setShowNewWorld] = useState(false);
  const [wName, setWName] = useState('');
  const [wEra, setWEra] = useState('');
  const [wEnv, setWEnv] = useState('');
  const [wArt, setWArt] = useState('');

  const loadWorlds = () => {
    api.getWorlds().then(setWorlds).catch(() => {});
  };

  useEffect(() => {
    loadWorlds();
  }, []);

  useEffect(() => {
    if (!selected) {
      setCharWorldCtx(null);
      return;
    }
    setLoadingAssets(true);
    api
      .getAssets({ character_id: selected.id, limit: 200 })
      .then((res) => setCharAssets(res.items))
      .catch((e) => onNotify(`加载角色资产失败: ${e.message}`))
      .finally(() => setLoadingAssets(false));
    api.getCharacterWorldContext(selected.id).then(setCharWorldCtx).catch(() => {});
  }, [selected?.id]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    onNotify(`已复制${label}`);
  };

  const cleanMd = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

  const renderSidebar = () => {
    if (!sidebarOpen) return null;
    return (
      <aside
        style={{
          width: 248,
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          background: 'var(--panel)',
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minHeight: 0,
        }}
      >
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Users size={13} color="var(--accent)" /> 角色导航（{characters.length}）
          </span>
          <button
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            title="收起左侧栏"
            onClick={() => toggleSidebar(false)}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>

        <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ position: 'relative' }}>
            <Search
              size={12}
              style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }}
            />
            <input
              className="input"
              placeholder="搜编号 / 中文名 / 英文名…"
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              style={{ width: '100%', padding: '4px 8px 4px 26px', fontSize: 11.5 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`btn btn-sm ${!selected && viewMode === 'characters' ? 'btn-primary' : ''}`}
              style={{ flex: 1, fontSize: 11, padding: '3px 6px' }}
              onClick={() => {
                setSelected(null);
                setActiveWorldId(null);
                setViewMode('characters');
              }}
            >
              全部主角
            </button>
            <button
              className={`btn btn-sm ${!selected && viewMode === 'worlds' ? 'btn-primary' : ''}`}
              style={{ flex: 1, fontSize: 11, padding: '3px 6px' }}
              onClick={() => {
                setSelected(null);
                setActiveWorldId(null);
                setViewMode('worlds');
              }}
            >
              世界观 ({worlds.length})
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '6px 6px' }}>
          {filteredSidebarChars.map((c) => {
            const isActive = selected?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveWorldId(null);
                  setSelected(c);
                }}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 8px',
                  marginBottom: 2,
                  borderRadius: 7,
                  border: isActive ? '1px solid rgba(103, 232, 249, 0.5)' : '1px solid transparent',
                  background: isActive ? 'rgba(103, 232, 249, 0.12)' : 'transparent',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                {c.canonical_thumb ? (
                  <img
                    src={c.canonical_thumb}
                    alt=""
                    loading="lazy"
                    style={{ width: 30, height: 22, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }}
                  />
                ) : (
                  <div
                    style={{
                      width: 30,
                      height: 22,
                      borderRadius: 4,
                      background: 'var(--bg)',
                      flexShrink: 0,
                    }}
                  />
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 11.5, fontWeight: isActive ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <span className="mono" style={{ color: 'var(--accent)', marginRight: 4 }}>#{c.code}</span>
                    {c.name_zh}
                  </div>
                </div>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', flexShrink: 0 }}>
                  {c.total_assets}
                </span>
              </button>
            );
          })}
        </div>
      </aside>
    );
  };

  const renderExpandBtn = () =>
    !sidebarOpen ? (
      <button
        className="btn btn-sm"
        title="展开左侧角色栏"
        onClick={() => toggleSidebar(true)}
      >
        <PanelLeftOpen size={14} /> 展开侧栏
      </button>
    ) : null;

  if (activeWorldId !== null && !selected) {
    return (
      <div style={{ display: 'flex', height: '100%', minHeight: 0, overflow: 'hidden' }}>
        {renderSidebar()}
        <div style={{ flex: 1, minWidth: 0, height: '100%', overflow: 'hidden' }}>
          <WorldDetailView
            worldId={activeWorldId}
            allCharacters={characters}
            onBack={() => setActiveWorldId(null)}
            onSelectCharacter={(cid) => {
              const found = characters.find((c) => c.id === cid);
              if (found) setSelected(found);
            }}
            onOpenLineage={(aid) => onOpenLineage(aid)}
            onNotify={onNotify}
            onWorldsChanged={loadWorlds}
          />
        </div>
      </div>
    );
  }

  if (selected) {
    // Deduplicate by asset id so cards never appear twice
    const uniqueAssets = Array.from(new Map(charAssets.map((a) => [a.id, a])).values());
    const sheets = uniqueAssets.filter((a) => a.asset_type === 'sheet').sort((a, b) => a.version_num - b.version_num);
    const scenes = uniqueAssets.filter((a) => a.asset_type !== 'sheet');

    return (
      <div style={{ display: 'flex', height: '100%', minHeight: 0, overflow: 'hidden' }}>
        {renderSidebar()}
        <div className="scroll-area" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {renderExpandBtn()}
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
              {charWorldCtx && (charWorldCtx.worlds.length > 0 || charWorldCtx.relations.length > 0) && (
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {charWorldCtx.worlds.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>所属作品：</b>
                      {charWorldCtx.worlds.map((w) => (
                        <button
                          key={w.id}
                          className="chip chip-accent"
                          style={{ cursor: 'pointer', border: '1px solid var(--accent)' }}
                          onClick={() => {
                            setSelected(null);
                            setViewMode('worlds');
                            setActiveWorldId(w.id);
                          }}
                        >
                          <Globe size={10} /> {w.name}{w.era ? ` · ${w.era}` : ''}
                        </button>
                      ))}
                    </div>
                  )}
                  {charWorldCtx.relations.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>同作品熟人：</b>
                      {charWorldCtx.relations.map((r) => {
                        const otherId = r.from_character_id === selected.id ? r.to_character_id : r.from_character_id;
                        const otherName = r.from_character_id === selected.id ? r.to_name : r.from_name;
                        return (
                          <button
                            key={r.id}
                            className="chip"
                            style={{ cursor: 'pointer', borderColor: r.color }}
                            onClick={() => {
                              const target = characters.find((c) => c.id === otherId);
                              if (target) setSelected(target);
                            }}
                          >
                            {otherName}（{r.relation_label}）
                          </button>
                        );
                      })}
                    </div>
                  )}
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
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {renderSidebar()}
      <div className="scroll-area" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {renderExpandBtn()}
            <div>
              <h2 style={{ margin: 0, fontSize: 17 }}>
            {viewMode === 'worlds'
              ? `作品与世界观设定（${worlds.length} 部）`
              : `原创主角图鉴（${characters.length} 位）`}
          </h2>
          <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            {viewMode === 'worlds'
              ? '按作品组织时代背景、生活环境地标、同作品角色群像并排对比与可视化人物关系网'
              : '点击卡片查看角色视觉档案、所属作品关系网、定妆演进与全部入景壁纸'}
            </div>
          </div>
          </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="segmented">
            <button className={viewMode === 'characters' ? 'active' : ''} onClick={() => setViewMode('characters')}>
              <Users size={13} /> 全部角色 ({characters.length})
            </button>
            <button className={viewMode === 'worlds' ? 'active' : ''} onClick={() => setViewMode('worlds')}>
              <Globe size={13} /> 作品 / 世界观 ({worlds.length})
            </button>
          </div>
          {viewMode === 'worlds' && (
            <button className="btn btn-primary btn-sm" onClick={() => setShowNewWorld((v) => !v)}>
              <Plus size={13} /> 新建作品世界观
            </button>
          )}
        </div>
      </div>

      {viewMode === 'worlds' ? (
        <>
          {showNewWorld && (
            <div className="section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-label"><span>新建作品 / 世界观设定集</span></div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input className="input" placeholder="作品名称（如：海滨胶片物语）" value={wName} onChange={(e) => setWName(e.target.value)} />
                <input className="input" placeholder="时代背景（如：1998年 · 镰仓夏末 / 2087近未来）" value={wEra} onChange={(e) => setWEra(e.target.value)} />
                <input className="input" placeholder="生活环境风貌（如：海滨电车老街、雨后咖啡馆、天台）" value={wEnv} onChange={(e) => setWEnv(e.target.value)} />
                <input className="input" placeholder="统一美术基调（如：清新低饱和青蓝 + 胶片暖高光）" value={wArt} onChange={(e) => setWArt(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn btn-sm" onClick={() => setShowNewWorld(false)}>取消</button>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={!wName.trim()}
                  onClick={async () => {
                    try {
                      const res = await api.saveWorld({
                        name: wName.trim(),
                        era: wEra.trim(),
                        environment_desc: wEnv.trim(),
                        art_direction: wArt.trim(),
                      });
                      setWName('');
                      setWEra('');
                      setWEnv('');
                      setWArt('');
                      setShowNewWorld(false);
                      loadWorlds();
                      setActiveWorldId(res.id);
                      onNotify('已创建作品世界观');
                    } catch (e: any) {
                      onNotify(`创建失败: ${e.message}`);
                    }
                  }}
                >
                  创建并进入编辑
                </button>
              </div>
            </div>
          )}

          {worlds.length === 0 ? (
            <div className="section-box" style={{ textAlign: 'center', padding: 40, color: 'var(--text-dim)' }}>
              暂未创建作品世界观。点击右上角「新建作品世界观」，即可把同一部作品的角色、时代背景、生活环境与人物关系网组织在一起。
            </div>
          ) : (
            <div className="grid-cards">
              {worlds.map((w) => (
                <div key={w.id} className="card" onClick={() => setActiveWorldId(w.id)} style={{ cursor: 'pointer' }}>
                  <div className="card-body" style={{ gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div className="card-title" style={{ fontSize: 15 }}>{w.name}</div>
                      <button
                        className="icon-btn"
                        style={{ width: 22, height: 22 }}
                        title="删除作品（不删角色与图片）"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!window.confirm(`确认删除作品「${w.name}」？（仅移除作品分组与关系，不会删除任何角色或图片）`)) return;
                          await api.deleteWorld(w.id);
                          loadWorlds();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    {w.era && <span className="chip chip-violet" style={{ alignSelf: 'flex-start' }}>{w.era}</span>}
                    {w.environment_desc && (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{w.environment_desc}</div>
                    )}
                    {w.member_previews.length > 0 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                        {w.member_previews.map((m) => (
                          <span key={m.character_id} className="chip">#{m.code} {m.name_zh}</span>
                        ))}
                      </div>
                    )}
                    <div className="card-meta" style={{ marginTop: 4 }}>
                      <span>{w.member_count} 位角色 · {w.relation_count} 条关系</span>
                      <span>{w.location_count} 处环境地标</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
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
      )}
      </div>
    </div>
  );
};
