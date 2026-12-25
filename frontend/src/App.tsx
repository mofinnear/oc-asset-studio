import React, { useEffect, useState } from 'react';
import { Bot, FileCheck2, FolderTree, GitBranch, Globe, Images, Inbox, Layers, MapPin, Plus, Puzzle, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { api } from './api';
import { AgentDrawer } from './components/AgentDrawer';
import { BridgeTabs } from './components/BridgeTabs';
import { IngestPackView } from './components/IngestPackView';
import { LibraryView } from './components/LibraryView';
import { LineageWorkbench } from './components/LineageWorkbench';
import { ProvenanceView } from './components/ProvenanceView';
import { RosterView } from './components/RosterView';
import { ScenesHubView } from './components/ScenesHubView';
import { TemplateHubView } from './components/TemplateHubView';
import { detectInitialLang, t, type Lang } from './i18n';
import { installBrowserDropGuard, notifyAssetsChanged, setNativeDropHandler } from './dragdrop';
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

/** 顶栏可隐藏项的 key 集合（顺序即设置面板里的显示顺序） */
const TOPBAR_KEYS = [
  'nav_bridge',
  'nav_library',
  'nav_lineage',
  'nav_provenance',
  'nav_ingest',
  'btn_modules',
  'btn_agent',
  'btn_lang',
  'btn_refresh',
] as const;

/** 模块页签（角色图鉴 / 场景库 / 自定义模块）各自单独一个 key，slug 决定 */
const modTopbarKey = (slug: string) => `nav_mod_${slug}`;

/** 默认显示核心工作流入口：文件浏览 / 素材库 / 角色图鉴 / 演进对比台 / 扫描打包 */
const TOPBAR_DEFAULT_KEYS: string[] = [
  'nav_bridge',
  'nav_library',
  'nav_mod_anime_oc',
  'nav_lineage',
  'nav_ingest',
  'btn_refresh',
];

const TOPBAR_STORE_KEY = 'studio_topbar_items';

const isKnownTopbarKey = (k: string) =>
  (TOPBAR_KEYS as readonly string[]).includes(k) || k.startsWith('nav_mod_');

/** 读取本地保存的可见项；读不到或值非法时回落到默认。全勾掉时存的是 "[]"，也是合法值。 */
const readTopbarVisible = (): string[] => {
  try {
    const raw = localStorage.getItem(TOPBAR_STORE_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((k): k is string => typeof k === 'string' && isKnownTopbarKey(k));
        // 旧版本默认集合自动升级到新默认（文件浏览/素材库/角色图鉴/演进/扫描），用户自定义的不动
        const oldDefault = ['nav_bridge', 'nav_library', 'nav_mod_anime_oc', 'btn_refresh'];
        if (filtered.length === oldDefault.length && oldDefault.every((k) => filtered.includes(k))) {
          return TOPBAR_DEFAULT_KEYS;
        }
        return filtered;
      }
    }
  } catch {
    // 存储值损坏时静默回落到默认
  }
  return TOPBAR_DEFAULT_KEYS;
};

export default function App() {
  const [lang, setLang] = useState<Lang>(detectInitialLang);
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>(() => localStorage.getItem('studio_preset') || 'anime_oc');
  const [templateEntities, setTemplateEntities] = useState<TemplateEntityItem[]>([]);

  /** v1.7：带 ?dualpane= 参数打开时，直接进「文件浏览」并展开双栏。 */
  const [tab, setTab] = useState<Tab>(() => {
    try {
      if (new URLSearchParams(window.location.search).has('dualpane')) return 'bridge';
    } catch {
      /* 忽略 URL 解析异常，按默认标签页 */
    }
    return 'library';
  });
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [characters, setCharacters] = useState<CharacterItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [aiTags, setAiTags] = useState<AiTagSummary[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [focusAssetId, setFocusAssetId] = useState<number | null>(null);
  const [compareAssetId, setCompareAssetId] = useState<number | null>(null);
  const [lineageNavIds, setLineageNavIds] = useState<number[]>([]);
  const [lineageReturnTab, setLineageReturnTab] = useState<Tab | null>(null);
  const [rosterCharId, setRosterCharId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [modulesOpen, setModulesOpen] = useState(false);
  const [creatingMod, setCreatingMod] = useState(false);
  const [newModName, setNewModName] = useState('');
  const [newModHub, setNewModHub] = useState('');
  const [newModEntity, setNewModEntity] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [topbarOpen, setTopbarOpen] = useState(false);
  const [visibleTopbar, setVisibleTopbar] = useState<string[]>(readTopbarVisible);
  // 首次访问「文件浏览」前不挂载，避免冷启动时后台预取默认目录并弹出无关错误
  const [bridgeVisited, setBridgeVisited] = useState<boolean>(tab === 'bridge');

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
    const onAssetsChanged = () => {
      void refreshCore();
    };
    window.addEventListener('studio:assets-changed', onAssetsChanged);
    return () => window.removeEventListener('studio:assets-changed', onAssetsChanged);
  }, []);

  useEffect(() => {
    if (tab === 'bridge') setBridgeVisited(true);
  }, [tab]);

  useEffect(() => {
    if (!topbarOpen && !modulesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setTopbarOpen(false);
        setModulesOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [topbarOpen, modulesOpen]);

  // v1.6：原生壳把访达拖进来的真实磁盘路径交给页面 → 调导入接口 → 刷新素材库
  useEffect(() => {
    installBrowserDropGuard();
    setNativeDropHandler(
      async (paths) => {
        const list = paths.filter((p) => typeof p === 'string' && p.trim().length > 0);
        if (!list.length) return;
        // 允许当前打开的子视图（如过程稿拖拽归档弹窗）优先接管原生拖入路径
        const dropEv = new CustomEvent('studio:native-drop', {
          detail: { paths: list },
          cancelable: true,
        });
        window.dispatchEvent(dropEv);
        if (dropEv.defaultPrevented) return;
        try {
          const res = await api.importFiles(list);
          const parts: string[] = [];
          if (res.new) parts.push(`新增 ${res.new}`);
          if (res.existing) parts.push(`已存在 ${res.existing}`);
          if (res.revived) parts.push(`恢复 ${res.revived}`);
          if (res.skipped) parts.push(`跳过 ${res.skipped}`);
          if (res.errors) parts.push(`失败 ${res.errors}`);
          const detail = parts.length ? parts.join('，') : '没有可入库的文件';
          notify(
            res.truncated
              ? `从访达导入完成（数量超上限，已截断）：${detail}`
              : `从访达导入完成：${detail}`
          );
          refreshCore();
          notifyAssetsChanged();
        } catch (e: any) {
          notify(`从访达导入失败: ${e.message}`);
        }
      },
      (active) => {
        document.body.classList.toggle('studio-drop-active', active);
      }
    );
  }, []);

  useEffect(() => {
    refreshEntities(activeSlug);
  }, [activeSlug]);

  // 顶栏可见项写回本地；全部隐藏时存的是 "[]"，属合法值
  useEffect(() => {
    localStorage.setItem(TOPBAR_STORE_KEY, JSON.stringify(visibleTopbar));
  }, [visibleTopbar]);

  const showTop = (key: string) => visibleTopbar.includes(key);

  const toggleTopbarItem = (key: string) => {
    setVisibleTopbar((cur) => (cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key]));
  };

  type TopbarItem = { key: string; label: string; desc: string; tab?: Tab; isCurrent?: boolean };

  const topbarItems: TopbarItem[] = [
    { key: 'nav_bridge', label: t(lang, 'nav_bridge'), desc: '文件树浏览器', tab: 'bridge' },
    { key: 'nav_library', label: t(lang, 'nav_library'), desc: '素材库主界面', tab: 'library' },
    ...enabledModules.map((mod) => ({
      key: modTopbarKey(mod.slug),
      label: mod.hub_title,
      desc: `模块页签 · ${mod.name}`,
      tab: 'hub' as Tab,
      isCurrent: tab === 'hub' && activeSlug === mod.slug,
    })),
    { key: 'nav_lineage', label: t(lang, 'nav_lineage'), desc: '演进对比台', tab: 'lineage' },
    { key: 'nav_provenance', label: '创作过程档案', desc: '创作过程档案页', tab: 'provenance' },
    { key: 'nav_ingest', label: t(lang, 'nav_ingest'), desc: '扫描打包页', tab: 'ingest' },
    { key: 'btn_modules', label: '模块按钮', desc: '右上角热插拔模块插槽' },
    { key: 'btn_agent', label: t(lang, 'ai_assistant'), desc: '右上角 AI 管家' },
    { key: 'btn_lang', label: '语言切换', desc: '右上角 中 / EN / 日 切换' },
    { key: 'btn_refresh', label: '刷新', desc: '右上角增量扫描刷新' },
  ];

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
    if (scanning) return;
    setScanning(true);
    try {
      const st = await api.triggerScan();
      await refreshCore();
      notifyAssetsChanged();
      notify(`刷新完成 (${st.elapsed_ms}ms)：已扫描 ${st.scanned_files} 个文件`);
    } catch (e: any) {
      notify(`刷新扫描失败: ${e.message}`);
    } finally {
      setScanning(false);
    }
  };

  const openLineage = (assetId: number, compareId?: number, navIds?: number[]) => {
    if (tab !== 'lineage') {
      setLineageReturnTab(tab);
    }
    setFocusAssetId(assetId);
    setCompareAssetId(compareId ?? null);
    setLineageNavIds(navIds ?? []);
    setTab('lineage');
  };

  const lineageBackLabel =
    lineageReturnTab === 'hub'
      ? activeTemplate?.slug === 'anime_oc'
        ? '返回角色图鉴'
        : activeTemplate?.slug === 'scenes'
          ? '返回场景库'
          : '返回模块总览'
      : lineageReturnTab === 'library'
        ? '返回素材库'
        : lineageReturnTab === 'bridge'
          ? '返回文件浏览'
          : lineageReturnTab === 'provenance'
            ? '返回过程档案'
            : '返回上一页';

  const handleToggleModule = async (tpl: WorkspaceTemplate) => {
    const next = !tpl.enabled;
    try {
      await api.toggleTemplate(tpl.id, next);
      await refreshCore();
      if (next) {
        // 插上模块时同步把它的页签加入可见集合，避免「插上了却看不到入口」
        setVisibleTopbar((cur) => (cur.includes(modTopbarKey(tpl.slug)) ? cur : [...cur, modTopbarKey(tpl.slug)]));
      } else {
        setVisibleTopbar((cur) => cur.filter((k) => k !== modTopbarKey(tpl.slug)));
        if (tab === 'hub' && activeSlug === tpl.slug) {
          setTab('library');
        }
      }
      notify(next ? `已插上模块：${tpl.hub_title}` : `已拔出模块：${tpl.hub_title}（数据保留不丢失）`);
    } catch (e: any) {
      notify(`切换模块失败: ${e.message}`);
    }
  };

  const handleRestoreDefaultTopbar = async () => {
    try {
      const anime = templates.find((x) => x.slug === 'anime_oc');
      if (anime && !anime.enabled) {
        await api.toggleTemplate(anime.id, true);
        await refreshCore();
      }
    } catch (e: any) {
      notify(`恢复默认入口失败: ${e.message}`);
    }
    setVisibleTopbar([...TOPBAR_DEFAULT_KEYS]);
  };

  const handleShowAllTopbar = async () => {
    const disabled = templates.filter((x) => !x.enabled);
    try {
      await Promise.all(disabled.map((x) => api.toggleTemplate(x.id, true)));
      if (disabled.length > 0) await refreshCore();
    } catch (e: any) {
      notify(`启用全部模块失败: ${e.message}`);
    }
    const allSlugs = templates.map((x) => x.slug);
    setVisibleTopbar([...TOPBAR_KEYS, ...allSlugs.map((s) => modTopbarKey(s))]);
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
      setVisibleTopbar((cur) => (cur.includes(modTopbarKey(res.slug)) ? cur : [...cur, modTopbarKey(res.slug)]));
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
          {showTop('nav_bridge') && (
            <button className={`nav-tab ${tab === 'bridge' ? 'active' : ''}`} onClick={() => setTab('bridge')}>
              <FolderTree size={13} /> {t(lang, 'nav_bridge')}
            </button>
          )}
          {showTop('nav_library') && (
            <button className={`nav-tab ${tab === 'library' ? 'active' : ''}`} onClick={() => setTab('library')}>
              <Images size={13} /> {t(lang, 'nav_library')}
            </button>
          )}
          {enabledModules
            .filter((mod) => showTop(modTopbarKey(mod.slug)))
            .map((mod) => (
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
          {showTop('nav_lineage') && (
            <button className={`nav-tab ${tab === 'lineage' ? 'active' : ''}`} onClick={() => setTab('lineage')}>
              <GitBranch size={13} /> {t(lang, 'nav_lineage')}
            </button>
          )}
          {showTop('nav_provenance') && (
            <button className={`nav-tab ${tab === 'provenance' ? 'active' : ''}`} onClick={() => setTab('provenance')}>
              <FileCheck2 size={13} /> 创作过程档案
            </button>
          )}
          {showTop('nav_ingest') && (
            <button className={`nav-tab ${tab === 'ingest' ? 'active' : ''}`} onClick={() => setTab('ingest')}>
              <Inbox size={13} /> {t(lang, 'nav_ingest')}
            </button>
          )}
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
          {showTop('btn_modules') && (
            <button
              className={`btn btn-sm ${modulesOpen ? 'btn-primary' : ''}`}
              onClick={() => {
                setModulesOpen((v) => !v);
                setTopbarOpen(false);
              }}
              title="热插拔模块插槽：按需开启或隐藏垂直资产库（类似插拔 U 盘，拔出不删数据）"
            >
              <Puzzle size={13} /> 模块 ({enabledModules.length})
            </button>
          )}

          {showTop('btn_modules') && modulesOpen && (
            <>
              <div
                onClick={() => setModulesOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'transparent' }}
              />
              <div
                style={{
                  position: 'fixed',
                  top: 50,
                  right: 16,
                  width: 340,
                  maxHeight: 'calc(100vh - 68px)',
                  overflowY: 'auto',
                  zIndex: 300,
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
                  <Plus size={12} /> 新建自定义模块
                </button>
              )}
              </div>
            </>
          )}

          {showTop('btn_agent') && (
            <button
              className={`btn btn-sm ${agentOpen ? 'btn-primary' : ''}`}
              onClick={() => setAgentOpen((v) => !v)}
            >
              <Bot size={13} /> {t(lang, 'ai_assistant')}
            </button>
          )}
          {showTop('btn_lang') && (
            <button
              className="icon-btn"
              onClick={() => changeLang(lang === 'zh-CN' ? 'en' : lang === 'en' ? 'ja' : 'zh-CN')}
              title="切换语言 (中文 / English / 日本語)"
              style={{ width: 'auto', padding: '0 7px', gap: 4, fontSize: 11.5 }}
            >
              <Globe size={13} />
              {lang === 'zh-CN' ? '中' : lang === 'en' ? 'EN' : '日'}
            </button>
          )}
          {showTop('btn_refresh') && (
            <button
              className="icon-btn"
              onClick={handleQuickScan}
              disabled={scanning}
              title="刷新并扫描新放入的图片"
              aria-label="刷新并扫描新放入的图片"
            >
              <RefreshCw size={14} className={scanning ? 'spin' : undefined} />
            </button>
          )}

          <button
            className={`icon-btn ${topbarOpen ? 'active' : ''}`}
            onClick={() => {
              setTopbarOpen((v) => !v);
              setModulesOpen(false);
            }}
            title="顶栏显示设置：勾选要保留的入口，不需要就先隐藏"
            aria-label="顶栏显示设置"
            style={{ width: 'auto', padding: '0 8px', gap: 4, fontSize: 11.5 }}
          >
            <SlidersHorizontal size={14} /> 顶栏
          </button>

          {topbarOpen && (
            <>
              <div
                onClick={() => setTopbarOpen(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 299, background: 'transparent' }}
              />
              <div
                style={{
                  position: 'fixed',
                  top: 50,
                  right: 16,
                  width: 340,
                  maxHeight: 'calc(100vh - 68px)',
                  overflow: 'hidden',
                  zIndex: 300,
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
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#fff' }}>⚙️ 顶栏显示设置</div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
                    勾选要保留的入口，不需要就先隐藏；选择会自动记住
                  </div>
                </div>
                <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setTopbarOpen(false)}>✕</button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  flex: '1 1 auto',
                  minHeight: 0,
                  overflowY: 'auto',
                  paddingRight: 2,
                }}
              >
                {topbarItems.map((item) => (
                  <label
                    key={item.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 10px',
                      borderRadius: 8,
                      background: showTop(item.key) ? 'rgba(103,232,249,0.08)' : 'rgba(255,255,255,0.03)',
                      border: `1px solid ${showTop(item.key) ? 'rgba(103,232,249,0.35)' : 'rgba(255,255,255,0.07)'}`,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={showTop(item.key)}
                      onChange={() => toggleTopbarItem(item.key)}
                      style={{ width: 13, height: 13, accentColor: '#67e8f9', flexShrink: 0 }}
                    />
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 600, color: '#fff' }}>
                        {item.label}
                        {(item.isCurrent ?? (!!item.tab && item.tab === tab)) && (
                          <span style={{ marginLeft: 5, fontSize: 10, color: 'var(--accent)' }}>当前页面</span>
                        )}
                      </span>
                      <span style={{ display: 'block', fontSize: 10.5, color: 'var(--text-dim)' }}>{item.desc}</span>
                    </span>
                  </label>
                ))}
              </div>

              <div
                style={{
                  display: 'flex',
                  gap: 6,
                  justifyContent: 'flex-end',
                  paddingTop: 8,
                  borderTop: '1px solid var(--border)',
                  flexShrink: 0,
                }}
              >
                <button
                  className="btn btn-sm"
                  onClick={handleRestoreDefaultTopbar}
                  style={{ justifyContent: 'center' }}
                >
                  恢复默认
                </button>
                <button
                  className="btn btn-sm"
                  onClick={() => setVisibleTopbar([])}
                  style={{ justifyContent: 'center' }}
                >
                  全部隐藏
                </button>
                <button
                  className="btn btn-sm"
                  onClick={handleShowAllTopbar}
                  style={{ justifyContent: 'center' }}
                >
                  全部显示
                </button>
              </div>
              </div>
            </>
          )}
        </div>
      </header>

      <main className="main-body">
        {bridgeVisited && (
          <div style={{ display: tab === 'bridge' ? 'flex' : 'none', flex: 1, width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
            <BridgeTabs
              lang={lang}
              isActive={tab === 'bridge'}
              onRefreshLibrary={refreshCore}
              onNotify={notify}
            />
          </div>
        )}
        <div style={{ display: tab === 'library' ? 'flex' : 'none', flex: 1, width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
          <LibraryView
            summary={summary}
            characters={characters}
            tags={tags}
            aiTags={aiTags}
            collections={collections}
            lang={lang}
            isActive={tab === 'library'}
            activeTemplate={activeTemplate}
            templateEntities={templateEntities}
            onRefreshEntities={() => refreshEntities(activeSlug)}
            onOpenLineage={openLineage}
            onRefreshAll={refreshCore}
            onNotify={notify}
            onOpenIngest={() => setTab('ingest')}
          />
        </div>
        {activeTemplate && activeTemplate.slug === 'anime_oc' && (
          <div style={{ display: tab === 'hub' ? 'flex' : 'none', flex: 1, width: '100%', height: '100%', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
            <RosterView
              characters={characters}
              tags={tags}
              selectedCharId={rosterCharId}
              onSelectCharId={setRosterCharId}
              isActive={tab === 'hub'}
              lastFocusAssetId={focusAssetId}
              onOpenLineage={openLineage}
              onRefresh={handleQuickScan}
              onRefreshTags={refreshCore}
              refreshing={scanning}
              onNotify={notify}
              onGoLibrary={() => setTab('library')}
              onGoIngest={() => setTab('ingest')}
            />
          </div>
        )}
        {tab === 'hub' && activeTemplate && activeTemplate.slug !== 'anime_oc' && (
          activeTemplate.slug === 'scenes' ? (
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
            navAssetIds={lineageNavIds}
            onGoLibrary={() => setTab('library')}
            tags={tags}
            onRefreshTags={refreshCore}
            returnLabel={lineageBackLabel}
            onBack={() => setTab(lineageReturnTab || 'hub')}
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

      {toast && (
        <div className="toast" role="status" aria-live="polite" title={toast}>
          {toast}
        </div>
      )}
    </div>
  );
}
