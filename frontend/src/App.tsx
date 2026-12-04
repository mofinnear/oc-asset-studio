import React, { useEffect, useState } from 'react';
import { Bot, FileCheck2, FolderTree, GitBranch, Globe, Images, Inbox, Layers, MapPin, Plus, Puzzle, RefreshCw } from 'lucide-react';
import { api } from './api';
import { AgentDrawer } from './components/AgentDrawer';
import { BridgeExplorerView } from './components/BridgeExplorerView';
import { IngestPackView } from './components/IngestPackView';
import { LibraryView } from './components/LibraryView';
import { LineageWorkbench } from './components/LineageWorkbench';
import { ProvenanceView } from './components/ProvenanceView';
import { RosterView } from './components/RosterView';
import { ScenesHubView } from './components/ScenesHubView';
import { TemplateHubView } from './components/TemplateHubView';
import { detectInitialLang, t, type Lang } from './i18n';
import type {
  AiTagSummary,
  CharacterItem,
  CollectionItem,
  SummaryStats,
  TagItem,
  TemplateEntityItem,
  WorkspaceTemplate,
} from './types';

type Tab = 'bridge' | 'library' | 'hub' | 'lineage' | 'provenance' | 'ingest';

export default function App() {
  const [lang, setLang] = useState<Lang>(detectInitialLang);
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>(() => localStorage.getItem('studio_preset') || 'anime_oc');
  const [templateEntities, setTemplateEntities] = useState<TemplateEntityItem[]>([]);

  const [tab, setTab] = useState<Tab>('library');
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [characters, setCharacters] = useState<CharacterItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [aiTags, setAiTags] = useState<AiTagSummary[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [focusAssetId, setFocusAssetId] = useState<number | null>(null);
  const [compareAssetId, setCompareAssetId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [modulesOpen, setModulesOpen] = useState(false);
  const [creatingMod, setCreatingMod] = useState(false);
  const [newModName, setNewModName] = useState('');
  const [newModHub, setNewModHub] = useState('');
  const [newModEntity, setNewModEntity] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const enabledModules = templates.filter((x) => x.enabled);
  const activeTemplate = templates.find((x) => x.slug === activeSlug) || enabledModules[0] || templates[0] || null;

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const refreshCore = async () => {
    try {
      const [s, c, tg, aitg, cols, tpls] = await Promise.all([
        api.getSummary(),
        api.getCharacters(),
        api.getTags(),
        api.getAiTags(),
        api.getCollections(),
        api.getTemplates(),
      ]);
      setSummary(s);
      setCharacters(c);
      setTags(tg);
      setAiTags(aitg);
      setCollections(cols);
      setTemplates(tpls);
    } catch (e: any) {
      notify(`连接后端失败: ${e.message}`);
    }
  };

  const refreshEntities = async (slug = activeSlug) => {
    if (slug === 'anime_oc') {
      setTemplateEntities([]);
      return;
    }
    try {
      const list = await api.getTemplateEntities(slug);
      setTemplateEntities(list);
    } catch {
      setTemplateEntities([]);
    }
  };

  useEffect(() => {
    refreshCore();
  }, []);

  useEffect(() => {
    refreshEntities(activeSlug);
  }, [activeSlug]);

  const changeLang = (next: Lang) => {
    setLang(next);
    localStorage.setItem('studio_lang', next);
  };

  const selectTemplate = (slug: string) => {
    setActiveSlug(slug);
    localStorage.setItem('studio_preset', slug);
    const chosen = templates.find((x) => x.slug === slug);
    if (chosen) {
      notify(`已切换工作区模板：${chosen.name}（${chosen.hub_title}）`);
    }
  };

  const handleQuickScan = async () => {
    setScanning(true);
    try {
      const st = await api.triggerScan();
      notify(`扫描完成 (${st.elapsed_ms}ms)：${st.scanned_files} 文件`);
      await refreshCore();
    } catch (e: any) {
      notify(`扫描失败: ${e.message}`);
    } finally {
      setScanning(false);
    }
  };

  const openLineage = (assetId: number, compareId?: number) => {
    setFocusAssetId(assetId);
    setCompareAssetId(compareId ?? null);
    setTab('lineage');
  };

  const handleToggleModule = async (tpl: WorkspaceTemplate) => {
    const next = !tpl.enabled;
    try {
      await api.toggleTemplate(tpl.id, next);
      await refreshCore();
      if (!next && tab === 'hub' && activeSlug === tpl.slug) {
        setTab('library');
      }
      notify(next ? `已插上模块：${tpl.hub_title}` : `已拔出模块：${tpl.hub_title}（数据保留不丢失）`);
    } catch (e: any) {
      notify(`切换模块失败: ${e.message}`);
    }
  };

  const handleCreateCustomModule = async () => {
    if (!newModName.trim() || !newModHub.trim()) return notify('请填写模块名称与顶栏显示名');
    try {
      const res = await api.saveTemplate({
        name: newModName.trim(),
        hub_title: newModHub.trim(),
        entity_label: newModEntity.trim() || newModHub.trim(),
        fields: [
          { key: 'category', label: '分类', placeholder: '输入分类' },
          { key: 'style', label: '风格/规格', placeholder: '输入风格或规格' },
          { key: 'note', label: '备注', placeholder: '补充说明' },
        ],
      });
      await api.toggleTemplate(res.id, true);
      setNewModName('');
      setNewModHub('');
      setNewModEntity('');
      setCreatingMod(false);
      await refreshCore();
      setActiveSlug(res.slug);
      setTab('hub');
      notify(`已创建并插上自定义模块「${newModHub.trim()}」`);
    } catch (e: any) {
      notify(`创建模块失败: ${e.message}`);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">AS</div>
          <div className="brand-title">Asset Studio</div>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${tab === 'bridge' ? 'active' : ''}`} onClick={() => setTab('bridge')}>
            <FolderTree size={13} /> {t(lang, 'nav_bridge')}
          </button>
          <button className={`nav-tab ${tab === 'library' ? 'active' : ''}`} onClick={() => setTab('library')}>
            <Images size={13} /> {t(lang, 'nav_library')}
          </button>
          {enabledModules.map((mod) => (
            <button
              key={mod.slug}
              className={`nav-tab ${tab === 'hub' && activeSlug === mod.slug ? 'active' : ''}`}
              onClick={() => {
                setActiveSlug(mod.slug);
                localStorage.setItem('studio_preset', mod.slug);
                setTab('hub');
              }}
            >
              {mod.slug === 'scenes' ? <MapPin size={13} /> : <Layers size={13} />} {mod.hub_title}
            </button>
          ))}
          <button className={`nav-tab ${tab === 'lineage' ? 'active' : ''}`} onClick={() => setTab('lineage')}>
            <GitBranch size={13} /> {t(lang, 'nav_lineage')}
          </button>
          <button className={`nav-tab ${tab === 'provenance' ? 'active' : ''}`} onClick={() => setTab('provenance')}>
            <FileCheck2 size={13} /> 创作过程档案
          </button>
          <button className={`nav-tab ${tab === 'ingest' ? 'active' : ''}`} onClick={() => setTab('ingest')}>
            <Inbox size={13} /> {t(lang, 'nav_ingest')}
          </button>
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
          <button
            className={`btn btn-sm ${modulesOpen ? 'btn-primary' : ''}`}
            onClick={() => setModulesOpen((v) => !v)}
            title="热插拔模块插槽：按需开启或隐藏垂直资产库（类似插拔 U 盘，拔出不删数据）"
          >
            <Puzzle size={13} /> 模块 ({enabledModules.length})
          </button>

          {modulesOpen && (
            <div
              style={{
                position: 'fixed',
                top: 50,
                right: 16,
                width: 340,
                maxHeight: '75vh',
                overflowY: 'auto',
                zIndex: 1100,
                borderRadius: 12,
                border: '1px solid rgba(255,255,255,0.14)',
                background: 'rgba(18, 21, 31, 0.98)',
                backdropFilter: 'blur(16px)',
                boxShadow: '0 20px 52px rgba(0,0,0,0.72)',
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#fff' }}>🧩 热插拔模块插槽</div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
                    需要什么库就插上，拔出仅隐藏入口、数据永不丢失
                  </div>
                </div>
                <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setModulesOpen(false)}>✕</button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: tpl.enabled ? 'rgba(103,232,249,0.08)' : 'rgba(255,255,255,0.03)',
                      border: `1px solid ${tpl.enabled ? 'rgba(103,232,249,0.35)' : 'rgba(255,255,255,0.07)'}`,
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: tpl.enabled ? '#fff' : '#94a3b8' }}>
                        {tpl.hub_title}
                        {!tpl.is_builtin && <span style={{ marginLeft: 5, fontSize: 10, color: 'var(--accent)' }}>自定义</span>}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>
                        {tpl.name} · {tpl.entity_count} 项
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${tpl.enabled ? 'btn-primary' : ''}`}
                      style={{ padding: '3px 10px', fontSize: 11, flexShrink: 0 }}
                      onClick={() => handleToggleModule(tpl)}
                    >
                      {tpl.enabled ? '已插上' : '插上'}
                    </button>
                  </div>
                ))}
              </div>

              {creatingMod ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
                  <input className="input" placeholder="模块名称（如：道具与武器库）" value={newModName} onChange={(e) => setNewModName(e.target.value)} />
                  <input className="input" placeholder="顶栏按钮名（如：道具库）" value={newModHub} onChange={(e) => setNewModHub(e.target.value)} />
                  <input className="input" placeholder="单个对象称呼（如：道具）" value={newModEntity} onChange={(e) => setNewModEntity(e.target.value)} />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button className="btn btn-sm" onClick={() => setCreatingMod(false)}>取消</button>
                    <button className="btn btn-primary btn-sm" onClick={handleCreateCustomModule}>创建并插上</button>
                  </div>
                </div>
              ) : (
                <button className="btn btn-sm" onClick={() => setCreatingMod(true)} style={{ justifyContent: 'center' }}>
                  <Plus size={12} /> 自建自定义模块（自制“U盘”）
                </button>
              )}
            </div>
          )}

          <button
            className={`btn btn-sm ${agentOpen ? 'btn-primary' : ''}`}
            onClick={() => setAgentOpen((v) => !v)}
          >
            <Bot size={13} /> {t(lang, 'ai_assistant')}
          </button>
          <button
            className="icon-btn"
            onClick={() => changeLang(lang === 'zh-CN' ? 'en' : lang === 'en' ? 'ja' : 'zh-CN')}
            title="切换语言 (中文 / English / 日本語)"
            style={{ width: 'auto', padding: '0 7px', gap: 4, fontSize: 11.5 }}
          >
            <Globe size={13} />
            {lang === 'zh-CN' ? '中' : lang === 'en' ? 'EN' : '日'}
          </button>
          <button
            className="icon-btn"
            onClick={handleQuickScan}
            disabled={scanning}
            title="增量扫描本地目录"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      <main className="main-body">
        {tab === 'bridge' && (
          <BridgeExplorerView lang={lang} onRefreshLibrary={refreshCore} onNotify={notify} />
        )}
        {tab === 'library' && (
          <LibraryView
            summary={summary}
            characters={characters}
            tags={tags}
            aiTags={aiTags}
            collections={collections}
            lang={lang}
            activeTemplate={activeTemplate}
            templateEntities={templateEntities}
            onRefreshEntities={() => refreshEntities(activeSlug)}
            onOpenLineage={openLineage}
            onRefreshAll={refreshCore}
            onNotify={notify}
          />
        )}
        {tab === 'hub' && activeTemplate && (
          activeTemplate.slug === 'anime_oc' ? (
            <RosterView characters={characters} onOpenLineage={openLineage} onNotify={notify} />
          ) : activeTemplate.slug === 'scenes' ? (
            <ScenesHubView onOpenLineage={openLineage} onNotify={notify} />
          ) : (
            <TemplateHubView
              template={activeTemplate}
              templates={templates}
              entities={templateEntities}
              onRefreshTemplates={refreshCore}
              onRefreshEntities={() => refreshEntities(activeSlug)}
              onSelectTemplateSlug={selectTemplate}
              onOpenLineage={openLineage}
              onNotify={notify}
            />
          )
        )}
        {tab === 'lineage' && (
          <LineageWorkbench
            focusAssetId={focusAssetId}
            initialCompareId={compareAssetId}
            onSelectFocus={(id) => {
              setCompareAssetId(null);
              setFocusAssetId(id);
            }}
            onNotify={notify}
          />
        )}
        {tab === 'provenance' && (
          <ProvenanceView onOpenLineage={openLineage} onNotify={notify} />
        )}
        {tab === 'ingest' && (
          <IngestPackView characters={characters} onNotify={notify} onRefreshAll={refreshCore} />
        )}
      </main>

      <AgentDrawer
        open={agentOpen}
        lang={lang}
        workspacePreset={activeSlug}
        onClose={() => setAgentOpen(false)}
        onLibraryChanged={refreshCore}
        onNotify={notify}
      />

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
