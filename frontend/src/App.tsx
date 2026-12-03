import React, { useEffect, useState } from 'react';
import { Bot, FolderTree, GitBranch, Globe, Images, Inbox, Layers, RefreshCw } from 'lucide-react';
import { api } from './api';
import { AgentDrawer } from './components/AgentDrawer';
import { BridgeExplorerView } from './components/BridgeExplorerView';
import { IngestPackView } from './components/IngestPackView';
import { LibraryView } from './components/LibraryView';
import { LineageWorkbench } from './components/LineageWorkbench';
import { RosterView } from './components/RosterView';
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

type Tab = 'bridge' | 'library' | 'hub' | 'lineage' | 'ingest';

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
  const [toast, setToast] = useState<string | null>(null);

  const activeTemplate = templates.find((x) => x.slug === activeSlug) || templates[0] || null;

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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">AS</div>
          <div className="brand-title">Asset Studio</div>
          <select
            className="select"
            style={{ padding: '2px 7px', fontSize: 11.5, marginLeft: 4 }}
            value={activeSlug}
            onChange={(e) => selectTemplate(e.target.value)}
            title="切换官方或自定义行业工作区模板"
          >
            {templates.map((tpl) => (
              <option key={tpl.slug} value={tpl.slug}>
                {tpl.name}{!tpl.is_builtin ? ' ★' : ''}
              </option>
            ))}
          </select>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${tab === 'bridge' ? 'active' : ''}`} onClick={() => setTab('bridge')}>
            <FolderTree size={13} /> {t(lang, 'nav_bridge')}
          </button>
          <button className={`nav-tab ${tab === 'library' ? 'active' : ''}`} onClick={() => setTab('library')}>
            <Images size={13} /> {t(lang, 'nav_library')}
          </button>
          <button className={`nav-tab ${tab === 'hub' ? 'active' : ''}`} onClick={() => setTab('hub')}>
            <Layers size={13} /> {activeTemplate?.hub_title || t(lang, 'nav_roster')}
          </button>
          <button className={`nav-tab ${tab === 'lineage' ? 'active' : ''}`} onClick={() => setTab('lineage')}>
            <GitBranch size={13} /> {activeTemplate?.compare_title || t(lang, 'nav_lineage')}
          </button>
          <button className={`nav-tab ${tab === 'ingest' ? 'active' : ''}`} onClick={() => setTab('ingest')}>
            <Inbox size={13} /> {t(lang, 'nav_ingest')}
          </button>
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
