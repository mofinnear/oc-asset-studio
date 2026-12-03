import React, { useEffect, useState } from 'react';
import { GitBranch, Images, Inbox, RefreshCw, Users } from 'lucide-react';
import { api } from './api';
import { IngestPackView } from './components/IngestPackView';
import { LibraryView } from './components/LibraryView';
import { LineageWorkbench } from './components/LineageWorkbench';
import { RosterView } from './components/RosterView';
import type { CharacterItem, CollectionItem, SummaryStats, TagItem } from './types';

type Tab = 'library' | 'roster' | 'lineage' | 'ingest';

export default function App() {
  const [tab, setTab] = useState<Tab>('library');
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [characters, setCharacters] = useState<CharacterItem[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [collections, setCollections] = useState<CollectionItem[]>([]);
  const [focusAssetId, setFocusAssetId] = useState<number | null>(null);
  const [compareAssetId, setCompareAssetId] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const refreshCore = async () => {
    try {
      const [s, c, t, cols] = await Promise.all([
        api.getSummary(),
        api.getCharacters(),
        api.getTags(),
        api.getCollections(),
      ]);
      setSummary(s);
      setCharacters(c);
      setTags(t);
      setCollections(cols);
    } catch (e: any) {
      notify(`连接后端失败: ${e.message}`);
    }
  };

  useEffect(() => {
    refreshCore();
  }, []);

  const handleQuickScan = async () => {
    setScanning(true);
    try {
      const st = await api.triggerScan();
      notify(`Rust 扫描完成 (${st.elapsed_ms}ms)：${st.scanned_files} 文件，去重 ${st.dedup_aliases}`);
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
          <div className="brand-mark">OC</div>
          <div>
            <div className="brand-title">OC Asset Studio</div>
            <div className="brand-sub">Rust 原位素材库 · 标签 / 合集 / 角色谱系</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${tab === 'library' ? 'active' : ''}`} onClick={() => setTab('library')}>
            <Images size={14} /> 素材库
          </button>
          <button className={`nav-tab ${tab === 'roster' ? 'active' : ''}`} onClick={() => setTab('roster')}>
            <Users size={14} /> 角色图鉴
          </button>
          <button className={`nav-tab ${tab === 'lineage' ? 'active' : ''}`} onClick={() => setTab('lineage')}>
            <GitBranch size={14} /> 演进对比台
          </button>
          <button className={`nav-tab ${tab === 'ingest' ? 'active' : ''}`} onClick={() => setTab('ingest')}>
            <Inbox size={14} /> 扫描与打包
          </button>
        </nav>

        <div className="topbar-stats">
          {summary && (
            <>
              <span className="stat-pill">
                资产 <b>{summary.total_assets}</b>
              </span>
              <span className="stat-pill">
                标签 <b>{summary.total_tags}</b>
              </span>
              <span className="stat-pill">
                合集 <b>{summary.total_collections}</b>
              </span>
              <span className="stat-pill">
                血缘 <b>{summary.total_edges}</b>
              </span>
            </>
          )}
          <button className="btn btn-sm" onClick={handleQuickScan} disabled={scanning}>
            <RefreshCw size={13} /> {scanning ? '扫描中' : '刷新扫描'}
          </button>
        </div>
      </header>

      <main className="main-body">
        {tab === 'library' && (
          <LibraryView
            summary={summary}
            characters={characters}
            tags={tags}
            collections={collections}
            onOpenLineage={openLineage}
            onRefreshAll={refreshCore}
            onNotify={notify}
          />
        )}
        {tab === 'roster' && (
          <RosterView characters={characters} onOpenLineage={openLineage} onNotify={notify} />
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

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
