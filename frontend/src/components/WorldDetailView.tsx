import React, { useEffect, useState } from 'react';
import { ArrowLeft, Globe, MapPin, Plus, Trash2, Users, Images } from 'lucide-react';
import { api } from '../api';
import type { CharacterItem, WorldDetail } from '../types';

interface Props {
  worldId: number;
  allCharacters: CharacterItem[];
  onBack: () => void;
  onSelectCharacter: (charId: number) => void;
  onOpenLineage: (assetId: number) => void;
  onNotify: (msg: string) => void;
  onWorldsChanged: () => void;
}

const REL_COLORS = ['#67E8F9', '#F472B6', '#FBBF24', '#34D399', '#A78BFA', '#FB7185'];

/** 安全渲染关系 note 中的 `**...**` 粗体标记（不改写库内原文，不使用 innerHTML） */
function renderInlineBold(text: string): React.ReactNode {
  if (!text.includes('**')) return text;
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={idx} style={{ color: '#f8fafc', fontWeight: 600 }}>
        {part.slice(2, -2)}
      </strong>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const WorldDetailView: React.FC<Props> = ({
  worldId,
  allCharacters,
  onBack,
  onSelectCharacter,
  onOpenLineage,
  onNotify,
  onWorldsChanged,
}) => {
  const [detail, setDetail] = useState<WorldDetail | null>(null);
  const [tab, setTab] = useState<'cast' | 'env' | 'assets'>('cast');
  const [factionFilter, setFactionFilter] = useState<string>('all');

  const [addCharId, setAddCharId] = useState<string>('');
  const [addFaction, setAddFaction] = useState<string>('');
  const [addRole, setAddRole] = useState<string>('');

  const [relFrom, setRelFrom] = useState<string>('');
  const [relTo, setRelTo] = useState<string>('');
  const [relLabel, setRelLabel] = useState<string>('');
  const [relNote, setRelNote] = useState<string>('');
  const [relColor, setRelColor] = useState<string>(REL_COLORS[0]);

  const [locName, setLocName] = useState('');
  const [locAtmos, setLocAtmos] = useState('');
  const [locDesc, setLocDesc] = useState('');

  const load = async () => {
    try {
      const d = await api.getWorldDetail(worldId);
      setDetail(d);
    } catch (e: any) {
      onNotify(`加载作品详情失败: ${e.message}`);
    }
  };

  useEffect(() => {
    load();
  }, [worldId]);

  if (!detail) {
    return <div className="scroll-area" style={{ color: 'var(--text-muted)' }}>加载作品世界观中…</div>;
  }

  const { world, members, locations, relations, assets } = detail;
  const memberIds = new Set(members.map((m) => m.character_id));
  const availableChars = allCharacters.filter((c) => !memberIds.has(c.id));
  const factions = Array.from(new Set(members.map((m) => m.faction).filter(Boolean)));
  const visibleMembers = factionFilter === 'all' ? members : members.filter((m) => m.faction === factionFilter);

  const svgW = 760;
  const svgH = 340;
  const cx = svgW / 2;
  const cy = svgH / 2;
  const rx = Math.min(280, Math.max(130, members.length * 36));
  const ry = Math.min(125, Math.max(90, members.length * 18));
  const nodePos = new Map<number, { x: number; y: number }>();
  members.forEach((m, idx) => {
    const angle = (2 * Math.PI * idx) / Math.max(1, members.length) - Math.PI / 2;
    nodePos.set(m.character_id, {
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    });
  });

  const handleAddMember = async () => {
    if (!addCharId) return;
    try {
      await api.updateWorldMember(world.id, {
        character_id: Number(addCharId),
        faction: addFaction.trim(),
        role_in_world: addRole.trim(),
      });
      setAddCharId('');
      setAddFaction('');
      setAddRole('');
      await load();
      onWorldsChanged();
      onNotify('已将角色加入本作品');
    } catch (e: any) {
      onNotify(`添加失败: ${e.message}`);
    }
  };

  const handleRemoveMember = async (cid: number) => {
    await api.updateWorldMember(world.id, { character_id: cid, action: 'remove' });
    await load();
    onWorldsChanged();
    onNotify('已移出作品');
  };

  const handleAddRelation = async () => {
    if (!relFrom || !relTo || !relLabel.trim()) return onNotify('请选择两位角色并填写关系名称');
    try {
      await api.addWorldRelation(world.id, {
        from_character_id: Number(relFrom),
        to_character_id: Number(relTo),
        relation_label: relLabel.trim(),
        note: relNote.trim(),
        color: relColor,
      });
      setRelLabel('');
      setRelNote('');
      await load();
      onWorldsChanged();
      onNotify('已建立人物关系连线');
    } catch (e: any) {
      onNotify(`建立关系失败: ${e.message}`);
    }
  };

  const handleAddLocation = async () => {
    if (!locName.trim()) return onNotify('请填写生活环境或地标名称');
    try {
      await api.addWorldLocation(world.id, {
        name: locName.trim(),
        atmosphere: locAtmos.trim(),
        description: locDesc.trim(),
      });
      setLocName('');
      setLocAtmos('');
      setLocDesc('');
      await load();
      onWorldsChanged();
      onNotify('已添加生活环境 / 地标');
    } catch (e: any) {
      onNotify(`添加地标失败: ${e.message}`);
    }
  };

  return (
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="btn btn-sm" onClick={onBack}>
            <ArrowLeft size={14} /> 返回作品与角色
          </button>
          <span className="chip chip-accent">
            <Globe size={11} /> 作品世界观
          </span>
          <h2 style={{ margin: 0, fontSize: 18 }}>{world.name}</h2>
          {world.era && <span className="chip chip-violet">{world.era}</span>}
        </div>

        <div className="segmented">
          <button className={tab === 'cast' ? 'active' : ''} onClick={() => setTab('cast')}>
            <Users size={13} /> 群像与关系网 ({members.length})
          </button>
          <button className={tab === 'env' ? 'active' : ''} onClick={() => setTab('env')}>
            <MapPin size={13} /> 世界观与环境 ({locations.length})
          </button>
          <button className={tab === 'assets' ? 'active' : ''} onClick={() => setTab('assets')}>
            <Images size={13} /> 作品全部素材 ({assets.length})
          </button>
        </div>
      </div>

      {(world.environment_desc || world.art_direction) && (
        <div
          className="section-box"
          style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, padding: '10px 14px' }}
        >
          <div>
            <div style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 600, marginBottom: 3 }}>时代与生活环境</div>
            <div style={{ fontSize: 12.5, color: 'var(--text)' }}>
              {world.era ? `${world.era} · ` : ''}
              {world.environment_desc || '暂无环境描述'}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--accent-2)', fontWeight: 600, marginBottom: 3 }}>统一美术基调</div>
            <div style={{ fontSize: 12.5, color: 'var(--text)' }}>{world.art_direction || '暂无美术基调说明'}</div>
          </div>
        </div>
      )}

      {tab === 'cast' && (
        <>
          <div className="section-box">
            <div className="section-label">
              <span>同作品角色群像并排检视（对比画风统一性 / 剪影 / 主配色）</span>
              {factions.length > 0 && (
                <select
                  className="select"
                  style={{ padding: '3px 8px', fontSize: 11.5 }}
                  value={factionFilter}
                  onChange={(e) => setFactionFilter(e.target.value)}
                >
                  <option value="all">全部阵营/群体</option>
                  {factions.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              )}
            </div>

            {visibleMembers.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', padding: '16px 0', fontSize: 12.5 }}>
                暂未添加同作品角色，请在下方选择角色归入本作品。
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 6 }}>
                {visibleMembers.map((m) => (
                  <div
                    key={m.character_id}
                    className="card"
                    style={{ width: 210, flexShrink: 0, cursor: 'pointer' }}
                    onClick={() => onSelectCharacter(m.character_id)}
                  >
                    <div className="thumb-wrap" style={{ height: 140 }}>
                      {m.canonical_thumb ? (
                        <img src={m.canonical_thumb} alt={m.name_zh} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-dim)' }}>待绑定定妆图</div>
                      )}
                      <div className="thumb-badges">
                        <span className="chip chip-accent" style={{ background: 'rgba(10,12,18,0.82)' }}>#{m.code}</span>
                        {m.faction && <span className="chip chip-violet" style={{ background: 'rgba(10,12,18,0.82)' }}>{m.faction}</span>}
                      </div>
                    </div>
                    <div className="card-body" style={{ padding: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div className="card-title" style={{ fontSize: 12.5 }}>{m.name_zh}</div>
                        <button
                          className="icon-btn"
                          style={{ width: 20, height: 20 }}
                          title="移出本作品"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveMember(m.character_id);
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{m.role_in_world || m.archetype}</div>
                      {m.palette.length > 0 && (
                        <div className="swatch-row" style={{ marginTop: 4 }}>
                          {m.palette.slice(0, 5).map((hex) => (
                            <span key={hex} className="swatch" style={{ background: hex }} title={hex} />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <select className="select" style={{ minWidth: 180 }} value={addCharId} onChange={(e) => setAddCharId(e.target.value)}>
                <option value="">+ 选择已有角色归入本作品…</option>
                {availableChars.map((c) => (
                  <option key={c.id} value={c.id}>#{c.code} {c.name_zh} ({c.name_en})</option>
                ))}
              </select>
              <input className="input" style={{ width: 150 }} placeholder="阵营/群体（如 摄影部）" value={addFaction} onChange={(e) => setAddFaction(e.target.value)} />
              <input className="input" style={{ width: 160 }} placeholder="定位（如 主角 / 宿敌）" value={addRole} onChange={(e) => setAddRole(e.target.value)} />
              <button className="btn btn-primary btn-sm" disabled={!addCharId} onClick={handleAddMember}>
                <Plus size={13} /> 归入作品
              </button>
            </div>
          </div>

          <div className="section-box">
            <div className="section-label">
              <span>人物关系图谱（点击头像直达角色详情 · 共 {relations.length} 条关系）</span>
            </div>

            {members.length < 2 ? (
              <div style={{ color: 'var(--text-dim)', padding: '18px 0', fontSize: 12.5 }}>
                至少归入 2 位角色后，即可在此绘制可视化的同时代人物关系网。
              </div>
            ) : (
              <div style={{ background: '#0b0d14', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden', display: 'flex', justifyContent: 'center' }}>
                <svg viewBox={`0 0 ${svgW} ${svgH}`} style={{ width: '100%', maxWidth: 820, height: 340 }}>
                  {relations.map((r) => {
                    const p1 = nodePos.get(r.from_character_id);
                    const p2 = nodePos.get(r.to_character_id);
                    if (!p1 || !p2) return null;
                    const mx = (p1.x + p2.x) / 2;
                    const my = (p1.y + p2.y) / 2;
                    return (
                      <g key={r.id}>
                        <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke={r.color || '#67E8F9'} strokeWidth={2} strokeOpacity={0.75} />
                        <rect x={mx - 36} y={my - 11} width={72} height={22} rx={11} fill="#141824" stroke={r.color || '#67E8F9'} strokeWidth={1} />
                        <text x={mx} y={my + 4} textAnchor="middle" fill="#f8fafc" fontSize={11} fontWeight={500}>{r.relation_label}</text>
                      </g>
                    );
                  })}
                  {members.map((m) => {
                    const pos = nodePos.get(m.character_id);
                    if (!pos) return null;
                    return (
                      <g key={m.character_id} transform={`translate(${pos.x}, ${pos.y})`} style={{ cursor: 'pointer' }} onClick={() => onSelectCharacter(m.character_id)}>
                        <circle r={28} fill="#181c28" stroke="#67E8F9" strokeWidth={2} />
                        <clipPath id={`clip-char-${m.character_id}`}><circle r={26} /></clipPath>
                        {m.canonical_thumb ? (
                          <image href={m.canonical_thumb} x={-26} y={-26} width={52} height={52} preserveAspectRatio="xMidYMid slice" clipPath={`url(#clip-char-${m.character_id})`} />
                        ) : (
                          <text y={4} textAnchor="middle" fill="#cbd5e1" fontSize={12}>#{m.code}</text>
                        )}
                        <rect x={-40} y={32} width={80} height={18} rx={6} fill="rgba(15,18,28,0.9)" />
                        <text y={44} textAnchor="middle" fill="#f1f5f9" fontSize={11} fontWeight={600}>{m.name_zh}</text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {members.length >= 2 && (
              <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="select" value={relFrom} onChange={(e) => setRelFrom(e.target.value)}>
                  <option value="">角色 A…</option>
                  {members.map((m) => <option key={m.character_id} value={m.character_id}>{m.name_zh}</option>)}
                </select>
                <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>↔</span>
                <select className="select" value={relTo} onChange={(e) => setRelTo(e.target.value)}>
                  <option value="">角色 B…</option>
                  {members.map((m) => <option key={m.character_id} value={m.character_id}>{m.name_zh}</option>)}
                </select>
                <input className="input" style={{ width: 130 }} placeholder="关系（如 青梅竹马）" value={relLabel} onChange={(e) => setRelLabel(e.target.value)} />
                <input className="input" style={{ width: 170 }} placeholder="关系备注（可选）" value={relNote} onChange={(e) => setRelNote(e.target.value)} />
                <div style={{ display: 'flex', gap: 4 }}>
                  {REL_COLORS.map((hex) => (
                    <button key={hex} type="button" onClick={() => setRelColor(hex)} style={{ width: 16, height: 16, borderRadius: '50%', background: hex, border: relColor === hex ? '2px solid #fff' : 'none', cursor: 'pointer' }} />
                  ))}
                </div>
                <button className="btn btn-primary btn-sm" onClick={handleAddRelation}><Plus size={13} /> 添加关系</button>
              </div>
            )}

            {relations.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {relations.map((r) => (
                  <span key={r.id} className="chip" style={{ borderColor: r.color, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span>
                      {r.from_name} — <b style={{ color: r.color }}>{r.relation_label}</b> — {r.to_name}
                      {r.note ? <>（{renderInlineBold(r.note)}）</> : ''}
                    </span>
                    <button type="button" style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: 0 }} onClick={async () => { await api.deleteWorldRelation(r.id); load(); onWorldsChanged(); }}>×</button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'env' && (
        <div className="section-box">
          <div className="section-label"><span>生活环境与标志性场景地标（{locations.length} 处）</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.6fr auto', gap: 6, marginBottom: 12 }}>
            <input className="input" placeholder="地标/环境名（如 镰仓旧车站天台）" value={locName} onChange={(e) => setLocName(e.target.value)} />
            <input className="input" placeholder="时段/氛围（如 黄昏逆光 · 海风）" value={locAtmos} onChange={(e) => setLocAtmos(e.target.value)} />
            <input className="input" placeholder="环境特征、建筑材质、日常活动说明…" value={locDesc} onChange={(e) => setLocDesc(e.target.value)} />
            <button className="btn btn-primary btn-sm" onClick={handleAddLocation}><Plus size={13} /> 添加环境</button>
          </div>

          {locations.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', padding: '16px 0', fontSize: 12.5 }}>暂未记录该作品的生活环境与地标，添加后可直观呈现角色生活的物理空间。</div>
          ) : (
            <div className="grid-cards">
              {locations.map((loc) => (
                <div key={loc.id} className="card">
                  {loc.thumb_url && (
                    <div className="thumb-wrap" style={{ height: 130 }}>
                      <img src={loc.thumb_url} alt={loc.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </div>
                  )}
                  <div className="card-body">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div className="card-title">{loc.name}</div>
                      <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={async () => { await api.deleteWorldLocation(loc.id); load(); onWorldsChanged(); }}><Trash2 size={12} /></button>
                    </div>
                    {loc.atmosphere && <span className="chip chip-accent" style={{ alignSelf: 'flex-start', marginTop: 2 }}>{loc.atmosphere}</span>}
                    {loc.description && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{loc.description}</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'assets' && (
        <div className="section-box">
          <div className="section-label"><span>作品全部关联素材（含单人设定、双人同框与场景壁纸 · 共 {assets.length} 项）</span></div>
          {assets.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', padding: '16px 0', fontSize: 12.5 }}>归入角色后，自动聚合该作品所有出场角色的关联图片。</div>
          ) : (
            <div className="grid-cards">
              {assets.map((a) => (
                <div key={a.id} className="card" onClick={() => onOpenLineage(a.id)} style={{ cursor: 'pointer' }}>
                  <div className="thumb-wrap" style={{ height: 135 }}>
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <div className="thumb-badges">
                      {a.characters.length > 1 && <span className="chip chip-violet" style={{ background: 'rgba(10,12,18,0.82)' }}>{a.characters.length} 人同框</span>}
                      {a.status === 'final' && <span className="chip chip-final" style={{ background: 'rgba(10,12,18,0.82)' }}>定稿</span>}
                    </div>
                  </div>
                  <div className="card-body" style={{ padding: 8 }}>
                    <div className="card-title" style={{ fontSize: 12 }}>{a.filename}</div>
                    <div className="card-meta" style={{ fontSize: 10.5 }}>
                      <span>{a.characters.map((c) => c.name_zh).join(' · ') || a.folder_name}</span>
                      <span>{a.width}×{a.height}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
