import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, FolderPlus, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import { api } from '../api';
import { isNativeShell, notifyAssetsChanged } from '../dragdrop';
import type { AssetItem } from '../types';

interface DraftQueueItem {
  key: string;
  asset_id?: number;
  path?: string;
  label: string;
  thumb_url?: string;
  version_num: number;
  stage: 'explore' | 'candidate' | 'selected' | 'discarded';
  iteration_note: string;
  prompt_text: string;
}

interface Props {
  characterId?: number;
  characterLabel?: string;
  canonicalAssetId?: number | null;
  onClose: () => void;
  onAttached: () => void;
  onNotify: (msg: string) => void;
}

export const ProcessAttachModal: React.FC<Props> = ({
  characterId,
  characterLabel,
  canonicalAssetId,
  onClose,
  onAttached,
  onNotify,
}) => {
  const [queue, setQueue] = useState<DraftQueueItem[]>([]);
  const [pasteText, setPasteText] = useState('');
  const [libQuery, setLibQuery] = useState('');
  const [libResults, setLibResults] = useState<AssetItem[]>([]);
  const [searchingLib, setSearchingLib] = useState(false);
  const [stackKey, setStackKey] = useState('');
  const [autoChain, setAutoChain] = useState(true);
  const [linkToCanonical, setLinkToCanonical] = useState(Boolean(canonicalAssetId));
  const [submitting, setSubmitting] = useState(false);

  // 接管原生壳从访达拖入的真实路径
  useEffect(() => {
    const onNativeDrop = (ev: Event) => {
      const ce = ev as CustomEvent<{ paths?: string[] }>;
      const paths = (ce.detail?.paths || []).filter((p) => typeof p === 'string' && p.trim().length > 0);
      if (!paths.length) return;
      ev.preventDefault();
      setQueue((prev) => {
        const baseVer = prev.length ? Math.max(...prev.map((x) => x.version_num)) : 0;
        const added: DraftQueueItem[] = paths.map((p, i) => ({
          key: `path:${p}:${Date.now()}:${i}`,
          path: p.trim(),
          label: p.split('/').pop() || p,
          version_num: baseVer + i + 1,
          stage: 'explore',
          iteration_note: '',
          prompt_text: '',
        }));
        return [...prev, ...added];
      });
      onNotify(`已接管拖入的 ${paths.length} 个文件到过程稿队列`);
    };
    window.addEventListener('studio:native-drop', onNativeDrop);
    return () => window.removeEventListener('studio:native-drop', onNativeDrop);
  }, [onNotify]);

  const addPastedPaths = () => {
    const lines = pasteText
      .split(/\r?\n/)
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (!lines.length) return;
    setQueue((prev) => {
      const baseVer = prev.length ? Math.max(...prev.map((x) => x.version_num)) : 0;
      return [
        ...prev,
        ...lines.map((p, i) => ({
          key: `paste:${p}:${Date.now()}:${i}`,
          path: p,
          label: p.split('/').pop() || p,
          version_num: baseVer + i + 1,
          stage: 'explore' as const,
          iteration_note: '',
          prompt_text: '',
        })),
      ];
    });
    setPasteText('');
  };

  const searchLibrary = async () => {
    setSearchingLib(true);
    try {
      const res = await api.getAssets({ q: libQuery.trim() || undefined, limit: 18, offset: 0 });
      setLibResults(res.items || []);
    } catch (e: any) {
      onNotify(`检索库内素材失败: ${e.message}`);
    } finally {
      setSearchingLib(false);
    }
  };

  const addLibraryAsset = (a: AssetItem) => {
    if (queue.some((it) => it.asset_id === a.id)) return;
    setQueue((prev) => {
      const baseVer = prev.length ? Math.max(...prev.map((x) => x.version_num)) : 0;
      return [
        ...prev,
        {
          key: `asset:${a.id}`,
          asset_id: a.id,
          label: a.filename,
          thumb_url: a.thumb_url,
          version_num: baseVer + 1,
          stage: 'explore',
          iteration_note: '',
          prompt_text: '',
        },
      ];
    });
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= queue.length) return;
    setQueue((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy.map((it, i) => ({ ...it, version_num: i + 1 }));
    });
  };

  const handleSubmit = async () => {
    if (!queue.length) {
      onNotify('请先拖入文件、粘贴路径或从库内添加至少 1 张过程稿');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.attachProvenanceEntries({
        character_id: characterId,
        stack_key: stackKey.trim() || undefined,
        target_asset_id: linkToCanonical && canonicalAssetId ? canonicalAssetId : undefined,
        auto_chain_lineage: autoChain,
        items: queue.map((it) => ({
          asset_id: it.asset_id,
          path: it.path,
          version_num: Math.max(1, Number(it.version_num) || 1),
          stage: it.stage,
          iteration_note: it.iteration_note.trim() || undefined,
          prompt_text: it.prompt_text.trim() || undefined,
        })),
      });
      notifyAssetsChanged();
      onNotify(
        `已归档 ${res.attached_count} 张过程稿，新建演进链 ${res.lineage_created} 条` +
          (res.warnings.length ? `（警告 ${res.warnings.length} 条）` : '')
      );
      onAttached();
      onClose();
    } catch (e: any) {
      onNotify(`归档过程稿失败: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 500,
        background: 'rgba(6, 9, 18, 0.78)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        className="section-box"
        style={{
          width: 'min(920px, 95vw)',
          maxHeight: '88vh',
          overflowY: 'auto',
          background: '#111622',
          border: '1px solid rgba(103, 232, 249, 0.35)',
          boxShadow: '0 24px 64px rgba(0,0,0,0.65)',
          padding: 18,
          gap: 14,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderPlus size={16} color="var(--accent)" />
            <b style={{ fontSize: 15 }}>添加 / 拖入过程稿并设定版本号</b>
            {characterLabel && <span className="chip chip-accent">{characterLabel}</span>}
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <X size={15} />
          </button>
        </div>

        {/* Native Drop Zone Banner */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            border: '1px dashed rgba(103, 232, 249, 0.45)',
            background: 'rgba(103, 232, 249, 0.06)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 12,
            color: 'var(--text-muted)',
          }}
        >
          <Upload size={16} color="var(--accent)" style={{ flexShrink: 0 }} />
          <div>
            {isNativeShell() ? (
              <>
                <b style={{ color: 'var(--text)' }}>支持直接从访达拖入多张过程图</b>到本窗口，拖入后会自动按顺序排成{' '}
                <code>V1 / V2 / V3…</code>，也可在下方粘贴路径或从库内选图。
              </>
            ) : (
              <>
                在桌面客户端（<code>OC-Asset-Studio.app</code>）里可直接从访达拖入图片；当前在浏览器中，请在下方
                <b style={{ color: 'var(--text)' }}>粘贴本地路径</b>或<b style={{ color: 'var(--text)' }}>从库内搜索选图</b>。
              </>
            )}
          </div>
        </div>

        {/* Two Input Methods: Paste Paths & Search Library */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>方式 1：粘贴本地图片绝对路径（每行一个）</div>
            <textarea
              className="input mono"
              rows={3}
              placeholder="/Volumes/JD_SSD/.../draft_v1.png&#10;/Volumes/JD_SSD/.../draft_v2.png"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              style={{ fontSize: 11, resize: 'vertical' }}
            />
            <button className="btn btn-sm" onClick={addPastedPaths} style={{ alignSelf: 'flex-start' }}>
              <Plus size={12} /> 加入过程稿队列
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>方式 2：从素材库已有图片中搜索加入</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                placeholder="输入文件名或关键词，如 nagi / v2…"
                value={libQuery}
                onChange={(e) => setLibQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchLibrary()}
                style={{ fontSize: 11.5, flex: 1 }}
              />
              <button className="btn btn-sm" onClick={searchLibrary} disabled={searchingLib}>
                <Search size={12} /> {searchingLib ? '检索中…' : '检索'}
              </button>
            </div>
            {libResults.length > 0 && (
              <div
                style={{
                  maxHeight: 110,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  padding: 4,
                  background: 'var(--bg)',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                }}
              >
                {libResults.map((a) => (
                  <div
                    key={a.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      fontSize: 11,
                      padding: '2px 4px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      {a.thumb_url && (
                        <img
                          src={a.thumb_url}
                          alt=""
                          style={{ width: 26, height: 18, objectFit: 'cover', borderRadius: 3 }}
                        />
                      )}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        #{a.id} {a.filename}
                      </span>
                    </div>
                    <button className="btn btn-sm" style={{ padding: '1px 6px', fontSize: 10 }} onClick={() => addLibraryAsset(a)}>
                      + 加入
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Versioned Draft Queue */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>待归档过程稿队列（共 {queue.length} 张 · 可调整版本号与顺序）</div>
            {queue.length > 0 && (
              <button
                className="btn btn-sm"
                style={{ fontSize: 10.5 }}
                onClick={() => setQueue((prev) => prev.map((it, i) => ({ ...it, version_num: i + 1 })))}
              >
                按当前顺序重排为 V1..V{queue.length}
              </button>
            )}
          </div>

          {queue.length === 0 ? (
            <div
              style={{
                padding: '18px 12px',
                textAlign: 'center',
                fontSize: 12,
                color: 'var(--text-dim)',
                background: 'var(--bg)',
                borderRadius: 8,
                border: '1px solid var(--border)',
              }}
            >
              暂无待归档图片，请拖入本地图片、粘贴路径或从上方「从素材库搜索」加入。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {queue.map((it, idx) => {
                const thumbSrc = it.thumb_url || (it.path ? `/api/fs/thumb?path=${encodeURIComponent(it.path)}` : '');
                return (
                <div
                  key={it.key}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '48px 66px 1.2fr 92px 1.1fr 1fr 74px',
                    gap: 8,
                    alignItems: 'center',
                    padding: '7px 10px',
                    borderRadius: 8,
                    background: 'var(--bg)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div
                    style={{
                      width: 48,
                      height: 36,
                      borderRadius: 5,
                      overflow: 'hidden',
                      background: 'var(--canvas-tile-bg, #151821)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt={it.label}
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>图</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--accent)', fontWeight: 700 }}>V</span>
                    <input
                      type="number"
                      min={1}
                      className="input mono"
                      value={it.version_num}
                      onChange={(e) => {
                        const v = Math.max(1, parseInt(e.target.value, 10) || 1);
                        setQueue((prev) => prev.map((x, i) => (i === idx ? { ...x, version_num: v } : x)));
                      }}
                      style={{ width: 46, padding: '3px 5px', fontSize: 11.5 }}
                    />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {it.label}
                    </div>
                    {it.path && (
                      <div className="mono" style={{ fontSize: 9.5, color: 'var(--text-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {it.path}
                      </div>
                    )}
                  </div>
                  <select
                    className="select"
                    value={it.stage}
                    onChange={(e) =>
                      setQueue((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, stage: e.target.value as DraftQueueItem['stage'] } : x))
                      )
                    }
                    style={{ padding: '3px 6px', fontSize: 11 }}
                  >
                    <option value="explore">草稿</option>
                    <option value="candidate">候选</option>
                    <option value="selected">定稿</option>
                    <option value="discarded">废弃</option>
                  </select>
                  <input
                    className="input"
                    placeholder="改动说明（可留空）"
                    value={it.iteration_note}
                    onChange={(e) =>
                      setQueue((prev) => prev.map((x, i) => (i === idx ? { ...x, iteration_note: e.target.value } : x)))
                    }
                    style={{ padding: '3px 6px', fontSize: 11 }}
                  />
                  <input
                    className="input"
                    placeholder="提示词（可选）"
                    value={it.prompt_text}
                    onChange={(e) =>
                      setQueue((prev) => prev.map((x, i) => (i === idx ? { ...x, prompt_text: e.target.value } : x)))
                    }
                    style={{ padding: '3px 6px', fontSize: 11 }}
                  />
                  <div style={{ display: 'flex', gap: 3, justifyContent: 'flex-end' }}>
                    <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => moveItem(idx, -1)} title="上移">
                      <ArrowUp size={11} />
                    </button>
                    <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => moveItem(idx, 1)} title="下移">
                      <ArrowDown size={11} />
                    </button>
                    <button
                      className="icon-btn"
                      style={{ width: 22, height: 22, color: '#fb7185' }}
                      onClick={() => setQueue((prev) => prev.filter((_, i) => i !== idx))}
                      title="移除"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Chain & Stack Options */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            paddingTop: 6,
            borderTop: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', fontSize: 11.5 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
              <input type="checkbox" checked={autoChain} onChange={(e) => setAutoChain(e.target.checked)} />
              自动按 V1 → V2 → V3 顺序关联版本
            </label>
            {canonicalAssetId && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input type="checkbox" checked={linkToCanonical} onChange={(e) => setLinkToCanonical(e.target.checked)} />
                末尾自动关联到当前定稿
              </label>
            )}
            <input
              className="input"
              placeholder="版本组名（可选，留空自动归组）"
              value={stackKey}
              onChange={(e) => setStackKey(e.target.value)}
              style={{ width: 240, padding: '3px 8px', fontSize: 11.5 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-sm" onClick={onClose}>取消</button>
            <button
              className="btn btn-primary btn-sm"
              disabled={submitting || queue.length === 0}
              onClick={handleSubmit}
            >
              {submitting ? '归档中…' : `确认归档 ${queue.length} 张过程稿`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
