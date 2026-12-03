import React, { useEffect, useState } from 'react';
import { GitBranch, Images, Inbox, RefreshCw, Users } from 'lucide-react';
import { api } from './api';
import { GalleryView } from './components/GalleryView';
import { IngestPackView } from './components/IngestPackView';
import { LineageWorkbench } from './components/LineageWorkbench';
import { RosterView } from './components/RosterView';
import type { CharacterItem, SummaryStats } from './types';

type Tab = 'roster' | 'gallery' | 'lineage' | 'ingest';

export default function App() {
  const [tab, setTab] = useState<Tab>('roster');
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [characters, setCharacters] = useState<CharacterItem[]>([]);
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
      const [s, c] = await Promise.all([api.getSummary(), api.getCharacters()]);
      setSummary(s);
      setCharacters(c);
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
      notify(`扫描完成 (${st.elapsed_ms}ms)：${st.scanned_files} 文件，去重 ${st.dedup_aliases}`);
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
            <div className="brand-sub">Rust 原位索引 · 角色与壁纸谱系工作台</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${tab === 'roster' ? 'active' : ''}`} onClick={() => setTab('roster')}>
            <Users size={14} /> 角色图鉴
          </button>
          <button className={`nav-tab ${tab === 'gallery' ? 'active' : ''}`} onClick={() => setTab('gallery')}>
            <Images size={14} /> 资产画廊
          </button>
          <button className={`nav-tab ${tab === 'lineage' ? 'active' : ''}`} onClick={() => setTab('lineage')}>
            <GitBranch size={14} /> 演进对比台
          </button>
          <button className={`nav-tab ${tab === 'ingest' ? 'active' : ''}`} onClick={() => setTab('ingest')}>
            <Inbox size={14} /> 入库与打包
          </button>
        </nav>

        <div className="topbar-stats">
          {summary && (
            <>
              <span className="stat-pill">
                主角 <b>{summary.total_characters}</b>
              </span>
              <span className="stat-pill">
                去重资产 <b>{summary.total_assets}</b>
                {summary.duplicate_copies > 0 && ` (+${summary.duplicate_copies}副本)`}
              </span>
              <span className="stat-pill">
                定稿 <b>{summary.final_assets}</b>
              </span>
              <span className="stat-pill">
                血缘边 <b>{summary.total_edges}</b>
              </span>
            </>
          )}
          <button className="btn btn-sm" onClick={handleQuickScan} disabled={scanning}>
            <RefreshCw size={13} /> {scanning ? '扫描中' : '刷新扫描'}
          </button>
        </div>
      </header>

      <main className="main-body">
        {tab === 'roster' && (
          <RosterView characters={characters} onOpenLineage={openLineage} onNotify={notify} />
        )}
        {tab === 'gallery' && (
          <GalleryView
            characters={characters}
            onOpenLineage={openLineage}
            onNotify={notify}
            onRefreshSummary={refreshCore}
          />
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
