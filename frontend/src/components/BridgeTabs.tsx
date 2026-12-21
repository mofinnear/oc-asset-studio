import React, { useEffect, useRef, useState } from 'react';
import { Folder, Plus, X } from 'lucide-react';
import { BridgeExplorerView } from './BridgeExplorerView';
import type { Lang } from '../i18n';

interface Props {
  lang: Lang;
  isActive?: boolean;
  onRefreshLibrary: () => void;
  onNotify: (msg: string) => void;
}

interface BridgeTab {
  id: string;
  /** 该标签页最近一次浏览的目录；空串表示尚未确定（启动时使用默认目录）。 */
  path: string;
}

const STORAGE_KEY = 'oc-studio:bridge-tabs:v1';
const MAX_TABS = 8;

function makeTabId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** 从完整路径提取标签页标题（类似访达标签页显示文件夹名）。 */
export function bridgeTabLabel(path: string): string {
  if (!path) return '新标签页';
  const norm = path.replace(/[\\/]+$/, '');
  if (!norm) return path; // 根目录 "/" 或 "\"
  const drive = norm.match(/^([A-Za-z]):$/);
  if (drive) return `${drive[1].toUpperCase()}:\\`;
  const parts = norm.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

function parsePersisted(raw: string | null): { tabs: BridgeTab[]; activeId: string } | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.tabs)) return null;
    const seen = new Set<string>();
    const tabs: BridgeTab[] = [];
    for (const item of data.tabs) {
      if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      const rawPath = typeof item.path === 'string' ? item.path : '';
      tabs.push({ id: item.id, path: rawPath.slice(0, 4096) });
      if (tabs.length >= MAX_TABS) break;
    }
    if (tabs.length === 0) return null;
    const activeId = tabs.some((t) => t.id === data.activeId) ? data.activeId : tabs[0].id;
    return { tabs, activeId };
  } catch {
    return null;
  }
}

function loadPersisted(): { tabs: BridgeTab[]; activeId: string } | null {
  try {
    return parsePersisted(localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * 「文件浏览」多标签页容器（访达式标签页）。
 * 每个已访问过的标签页保留一个独立的 BridgeExplorerView 实例（隐藏时仅 display:none），
 * 因此各自的当前目录、导航历史、筛选、排序、视图模式与选中项互不影响。
 * 未访问过的标签页延迟挂载，避免刷新后为多个后台标签同时发请求。
 */
export const BridgeTabs: React.FC<Props> = ({ lang, isActive = true, onRefreshLibrary, onNotify }) => {
  const initial = useRef<{ tabs: BridgeTab[]; activeId: string } | null>(null);
  if (initial.current === null) {
    const persisted = loadPersisted();
    initial.current = persisted ?? { tabs: [{ id: makeTabId(), path: '' }], activeId: '' };
    if (!initial.current.activeId) initial.current.activeId = initial.current.tabs[0].id;
  }
  const firstTabIdRef = useRef<string>(initial.current.tabs[0]?.id ?? '');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const [tabs, setTabs] = useState<BridgeTab[]>(initial.current.tabs);
  const [activeId, setActiveId] = useState<string>(initial.current.activeId);
  const [mountedIds, setMountedIds] = useState<string[]>([initial.current.activeId]);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const skipNextPersistRef = useRef(false);

  useEffect(() => {
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ tabs, activeId }));
    } catch {
      /* 忽略存储配额/隐私模式错误 */
    }
  }, [tabs, activeId]);

  // 多窗口/多标签浏览器页之间同步标签列表（避免后写窗口静默覆盖）
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY || !e.newValue) return;
      const parsed = parsePersisted(e.newValue);
      if (!parsed) return;
      skipNextPersistRef.current = true;
      setTabs(parsed.tabs);
      setActiveId(parsed.activeId);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 激活的标签始终滚动到可视区内
  useEffect(() => {
    const el = tabElsRef.current.get(activeId);
    if (el) {
      try {
        el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      } catch {
        /* 老浏览器不支持 options 时忽略 */
      }
    }
    setMountedIds((prev) => (prev.includes(activeId) ? prev : [...prev, activeId]));
  }, [activeId, tabs]);

  const addTab = () => {
    if (tabsRef.current.length >= MAX_TABS) {
      onNotify(`最多同时打开 ${MAX_TABS} 个文件浏览标签页，请先关闭一个。`);
      return;
    }
    const cur = tabsRef.current.find((t) => t.id === activeIdRef.current);
    const id = makeTabId();
    // 新标签页默认从当前标签页所在目录开始，与访达一致；当前无路径时走默认起始目录
    const next: BridgeTab = { id, path: cur?.path ?? '' };
    setTabs((prev) => [...prev, next]);
    setActiveId(id);
  };

  const closeTab = (id: string) => {
    const list = tabsRef.current;
    const idx = list.findIndex((t) => t.id === id);
    if (idx < 0) return;
    if (list.length === 1) {
      // 始终保留至少一个标签页：关闭最后一个时换成全新标签页（回到默认目录）
      const fresh: BridgeTab = { id: makeTabId(), path: '' };
      setTabs([fresh]);
      setActiveId(fresh.id);
      setMountedIds([fresh.id]);
      return;
    }
    const next = list.filter((t) => t.id !== id);
    setTabs(next);
    setMountedIds((prev) => prev.filter((x) => x !== id));
    if (activeIdRef.current === id) {
      const neighbor = list[idx - 1] ?? list[idx + 1] ?? next[0];
      setActiveId(neighbor.id);
    }
  };

  const updateTabPath = (id: string, path: string) => {
    setTabs((prev) => (prev.some((t) => t.id === id && t.path !== path) ? prev.map((t) => (t.id === id ? { ...t, path } : t)) : prev));
  };

  return (
    <div className="bridge-tabs-shell">
      <div className="bridge-tabbar" role="tablist" aria-label="文件浏览标签页">
        <div
          ref={scrollRef}
          className="bridge-tabbar-scroll"
          onWheel={(e) => {
            if (e.deltaY !== 0 && scrollRef.current) {
              scrollRef.current.scrollLeft += e.deltaY;
            }
          }}
        >
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            const label = bridgeTabLabel(tab.path);
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-tab-id={tab.id}
                ref={(el) => {
                  if (el) tabElsRef.current.set(tab.id, el);
                  else tabElsRef.current.delete(tab.id);
                }}
                className={`bridge-tab ${active ? 'active' : ''}`}
                title={tab.path || '新标签页'}
                onClick={() => setActiveId(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveId(tab.id);
                  }
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTab(tab.id);
                  }
                }}
              >
                <Folder size={13} className="bridge-tab-icon" />
                <span className="bridge-tab-label">{label}</span>
                <button
                  type="button"
                  className="bridge-tab-close"
                  title="关闭标签页（中键点击标签也可关闭）"
                  aria-label={`关闭标签页 ${label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-btn bridge-tab-add"
          title={`新建文件浏览标签页（最多 ${MAX_TABS} 个）`}
          aria-label="新建文件浏览标签页"
          onClick={addTab}
        >
          <Plus size={14} />
        </button>
      </div>
      <div className="bridge-tab-panes">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className="bridge-tab-pane"
            style={{ display: tab.id === activeId ? 'flex' : 'none' }}
          >
            {mountedIds.includes(tab.id) && (
              <BridgeExplorerView
                lang={lang}
                isActive={isActive && tab.id === activeId}
                initialPath={tab.path || undefined}
                onPathChange={(p) => updateTabPath(tab.id, p)}
                onRefreshLibrary={onRefreshLibrary}
                onNotify={onNotify}
                useUrlDualPane={tab.id === firstTabIdRef.current}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
