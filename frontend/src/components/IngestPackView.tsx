import React, { useEffect, useState } from 'react';
import { FolderPlus, Package, RefreshCw, CheckSquare, ShieldCheck, CloudUpload, CloudDownload, Trash2, HardDrive, Clock, Play, FileText } from 'lucide-react';
import { api } from '../api';
import type { AssetItem, CharacterItem, PackRecord, ScanRoot, ScanStats } from '../types';

interface Props {
  characters: CharacterItem[];
  onNotify: (msg: string) => void;
  onRefreshAll: () => void;
}

const IS_WINDOWS_PLATFORM = /Windows/i.test(navigator.platform || navigator.userAgent || '');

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

  // Local NAS Scheduled Backup state
  const [nasTarget, setNasTarget] = useState('');
  const [nasSchedule, setNasSchedule] = useState<'off' | 'hourly' | 'daily' | 'weekly'>('daily');
  const [nasHour, setNasHour] = useState(3);
  const [nasMinute, setNasMinute] = useState(0);
  const [nasWeekday, setNasWeekday] = useState(0);
  const [nasIncludeImages, setNasIncludeImages] = useState(true);
  const [nasIncludeDb, setNasIncludeDb] = useState(true);
  const [nasMountInfo, setNasMountInfo] = useState<{
    mounted: boolean;
    volume_name: string;
    avail_gb: number;
    total_gb: number;
    volumes: string[];
  } | null>(null);
  const [nasStatus, setNasStatus] = useState<{
    ok: boolean;
    status: string;
    last_run_at: string;
    copied_files: number;
    skipped_files: number;
    failed_files: number;
    copied_bytes: number;
    db_backed_up: boolean;
    duration_ms: number;
    message: string;
  } | null>(null);
  const [nasLaunchdLoaded, setNasLaunchdLoaded] = useState(false);
  const [nasBusy, setNasBusy] = useState(false);

  const loadNasState = async () => {
    try {
      const nas = await api.getNasBackup();
      setNasTarget(nas.config.target_dir || '');
      setNasSchedule(nas.config.enabled ? nas.config.schedule_kind : 'off');
      setNasHour(nas.config.hour ?? 3);
      setNasMinute(nas.config.minute ?? 0);
      setNasWeekday(nas.config.weekday ?? 0);
      setNasIncludeImages(nas.config.include_images ?? true);
      setNasIncludeDb(nas.config.include_db ?? true);
      setNasMountInfo(nas.mount_info);
      setNasStatus(nas.status);
      setNasLaunchdLoaded(nas.launchd_loaded);
    } catch {
      // ignore on older backend
    }
  };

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
      await loadNasState();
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
            placeholder={IS_WINDOWS_PLATFORM ? '追加新的本地扫描目录绝对路径（例如 D:\\Artworks\\OC-2026）' : '追加新的本地扫描目录绝对路径（例如 /Volumes/JD_SSD/.../2026-12-04-...）'}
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

      {/* Local NAS Scheduled Backup Card */}
      <div className="section-box" style={{ gap: 10 }}>
        <div className="section-label">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <HardDrive size={14} color="var(--accent)" />
            本地 NAS 定时增量备份（原图 + 数据库热备）
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {nasMountInfo && (
              <span
                className="chip"
                style={{
                  color: nasMountInfo.mounted ? '#34d399' : '#f87171',
                  borderColor: nasMountInfo.mounted ? 'rgba(52,211,153,0.4)' : 'rgba(248,113,113,0.4)',
                }}
              >
                {nasMountInfo.mounted
                  ? `● ${nasMountInfo.volume_name || '目标卷'} 已挂载（可用 ${nasMountInfo.avail_gb >= 1024 ? `${(nasMountInfo.avail_gb / 1024).toFixed(2)} TB` : `${nasMountInfo.avail_gb.toFixed(1)} GB`}）`
                  : `○ ${nasMountInfo.volume_name || 'NAS'} 未挂载（离线自动安全跳过）`}
              </span>
            )}
            {nasLaunchdLoaded && (
              <span className="chip chip-accent" title="已注册 macOS LaunchAgent，关闭软件后仍会按时静默备份">
                <Clock size={11} /> 后台定时已启用
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, alignItems: 'center' }}>
          <input
            className="input mono"
            placeholder={IS_WINDOWS_PLATFORM ? 'D:\\Backups\\OC-Asset-Studio-Backup' : '/Volumes/NAS_4TB/OC-Asset-Studio-Backup'}
            value={nasTarget}
            onChange={(e) => setNasTarget(e.target.value)}
            title="本地已挂载 NAS 的备份目标目录"
          />
          <select
            className="select"
            value={nasSchedule}
            onChange={(e) => setNasSchedule(e.target.value as 'off' | 'hourly' | 'daily' | 'weekly')}
          >
            <option value="off">关闭定时（仅手动）</option>
            <option value="hourly">每小时自动备份</option>
            <option value="daily">每天定时备份</option>
            <option value="weekly">每周定时备份</option>
          </select>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {nasSchedule === 'weekly' && (
              <select
                className="select"
                style={{ width: 84 }}
                value={nasWeekday}
                onChange={(e) => setNasWeekday(Number(e.target.value))}
              >
                <option value={0}>周日</option>
                <option value={1}>周一</option>
                <option value={2}>周二</option>
                <option value={3}>周三</option>
                <option value={4}>周四</option>
                <option value={5}>周五</option>
                <option value={6}>周六</option>
              </select>
            )}
            {(nasSchedule === 'daily' || nasSchedule === 'weekly') && (
              <select
                className="select"
                style={{ width: 74 }}
                value={nasHour}
                onChange={(e) => setNasHour(Number(e.target.value))}
                title="小时"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')} 时
                  </option>
                ))}
              </select>
            )}
            {nasSchedule !== 'off' && (
              <select
                className="select"
                style={{ width: 74 }}
                value={nasMinute}
                onChange={(e) => setNasMinute(Number(e.target.value))}
                title="分钟"
              >
                {[0, 15, 30, 45].map((m) => (
                  <option key={m} value={m}>
                    {String(m).padStart(2, '0')} 分
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12, color: 'var(--text-muted)' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={nasIncludeImages}
                onChange={(e) => setNasIncludeImages(e.target.checked)}
              />
              增量备份全部已入库原图（只增不删，防止本地误删连带清空 NAS）
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={nasIncludeDb}
                onChange={(e) => setNasIncludeDb(e.target.checked)}
              />
              热备份数据库与 V1→Vn 创作记录
            </label>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="btn btn-sm"
              disabled={nasBusy}
              onClick={async () => {
                setNasBusy(true);
                try {
                  const enabled = nasSchedule !== 'off';
                  await api.saveNasBackup({
                    enabled,
                    target_dir: nasTarget.trim(),
                    schedule_kind: nasSchedule,
                    hour: nasHour,
                    minute: nasMinute,
                    weekday: nasWeekday,
                    include_images: nasIncludeImages,
                    include_db: nasIncludeDb,
                  });
                  await loadNasState();
                  onNotify(
                    enabled
                      ? '已保存并启用 macOS 后台定时备份（关闭软件也会按时执行）'
                      : '已保存 NAS 备份配置（已关闭后台定时）'
                  );
                } catch (e: any) {
                  onNotify(`保存 NAS 备份配置失败: ${e.message}`);
                } finally {
                  setNasBusy(false);
                }
              }}
            >
              <Clock size={12} /> {nasSchedule === 'off' ? '保存配置' : '保存并启用定时'}
            </button>
            <button
              className="btn btn-primary btn-sm"
              disabled={nasBusy}
              onClick={async () => {
                setNasBusy(true);
                try {
                  const res = await api.runNasBackupNow(nasTarget.trim());
                  await loadNasState();
                  onNotify(res.message);
                } catch (e: any) {
                  onNotify(`立即备份失败: ${e.message}`);
                } finally {
                  setNasBusy(false);
                }
              }}
            >
              <Play size={12} /> {nasBusy ? '备份中…' : '立即备份到 NAS'}
            </button>
          </div>
        </div>

        {nasStatus && (
          <div
            style={{
              fontSize: 11.5,
              padding: '6px 10px',
              borderRadius: 6,
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              color: nasStatus.ok ? 'var(--text-muted)' : '#fca5a5',
              display: 'flex',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span>最近备份（{nasStatus.last_run_at}）：{nasStatus.message}</span>
            <span style={{ color: 'var(--text-dim)' }}>耗时 {(nasStatus.duration_ms / 1000).toFixed(1)}s</span>
          </div>
        )}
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

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        {/* Batch Claim */}
        <div className="section-box">
          <div className="section-label">
            <span>待认领资产批量归档（未关联角色 · 显示前 {unclaimed.length} 项）</span>
            <span className="chip chip-accent">已选 {selectedIds.length}</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 6 }}>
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, maxHeight: 420, overflowY: 'auto', alignContent: 'start' }}>
            {unclaimed.map((a) => {
              const checked = selectedIds.includes(a.id);
              const hasThumb = a.media_kind === 'image' && Boolean(a.thumb_url) && !a.thumb_url.endsWith('/');
              return (
                <div
                  key={a.id}
                  className={`card ${checked ? 'selected' : ''}`}
                  onClick={() => toggleSelect(a.id)}
                  style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', minHeight: 152 }}
                >
                  <div className="thumb-wrap" style={{ height: 108, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {hasThumb ? (
                      <img src={a.thumb_url} alt={a.filename} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, color: 'var(--text-dim)', fontSize: 11 }}>
                        <FileText size={26} />
                        <span>{a.media_kind || 'doc'}</span>
                      </div>
                    )}
                  </div>
                  <div className="card-body" style={{ padding: 6, flexShrink: 0 }}>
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 6 }}>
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 6 }}>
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
