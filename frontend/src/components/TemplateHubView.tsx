import React, { useEffect, useState } from 'react';
import { ArrowLeft, GitBranch, Layers, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { AssetItem, TemplateEntityItem, TemplateFieldDef, WorkspaceTemplate } from '../types';

interface Props {
  template: WorkspaceTemplate;
  templates: WorkspaceTemplate[];
  entities: TemplateEntityItem[];
  onRefreshTemplates: () => void;
  onRefreshEntities: () => void;
  onSelectTemplateSlug: (slug: string) => void;
  onOpenLineage: (assetId: number, compareId?: number) => void;
  onNotify: (msg: string) => void;
}

export const TemplateHubView: React.FC<Props> = ({
  template,
  templates,
  entities,
  onRefreshTemplates,
  onRefreshEntities,
  onSelectTemplateSlug,
  onOpenLineage,
  onNotify,
}) => {
  const [selected, setSelected] = useState<TemplateEntityItem | null>(null);
  const [entityAssets, setEntityAssets] = useState<AssetItem[]>([]);
  const [creatingEntity, setCreatingEntity] = useState(false);

  // Entity creation form
  const [entCode, setEntCode] = useState('');
  const [entName, setEntName] = useState('');
  const [entSub, setEntSub] = useState('');
  const [entAttrs, setEntAttrs] = useState<Record<string, string>>({});
  const [entNotes, setEntNotes] = useState('');

  // Custom Template Manager Modal
  const [showTplModal, setShowTplModal] = useState(false);
  const [tplEditId, setTplEditId] = useState<number | null>(null);
  const [tplName, setTplName] = useState('');
  const [tplHubTitle, setTplHubTitle] = useState('');
  const [tplEntityLabel, setTplEntityLabel] = useState('');
  const [tplCompareTitle, setTplCompareTitle] = useState('方案对比台');
  const [tplDefaultView, setTplDefaultView] = useState('masonry');
  const [tplFieldsText, setTplFieldsText] = useState('');

  useEffect(() => {
    setSelected(null);
  }, [template.slug]);

  useEffect(() => {
    if (!selected) return;
    api
      .getAssets({ entity_id: selected.id, limit: 200 })
      .then((res) => setEntityAssets(res.items))
      .catch(() => setEntityAssets([]));
  }, [selected?.id]);

  useEffect(() => {
    if (!showTplModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        setShowTplModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showTplModal]);

  const handleSaveEntity = async () => {
    if (!entName.trim()) {
      onNotify(`请填写${template.entity_label}名称`);
      return;
    }
    try {
      await api.saveTemplateEntity(template.slug, {
        code: entCode.trim() || String(entities.length + 1).padStart(2, '0'),
        name: entName.trim(),
        subtitle: entSub.trim(),
        attrs: entAttrs,
        notes: entNotes.trim(),
      });
      setCreatingEntity(false);
      setEntCode('');
      setEntName('');
      setEntSub('');
      setEntAttrs({});
      setEntNotes('');
      onRefreshEntities();
      onNotify(`已新建${template.entity_label}`);
    } catch (e: any) {
      onNotify(`保存失败: ${e.message}`);
    }
  };

  const handleDeleteEntity = async (eItem: TemplateEntityItem, ev: React.MouseEvent) => {
    ev.stopPropagation();
    if (!window.confirm(`移除「${eItem.name}」（不会影响原图文件），确认？`)) return;
    await api.deleteTemplateEntity(eItem.id);
    if (selected?.id === eItem.id) setSelected(null);
    onRefreshEntities();
    onNotify(`已删除「${eItem.name}」`);
  };

  const openNewTemplate = () => {
    setTplEditId(null);
    setTplName('');
    setTplHubTitle('');
    setTplEntityLabel('');
    setTplCompareTitle('方案对比台');
    setTplDefaultView('masonry');
    setTplFieldsText('品类, 材质, 风格, 阶段');
    setShowTplModal(true);
  };

  const openEditTemplate = (tpl: WorkspaceTemplate) => {
    setTplEditId(tpl.id);
    setTplName(tpl.name);
    setTplHubTitle(tpl.hub_title);
    setTplEntityLabel(tpl.entity_label);
    setTplCompareTitle(tpl.compare_title);
    setTplDefaultView(tpl.default_view);
    setTplFieldsText(tpl.fields.map((f) => f.label).join(', '));
    setShowTplModal(true);
  };

  const handleSaveTemplate = async () => {
    if (!tplName.trim() || !tplHubTitle.trim() || !tplEntityLabel.trim()) {
      onNotify('请填写模板名称、图鉴名称与分类对象名');
      return;
    }
    const fields: TemplateFieldDef[] = tplFieldsText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((label, idx) => ({
        key: `field_${idx + 1}`,
        label,
        placeholder: `输入${label}...`,
      }));
    try {
      const res = await api.saveTemplate({
        id: tplEditId ?? undefined,
        name: tplName.trim(),
        hub_title: tplHubTitle.trim(),
        entity_label: tplEntityLabel.trim(),
        compare_title: tplCompareTitle.trim() || '方案对比台',
        default_view: tplDefaultView,
        fields,
      });
      setShowTplModal(false);
      onRefreshTemplates();
      if (res.slug) onSelectTemplateSlug(res.slug);
      onNotify(`模板「${tplName.trim()}」已保存并启用`);
    } catch (e: any) {
      onNotify(`保存模板失败: ${e.message}`);
    }
  };

  if (selected) {
    return (
      <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button className="btn btn-sm" onClick={() => setSelected(null)}>
              <ArrowLeft size={14} /> 返回{template.hub_title}
            </button>
            <span className="chip chip-accent">#{selected.code}</span>
            <h2 style={{ margin: 0, fontSize: 18 }}>{selected.name}</h2>
            <span style={{ color: 'var(--text-muted)' }}>{selected.subtitle}</span>
          </div>
          {entityAssets.length >= 2 && (
            <button
              className="btn btn-primary btn-sm"
              onClick={() => onOpenLineage(entityAssets[0].id, entityAssets[1].id)}
            >
              <GitBranch size={13} /> 在{template.compare_title}对比前两张
            </button>
          )}
        </div>

        <div className="section-box">
          <div className="section-label">{template.name} · 专属属性档案</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
            {template.fields.map((f) => (
              <div key={f.key} style={{ background: 'var(--bg)', padding: '8px 10px', borderRadius: 7, border: '1px solid var(--border)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{f.label}</div>
                <div style={{ marginTop: 3, fontWeight: 500 }}>{selected.attrs?.[f.key] || '-'}</div>
              </div>
            ))}
          </div>
          {selected.notes && <div style={{ color: 'var(--text-muted)', marginTop: 4 }}>{selected.notes}</div>}
        </div>

        <div className="section-box">
          <div className="section-label">已关联素材（{entityAssets.length} 项）</div>
          {entityAssets.length === 0 ? (
            <div style={{ color: 'var(--text-dim)', padding: '18px 0' }}>
              暂无关联素材。您可以在「素材库」中将任意图片/视频直接拖入左侧「{selected.name}」，或在右侧属性栏关联。
            </div>
          ) : (
            <div className="grid-cards">
              {entityAssets.map((a) => (
                <div key={a.id} className="card" onClick={() => onOpenLineage(a.id)} style={{ cursor: 'pointer' }}>
                  <div className="thumb-wrap">
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" />
                  </div>
                  <div className="card-body">
                    <div className="card-title">{a.filename}</div>
                    <div className="card-meta">
                      <span>{a.width}×{a.height}</span>
                      <span>{a.status}</span>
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
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>{template.hub_title}</h2>
            <span className="chip chip-accent">{template.name}</span>
            {!template.is_builtin && <span className="chip chip-violet">用户自定义模板</span>}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
            当前模板专属维度：{template.fields.map((f) => f.label).join(' · ') || '通用'}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn btn-sm"
            onClick={async () => {
              const r = await api.applyPresetTags(template.slug);
              onNotify(`已载入「${template.name}」推荐标签（新增 ${r.inserted} 个）`);
              onRefreshTemplates();
            }}
          >
            <Sparkles size={13} /> 载入行业标签
          </button>
          <button className="btn btn-sm" onClick={() => openEditTemplate(template)}>
            <Settings2 size={13} /> 编辑当前模板
          </button>
          <button className="btn btn-sm" onClick={openNewTemplate}>
            <Layers size={13} /> + 新建自定义模板
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setCreatingEntity((v) => !v)}>
            <Plus size={13} /> 新建{template.entity_label}
          </button>
        </div>
      </div>

      {/* Inline New Entity Form */}
      {creatingEntity && (
        <div className="section-box" style={{ gap: 10 }}>
          <div className="section-label">
            <span>新建 {template.entity_label}（{template.name}）</span>
            <button className="icon-btn" onClick={() => setCreatingEntity(false)}><X size={13} /></button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 1.2fr', gap: 8 }}>
            <input className="input" placeholder="编号 (如 01)" value={entCode} onChange={(e) => setEntCode(e.target.value)} />
            <input className="input" placeholder={`${template.entity_label}名称（必填）`} value={entName} onChange={(e) => setEntName(e.target.value)} />
            <input className="input" placeholder="简短定位/副标题" value={entSub} onChange={(e) => setEntSub(e.target.value)} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
            {template.fields.map((f) => (
              <input
                key={f.key}
                className="input"
                placeholder={`${f.label}：${f.placeholder}`}
                value={entAttrs[f.key] || ''}
                onChange={(e) => setEntAttrs((prev) => ({ ...prev, [f.key]: e.target.value }))}
              />
            ))}
          </div>
          <input className="input" placeholder="补充说明/设计备注..." value={entNotes} onChange={(e) => setEntNotes(e.target.value)} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button className="btn btn-sm" onClick={() => setCreatingEntity(false)}>取消</button>
            <button className="btn btn-primary btn-sm" onClick={handleSaveEntity}>创建{template.entity_label}</button>
          </div>
        </div>
      )}

      {/* Entities Grid */}
      {entities.length === 0 ? (
        <div className="section-box" style={{ padding: '42px 20px', alignItems: 'center', textAlign: 'center', color: 'var(--text-muted)' }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>
            还没有创建任何「{template.entity_label}」
          </div>
          <div style={{ maxWidth: 480, lineHeight: 1.7 }}>
            点击右上角「新建{template.entity_label}」即可按「{template.name}」的专属字段建立档案；建好后，在「素材库」中可直接把图片、视频或参考图拖入对应{template.entity_label}。
          </div>
        </div>
      ) : (
        <div className="grid-cards">
          {entities.map((eItem) => (
            <div key={eItem.id} className="card" onClick={() => setSelected(eItem)} style={{ cursor: 'pointer' }}>
              <div className="thumb-wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {eItem.cover_thumb ? (
                  <img src={eItem.cover_thumb} alt={eItem.name} loading="lazy" />
                ) : (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>{template.entity_label} · {eItem.asset_count} 素材</div>
                )}
                <div className="thumb-badges">
                  <span className="chip chip-accent">#{eItem.code || eItem.id}</span>
                  <span className="chip">{eItem.asset_count} 项</span>
                </div>
              </div>
              <div className="card-body">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div className="card-title">{eItem.name}</div>
                  <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={(ev) => handleDeleteEntity(eItem, ev)}>
                    <Trash2 size={12} />
                  </button>
                </div>
                {eItem.subtitle && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{eItem.subtitle}</div>}
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
                  {template.fields.slice(0, 3).map((f) =>
                    eItem.attrs?.[f.key] ? (
                      <span key={f.key} className="chip" style={{ fontSize: 10 }}>
                        {f.label}: {eItem.attrs[f.key]}
                      </span>
                    ) : null
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Custom Template Builder Modal */}
      {showTplModal && (
        <div className="agent-drawer-backdrop" onClick={() => setShowTplModal(false)} style={{ alignItems: 'center', justifyContent: 'center' }}>
          <div className="section-box" role="dialog" aria-modal="true" style={{ width: 480, maxWidth: '94vw', background: '#141722', padding: 18, gap: 10 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <b style={{ fontSize: 14 }}>{tplEditId ? '编辑工作区模板' : '新建用户自定义模板'}</b>
              <button className="icon-btn" onClick={() => setShowTplModal(false)}><X size={15} /></button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              定义您自己岗位的专属界面术语和字段（如：平面海报、摄影布光、UI组件库、珠宝设计等）。
            </div>
            <input className="input" placeholder="模板名称（如 摄影布光 / 珠宝设计）" value={tplName} onChange={(e) => setTplName(e.target.value)} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input className="input" placeholder="顶部图鉴页名（如 样片系列库）" value={tplHubTitle} onChange={(e) => setTplHubTitle(e.target.value)} />
              <input className="input" placeholder="分类对象名（如 拍摄主题）" value={tplEntityLabel} onChange={(e) => setTplEntityLabel(e.target.value)} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input className="input" placeholder="对比台名称（如 成片对比台）" value={tplCompareTitle} onChange={(e) => setTplCompareTitle(e.target.value)} />
              <select className="select" value={tplDefaultView} onChange={(e) => setTplDefaultView(e.target.value)}>
                <option value="masonry">默认视图：瀑布流</option>
                <option value="grid">默认视图：规整网格</option>
                <option value="filmstrip">默认视图：胶片条</option>
                <option value="list">默认视图：详细列表</option>
              </select>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', marginBottom: 4 }}>
                专属属性字段（用逗号分隔，将实时显示在素材库右侧栏与档案页）：
              </div>
              <textarea
                className="textarea"
                rows={3}
                placeholder="例如：镜头焦段, 布光方案, 模特/道具, 后期色温"
                value={tplFieldsText}
                onChange={(e) => setTplFieldsText(e.target.value)}
              />
            </div>

            {templates.some((x) => !x.is_builtin) && !tplEditId && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>已建自定义模板：</span>
                {templates
                  .filter((x) => !x.is_builtin)
                  .map((ct) => (
                    <span key={ct.id} className="tag-pill">
                      {ct.name}
                      <button
                        onClick={async () => {
                          await api.deleteTemplate(ct.id);
                          onRefreshTemplates();
                          onNotify(`已删除自定义模板「${ct.name}」`);
                        }}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button className="btn btn-sm" onClick={() => setShowTplModal(false)}>取消</button>
              <button className="btn btn-primary btn-sm" onClick={handleSaveTemplate}>保存并切换使用</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
