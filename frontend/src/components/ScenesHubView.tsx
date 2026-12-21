import React, { useEffect, useMemo, useState } from 'react';
import { Globe, Images, MapPin, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { AssetItem, WorldLocationItem, WorldSummary } from '../types';

interface Props {
  onOpenLineage: (assetId: number) => void;
  onNotify: (msg: string) => void;
}

const WORLD_LINE_CODES = ['WL-I', 'WL-II', 'WL-III', 'WL-IV', 'WL-V', 'SP-X'];

export const ScenesHubView: React.FC<Props> = ({ onOpenLineage, onNotify }) => {
  const [worlds, setWorlds] = useState<WorldSummary[]>([]);
  const [locations, setLocations] = useState<WorldLocationItem[]>([]);
  const [sceneAssets, setSceneAssets] = useState<AssetItem[]>([]);
  const [activeWorldId, setActiveWorldId] = useState<number | 'all'>('all');
  const [q, setQ] = useState('');

  // Quick add landmark (foreign-keyed to existing `worlds` table — no duplicate world storage!)
  const [showAdd, setShowAdd] = useState(false);
  const [newWorldId, setNewWorldId] = useState<string>('');
  const [newWorldName, setNewWorldName] = useState<string>('');
  const [creatingWorld, setCreatingWorld] = useState(false);
  const [newWlCode, setNewWlCode] = useState<string>('WL-I');
  const [newName, setNewName] = useState('');
  const [newAtmos, setNewAtmos] = useState('');
  const [newDesc, setNewDesc] = useState('');

  const loadAll = async () => {
    try {
      const [ws, locs, assetsResp] = await Promise.all([
        api.getWorlds(),
        api.getAllWorldLocations(),
        api.getAssets({ asset_type: 'wallpaper', limit: 120 }),
      ]);
      setWorlds(ws);
      setLocations(locs);
      setSceneAssets(assetsResp.items);
      if (!newWorldId && ws.length > 0) setNewWorldId(String(ws[0].id));
    } catch (e: any) {
      onNotify(`加载场景库失败: ${e.message}`);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const filteredLocations = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return locations.filter((l) => {
      if (activeWorldId !== 'all' && l.world_id !== activeWorldId) return false;
      if (!kw) return true;
      return (
        l.name.toLowerCase().includes(kw) ||
        l.world_name.toLowerCase().includes(kw) ||
        l.world_line_code.toLowerCase().includes(kw) ||
        l.atmosphere.toLowerCase().includes(kw) ||
        l.description.toLowerCase().includes(kw)
      );
    });
  }, [locations, activeWorldId, q]);

  const filteredAssets = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const activeWorld = activeWorldId !== 'all' ? worlds.find((w) => w.id === activeWorldId) : null;
    return sceneAssets.filter((a) => {
      if (activeWorld) {
        const wKey = activeWorld.name.slice(0, 4).toLowerCase();
        const hay = `${a.filename} ${a.folder_name} ${a.stack_key}`.toLowerCase();
        const wlMatch = filteredLocations.some(
          (l) => l.world_line_code && hay.includes(l.world_line_code.toLowerCase())
        );
        if (!hay.includes(wKey) && !wlMatch) {
          // Keep broad match if folder contains scenes-master
          if (!hay.includes('scene')) return false;
        }
      }
      if (!kw) return true;
      return (
        a.filename.toLowerCase().includes(kw) ||
        a.folder_name.toLowerCase().includes(kw) ||
        a.stack_key.toLowerCase().includes(kw)
      );
    });
  }, [sceneAssets, activeWorldId, worlds, filteredLocations, q]);

  const handleCreateWorld = async () => {
    if (!newWorldName.trim()) return onNotify('请填写作品 / 世界观名称');
    setCreatingWorld(true);
    try {
      const res = await api.saveWorld({
        name: newWorldName.trim(),
        era: '',
        environment_desc: '',
        art_direction: '',
      });
      setNewWorldName('');
      await loadAll();
      if (res && (res as any).id) setNewWorldId(String((res as any).id));
      onNotify('已创建作品世界观，现在可以添加场景地标');
    } catch (e: any) {
      onNotify(`创建世界观失败: ${e.message}`);
    } finally {
      setCreatingWorld(false);
    }
  };

  const handleAddLocation = async () => {
    if (!newWorldId || !newName.trim()) return onNotify('请选择所属世界观并填写场景地标名称');
    try {
      await api.addWorldLocation(Number(newWorldId), {
        name: newName.trim(),
        world_line_code: newWlCode,
        atmosphere: newAtmos.trim(),
        description: newDesc.trim(),
      });
      setNewName('');
      setNewAtmos('');
      setNewDesc('');
      setShowAdd(false);
      await loadAll();
      onNotify('已添加场景地标（已关联至对应世界观）');
    } catch (e: any) {
      onNotify(`添加失败: ${e.message}`);
    }
  };

  return (
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>场景与世界观地标库（{locations.length} 处地标 · {sceneAssets.length} 张场景图）</h2>
          <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            直接关联「作品 / 世界观」单一数据源，按世界线（WL-I ~ WL-V）与氛围管理场景地标和环境原画
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ position: 'relative', width: 210 }}>
            <Search size={13} style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-dim)' }} />
            <input
              className="input"
              style={{ width: '100%', padding: '5px 10px 5px 27px', fontSize: 12 }}
              placeholder="搜索地标、世界线、氛围…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => setShowAdd((v) => !v)}>
            <Plus size={13} /> 新增场景地标
          </button>
        </div>
      </div>

      {/* World / World-Line Filter Bar */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          className={`btn btn-sm ${activeWorldId === 'all' ? 'btn-primary' : ''}`}
          onClick={() => setActiveWorldId('all')}
        >
          全部世界观 ({locations.length})
        </button>
        {worlds.map((w) => (
          <button
            key={w.id}
            className={`btn btn-sm ${activeWorldId === w.id ? 'btn-primary' : ''}`}
            onClick={() => setActiveWorldId(w.id)}
          >
            <Globe size={12} /> {w.name} ({w.location_count})
          </button>
        ))}
      </div>

      {showAdd && (
        <div className="section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="section-label"><span>新增场景地标（外键关联已有世界观）</span></div>
          {worlds.length === 0 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>还没有世界观，先创建一个：</span>
              <input
                className="input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder="作品 / 世界观名称（如：海滨胶片物语）"
                value={newWorldName}
                onChange={(e) => setNewWorldName(e.target.value)}
              />
              <button className="btn btn-sm" disabled={creatingWorld || !newWorldName.trim()} onClick={handleCreateWorld}>
                <Globe size={12} /> 创建世界观
              </button>
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 100px 1.4fr 1.2fr', gap: 8 }}>
            <select className="select" value={newWorldId} onChange={(e) => setNewWorldId(e.target.value)}>
              <option value="">选择所属世界观…</option>
              {worlds.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            <select className="select" value={newWlCode} onChange={(e) => setNewWlCode(e.target.value)}>
              {WORLD_LINE_CODES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input className="input" placeholder="正式地标名（如 SC-11 极光镜面冰湖）" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <input className="input" placeholder="时段/光影氛围（如 黄昏逆光）" value={newAtmos} onChange={(e) => setNewAtmos(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="input" style={{ flex: 1 }} placeholder="环境材质、建筑结构与故事氛围说明…" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
            <button className="btn btn-sm" onClick={() => setShowAdd(false)}>取消</button>
            <button className="btn btn-primary btn-sm" onClick={handleAddLocation}>保存地标</button>
          </div>
        </div>
      )}

      {/* Landmarks Section */}
      <div className="section-box">
        <div className="section-label">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <MapPin size={13} color="var(--accent)" /> 世界观地标设定（{filteredLocations.length} 处）
          </span>
        </div>
        {filteredLocations.length === 0 ? (
          <div style={{ color: 'var(--text-dim)', padding: '14px 0', fontSize: 12.5 }}>
            {locations.length === 0
              ? '还没有场景地标。点右上角「新增场景地标」开始建立你的世界观地标设定。'
              : '当前筛选条件下暂无地标记录。'}
          </div>
        ) : (
          <div className="grid-cards">
            {filteredLocations.map((loc) => (
              <div key={loc.id} className="card">
                {loc.thumb_url && (
                  <div className="thumb-wrap" style={{ height: 124 }}>
                    <img src={loc.thumb_url} alt={loc.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  </div>
                )}
                <div className="card-body" style={{ gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                    <div className="card-title" style={{ fontSize: 13 }}>{loc.name}</div>
                    <button
                      className="icon-btn"
                      style={{ width: 20, height: 20, flexShrink: 0 }}
                      title="删除地标"
                      onClick={async () => {
                        await api.deleteWorldLocation(loc.id);
                        loadAll();
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {loc.world_line_code && <span className="chip chip-accent">{loc.world_line_code}</span>}
                    <span className="chip chip-violet">{loc.world_name}</span>
                    {loc.atmosphere && <span className="chip">{loc.atmosphere}</span>}
                  </div>
                  {loc.description && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>{loc.description}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Scene Wallpapers Gallery */}
      <div className="section-box">
        <div className="section-label">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Images size={13} color="var(--accent-2)" /> 场景原画与环境壁纸（显示 {Math.min(60, filteredAssets.length)} / {filteredAssets.length} 张）
          </span>
        </div>
        <div className="grid-cards">
          {filteredAssets.slice(0, 60).map((a) => (
            <div key={a.id} className="card" onClick={() => onOpenLineage(a.id)} style={{ cursor: 'pointer' }}>
              <div className="thumb-wrap" style={{ height: 130 }}>
                <img src={a.thumb_url} alt={a.filename} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                <div className="thumb-badges">
                  {a.status === 'final' && (
                    <span className="chip chip-final" style={{ background: 'rgba(10,12,18,0.82)' }}>定稿</span>
                  )}
                </div>
              </div>
              <div className="card-body" style={{ padding: 8 }}>
                <div className="card-title" style={{ fontSize: 11.5 }}>{a.filename}</div>
                <div className="card-meta" style={{ fontSize: 10 }}>
                  <span>{a.folder_name}</span>
                  <span>{a.width}×{a.height}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
