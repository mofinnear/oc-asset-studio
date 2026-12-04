import React, { useEffect, useState } from 'react';
import { FolderPlus, Package, RefreshCw, CheckSquare, ShieldCheck, CloudUpload, CloudDownload, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { AssetItem, CharacterItem, PackRecord, ScanRoot, ScanStats } from '../types';

interface Props {
  characters: CharacterItem[];
  onNotify: (msg: string) => void;
  onRefreshAll: () => void;
}

export const IngestPackView: React.FC<Props> = ({ characters, onNotify, onRefreshAll }) => {
  const [roots, setRoots] = useState<ScanRoot[]>([]);
  const [newRootPath, setNewRootPath] = useState('');
  const [scanning, setScanning] = useState(false);
  const [lastStats, setLastStats] = useState<ScanStats | null>(null);

  const [unclaimed, setUnclaimed] = useState<AssetItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [claimCharId, setClaimCharId] = useState<string>('');
  const [claimType, setClaimType] = useState<string>('');
  const [claimStatus, setClaimStatus] = useState<string>('');
  const [claimStack, setClaimStack] = useState<string>('');
  const [claimPrompt, setClaimPrompt] = useState<string>('');

  const [finalWallpapers, setFinalWallpapers] = useState<AssetItem[]>([]);
  const [packs, setPacks] = useState<PackRecord[]>([]);
  const [packMasterId, setPackMasterId] = useState<string>('');
  const [packTitle, setPackTitle] = useState('');
  const [packSlug, setPackSlug] = useState('');
  const [packBrand, setPackBrand] = useState('NOCTURNE');
  const [packUrl, setPackUrl] = useState('');

  // E2EE Cloud Sync state
  const [syncProfiles, setSyncProfiles] = useState<{ id: number; name: string; target_kind: string; endpoint: string; username: string; has_secret: boolean; last_synced_at: string | null }[]>([]);
  const [syncName, setSyncName] = useState('');
  const [syncKind, setSyncKind] = useState('folder');
  const [syncEndpoint, setSyncEndpoint] = useState('');
  const [syncUser, setSyncUser] = useState('');
  const [syncSecret, setSyncSecret] = useState('');
  const [syncPassphrase, setSyncPassphrase] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);

  const loadData = async () => {
    try {
      const [r, u, w, p, sp] = await Promise.all([
        api.getScanRoots(),
        api.getAssets({ unclaimed_only: true, limit: 80 }),
        api.getAssets({ asset_type: 'wallpaper', status: 'final', limit: 80 }),
        api.getPacks(),
        api.getSyncProfiles(),
      ]);
      setRoots(r);
      setUnclaimed(u.items);
      setFinalWallpapers(w.items);
      setPacks(p);
      setSyncProfiles(sp);
      if (!packMasterId && w.items.length > 0) {
        setPackMasterId(String(w.items[0].id));
      }
    } catch (e: any) {
      onNotify(`加载失败: ${e.message}`);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleScan = async () => {
    setScanning(true);
    try {
      const s = await api.triggerScan();
      setLastStats(s);
      onNotify(`Rust 并行扫描完成：${s.scanned_files} 文件，耗时 ${s.elapsed_ms} ms`);
      await loadData();
      onRefreshAll();
    } catch (e: any) {
      onNotify(`扫描失败: ${e.message}`);
    } finally {
      setScanning(false);
    }
  };

  const handleAddRoot = async () => {
    if (!newRootPath.trim()) return;
    try {
      await api.addScanRoot(newRootPath.trim());
      setNewRootPath('');
      onNotify('已添加扫描目录');
      loadData();
    } catch (e: any) {
      onNotify(`添加失败: ${e.message}`);
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBatchClaim = async () => {
    if (selectedIds.length === 0) return;
    const chosenChar = characters.find((c) => String(c.id) === claimCharId);
    try {
      const res = await api.batchClaim({
        asset_ids: selectedIds,
        character_ids: claimCharId ? [Number(claimCharId)] : undefined,
        parent_asset_id: chosenChar?.canonical_asset_id || undefined,
        relation_type: 'ref_character',
        asset_type: claimType || undefined,
        status: claimStatus || undefined,
        stack_key: claimStack.trim() || undefined,
        prompt_text: claimPrompt.trim() || undefined,
      });
      onNotify(`已批量认领 ${res.updated} 项资产`);
      setSelectedIds([]);
      setClaimPrompt('');
      loadData();
      onRefreshAll();
    } catch (e: any) {
      onNotify(`批量认领失败: ${e.message}`);
    }
  };

  const handleBuildPack = async () => {
    if (!packMasterId || !packTitle.trim() || !packSlug.trim()) {
      onNotify('请选择母版图并填写标题与 slug');
      return;
    }
    try {
      const res = await api.buildPack({
        master_asset_id: Number(packMasterId),
        title: packTitle.trim(),
        slug: packSlug.trim(),
        brand: packBrand.trim() || 'NOCTURNE',
        store_url: packUrl.trim(),
      });
      onNotify(`已启动 build_pack.py（输出目录：${res.output_dir}）`);
      setTimeout(loadData, 1500);
    } catch (e: any) {
      onNotify(`触发打包失败: ${e.message}`);
    }
  };

  return (
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Scan Bar */}
      <div className="section-box">
        <div className="section-label">
          <span>原位扫描引擎（Rust Rayon 并行 · 零拷贝不搬家）</span>
          <button className="btn btn-primary btn-sm" onClick={handleScan} disabled={scanning}>
            <RefreshCw size={13} /> {scanning ? '扫描中...' : '立即增量扫描'}
          </button>
        </div>

        {lastStats && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <span className="chip chip-accent">耗时 {lastStats.elapsed_ms} ms</span>
            <span className="chip">扫描 {lastStats.scanned_files} 文件</span>
            <span className="chip chip-final">新增资产 {lastStats.new_assets}</span>
            <span className="chip chip-violet">SHA-256 去重副本 {lastStats.dedup_aliases}</span>
            <span className="chip">导入 Prompt {lastStats.prompts_imported}</span>
            <span className="chip">生成血缘边 {lastStats.lineage_edges_created}</span>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="追加新的本地扫描目录绝对路径（例如 /Volumes/JD_SSD/00_Agents/Antigravity/输出/2026-12-04-...）"
            value={newRootPath}
            onChange={(e) => setNewRootPath(e.target.value)}
          />
          <button className="btn btn-sm" onClick={handleAddRoot}>
            <FolderPlus size={13} /> 添加目录
          </button>
        </div>

        <div style={{ maxHeight: 110, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {roots.map((r) => (
            <span key={r.id} className="chip mono" title={r.path}>
              {r.label}
            </span>
          ))}
        </div>
      </div>

      {/* E2EE Cloud Sync Card */}
      <div className="section-box">
        <div className="section-label">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }} title="底层加密算法：Argon2id 密钥派生 + XChaCha20-Poly1305 AEAD">
            <ShieldCheck size={14} color="var(--final)" />
            端到端零知识加密云同步（仅上传密文）
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns:
              syncKind === 'folder' || syncKind === 'quark'
                ? '1fr 185px 2fr auto'
                : '1fr 170px 1.6fr 1fr 1fr auto',
            gap: 6,
          }}
        >
          <input className="input" placeholder="目标名称（如 夸克网盘 / 七牛云 / iCloud）" value={syncName} onChange={(e) => setSyncName(e.target.value)} />
          <select className="select" value={syncKind} onChange={(e) => setSyncKind(e.target.value)}>
            <option value="quark">夸克网盘 (Quark Drive)</option>
            <option value="qiniu">七牛云 / 对象存储 (S3)</option>
            <option value="webdav">WebDAV (坚果云 / NAS)</option>
            <option value="folder">同步文件夹 (iCloud / 云盘)</option>
            <option value="http_s3">自定义 HTTP / S3 网关</option>
          </select>
          <input
            className="input mono"
            placeholder={
              syncKind === 'quark'
                ? '夸克目标目录 FID（留空自动上传到默认目录）'
                : syncKind === 'folder'
                ? '本地同步文件夹路径（如 iCloud Drive 目录）'
                : syncKind === 'qiniu'
                ? '七牛云 S3 兼容 Endpoint URL（含 Bucket 路径）'
                : 'WebDAV 或 S3 网关 URL'
            }
            value={syncEndpoint}
            onChange={(e) => setSyncEndpoint(e.target.value)}
          />
          {syncKind !== 'folder' && syncKind !== 'quark' && (
            <>
              <input className="input" placeholder="用户名 / AccessKey" value={syncUser} onChange={(e) => setSyncUser(e.target.value)} />
              <input className="input" type="password" placeholder="密码 / Token" value={syncSecret} onChange={(e) => setSyncSecret(e.target.value)} />
            </>
          )}
          <button
            className="btn btn-sm"
            onClick={async () => {
              if (!syncName.trim() || (!syncEndpoint.trim() && syncKind !== 'quark')) {
                return onNotify('请填写名称和目标路径/URL');
              }
              await api.saveSyncProfile({
                name: syncName.trim(),
                target_kind: syncKind,
                endpoint: syncEndpoint.trim(),
                username: syncUser.trim(),
                secret: syncSecret.trim(),
              });
              setSyncName('');
              setSyncEndpoint('');
              setSyncUser('');
              setSyncSecret('');
              loadData();
              onNotify('已添加加密云同步目标');
            }}
          >
            添加目标
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            className="input mono"
            type="password"
            style={{ width: 320 }}
            placeholder="输入主加密口令（永不落盘、永不上传云端）"
            value={syncPassphrase}
            onChange={(e) => setSyncPassphrase(e.target.value)}
          />
          <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
            云端仅保存 .studio-sync.enc 密文，按 SHA-256 跨 macOS / Windows / Linux 无损合并标签、合集与自定义模板。
          </span>
        </div>

        {syncProfiles.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {syncProfiles.map((sp) => (
              <div key={sp.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)', gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <b>{sp.name}</b>
                    <span className="chip">{sp.target_kind}</span>
                    {sp.last_synced_at && <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>上次同步：{sp.last_synced_at}</span>}
                  </div>
                  <div className="mono" style={{ color: 'var(--text-dim)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sp.endpoint}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={syncBusy || syncPassphrase.length < 4}
                    onClick={async () => {
                      setSyncBusy(true);
                      try {
                        const r = await api.syncPush(sp.id, syncPassphrase);
                        onNotify(`加密推送成功 (${r.encrypted_bytes} B · ${r.cipher})`);
                        loadData();
                      } catch (e: any) {
                        onNotify(`推送失败: ${e.message}`);
                      } finally {
                        setSyncBusy(false);
                      }
                    }}
                  >
                    <CloudUpload size={13} /> 加密推送
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={syncBusy || syncPassphrase.length < 4}
                    onClick={async () => {
                      setSyncBusy(true);
                      try {
                        const r = await api.syncPull(sp.id, syncPassphrase);
                        onNotify(`解密合并成功：+${r.merged_tags} 标签，+${r.merged_collections} 合集，合并 ${r.merged_assets} 资产`);
                        onRefreshAll();
                        loadData();
                      } catch (e: any) {
                        onNotify(`拉取失败: ${e.message}`);
                      } finally {
                        setSyncBusy(false);
                      }
                    }}
                  >
                    <CloudDownload size={13} /> 解密拉取
                  </button>
                  <button
                    className="icon-btn"
                    onClick={async () => {
                      await api.deleteSyncProfile(sp.id);
                      loadData();
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 16 }}>
        {/* Batch Claim */}
        <div className="section-box">
          <div className="section-label">
            <span>待认领资产批量归档（未关联角色 · 显示前 {unclaimed.length} 项）</span>
            <span className="chip chip-accent">已选 {selectedIds.length}</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
            <select className="select" value={claimCharId} onChange={(e) => setClaimCharId(e.target.value)}>
              <option value="">关联主角（可选）</option>
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  #{c.code} {c.name_zh}
                </option>
              ))}
            </select>
            <select className="select" value={claimType} onChange={(e) => setClaimType(e.target.value)}>
              <option value="">修改类型（保持）</option>
              <option value="wallpaper">场景壁纸</option>
              <option value="sheet">定妆设定表</option>
              <option value="pilot">画风实验</option>
              <option value="concept">早期概念</option>
            </select>
            <select className="select" value={claimStatus} onChange={(e) => setClaimStatus(e.target.value)}>
              <option value="">修改状态（保持）</option>
              <option value="final">精选定稿</option>
              <option value="candidate">候选</option>
              <option value="draft">过程稿</option>
            </select>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              placeholder="统一演进组 stack_key（可选，如 scene:nagi-cafe）"
              value={claimStack}
              onChange={(e) => setClaimStack(e.target.value)}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={selectedIds.length === 0}
              onClick={handleBatchClaim}
            >
              <CheckSquare size={13} /> 应用到已选 ({selectedIds.length})
            </button>
          </div>

          <textarea
            className="textarea"
            rows={2}
            placeholder="为选中资产统一追加 Prompt（可选）..."
            value={claimPrompt}
            onChange={(e) => setClaimPrompt(e.target.value)}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, maxHeight: 420, overflowY: 'auto' }}>
            {unclaimed.map((a) => {
              const checked = selectedIds.includes(a.id);
              return (
                <div
                  key={a.id}
                  className={`card ${checked ? 'selected' : ''}`}
                  onClick={() => toggleSelect(a.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <div className="thumb-wrap" style={{ height: 108, aspectRatio: '16 / 10' }}>
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  </div>
                  <div className="card-body" style={{ padding: 6 }}>
                    <div className="card-title" style={{ fontSize: 11 }}>{a.filename}</div>
                    <div className="card-meta" style={{ fontSize: 10 }}>{a.folder_name}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Build Pack Bridge */}
        <div className="section-box">
          <div className="section-label">
            <span>一键 4K 多端壁纸打包导出</span>
            <button className="btn btn-sm" onClick={loadData}>刷新状态</button>
          </div>

          <select className="select" value={packMasterId} onChange={(e) => setPackMasterId(e.target.value)}>
            <option value="">选择定稿壁纸母版...</option>
            {finalWallpapers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.filename} ({w.width}×{w.height})
              </option>
            ))}
          </select>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <input
              className="input"
              placeholder="作品标题（如 Summer Morning Nagi）"
              value={packTitle}
              onChange={(e) => setPackTitle(e.target.value)}
            />
            <input
              className="input"
              placeholder="英文 slug（如 nagi-morning）"
              value={packSlug}
              onChange={(e) => setPackSlug(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: 6 }}>
            <input
              className="input"
              placeholder="品牌署名"
              value={packBrand}
              onChange={(e) => setPackBrand(e.target.value)}
            />
            <input
              className="input"
              placeholder="Gumroad / Ko-fi 链接（可选）"
              value={packUrl}
              onChange={(e) => setPackUrl(e.target.value)}
            />
          </div>

          <button className="btn btn-primary" onClick={handleBuildPack}>
            <Package size={14} /> 启动 4K + Mockup + ZIP 打包
          </button>

          <div className="section-label" style={{ marginTop: 8 }}>历史打包任务（{packs.length}）</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 340, overflowY: 'auto' }}>
            {packs.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>暂无打包记录</div>
            ) : (
              packs.map((p) => (
                <div key={p.id} style={{ background: 'var(--bg)', padding: 8, borderRadius: 6, border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <b>{p.title}</b>
                    <span className={`chip ${p.status === 'done' ? 'chip-final' : p.status === 'failed' ? 'chip-warn' : 'chip-accent'}`}>
                      {p.status}
                    </span>
                  </div>
                  <div className="mono" style={{ color: 'var(--text-muted)', marginTop: 3, wordBreak: 'break-all' }}>
                    {p.output_dir}
                  </div>
                  {p.log_text && (
                    <pre className="mono" style={{ margin: '6px 0 0', maxHeight: 90, overflowY: 'auto', color: 'var(--text-dim)', whiteSpace: 'pre-wrap' }}>
                      {p.log_text}
                    </pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
