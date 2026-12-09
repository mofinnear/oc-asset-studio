import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCheck2,
  FolderPlus,
  GitBranch,
  Layers,
  Pencil,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../api';
import { ProcessAttachModal } from './ProcessAttachModal';
import type {
  ProvenanceCharacterDetail,
  ProvenanceCharacterSummary,
  ProvenanceOverview,
  ProvenanceSession,
} from '../types';

interface Props {
  onOpenLineage: (assetId: number) => void;
  onNotify: (msg: string) => void;
}

const EVIDENCE_STYLES: Record<string, { bg: string; color: string; border: string; label: string }> = {
  full: {
    bg: 'rgba(16, 185, 129, 0.22)',
    color: '#34d399',
    border: '1px solid rgba(52, 211, 153, 0.5)',
    label: '完整证据',
  },
  partial: {
    bg: 'rgba(245, 158, 11, 0.16)',
    color: '#fbbf24',
    border: '1px solid rgba(251, 191, 36, 0.42)',
    label: '部分证据',
  },
  none: {
    bg: 'transparent',
    color: '#94a3b8',
    border: '1px dashed rgba(148, 163, 184, 0.45)',
    label: '仅文件指纹',
  },
};

const SCOPE_STYLES: Record<string, { bg: string; color: string; border: string; label: string }> = {
  character: {
    bg: 'rgba(103, 232, 249, 0.14)',
    color: '#67e8f9',
    border: '1px solid rgba(103, 232, 249, 0.4)',
    label: '本角色 (character)',
  },
  roster: {
    bg: 'rgba(167, 139, 250, 0.16)',
    color: '#c4b5fd',
    border: '1px solid rgba(167, 139, 250, 0.45)',
    label: '跨角色原创 (roster)',
  },
  outside: {
    bg: 'rgba(244, 63, 94, 0.18)',
    color: '#fb7185',
    border: '1px solid rgba(244, 63, 94, 0.5)',
    label: '范围外引用 (outside)',
  },
};

const stageReasonFallback = (stage: string, status: string, versionNum: number, isCanonical: boolean) => {
  if (isCanonical) return '该角色的 canonical 资产';
  if (stage === 'selected') return `库内状态为 ${status || 'final'}（已定稿/已入选）`;
  if (stage === 'candidate') return `库内状态为 ${status || 'candidate'} 或版本链 V${versionNum}`;
  if (stage === 'discarded') return `库内状态为 ${status || 'discarded'}`;
  return `库内状态为 ${status || 'draft'}（自动推导为探索稿）`;
};

const EvidenceTriBar: React.FC<{ full: number; partial: number; none: number; total: number }> = ({
  full,
  partial,
  none,
  total,
}) => {
  const denom = Math.max(1, total);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 140 }}>
      <div
        style={{
          height: 7,
          borderRadius: 999,
          overflow: 'hidden',
          display: 'flex',
          background: 'rgba(255,255,255,0.06)',
        }}
        title={`完整 ${full} / 部分 ${partial} / 仅指纹 ${none}`}
      >
        {full > 0 && <div style={{ width: `${(full / denom) * 100}%`, background: '#34d399' }} />}
        {partial > 0 && <div style={{ width: `${(partial / denom) * 100}%`, background: '#fbbf24' }} />}
        {none > 0 && <div style={{ width: `${(none / denom) * 100}%`, background: 'rgba(148,163,184,0.35)' }} />}
      </div>
      <div className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', display: 'flex', gap: 8 }}>
        <span style={{ color: '#34d399' }}>完整 {full}</span>
        <span style={{ color: '#fbbf24' }}>部分 {partial}</span>
        <span>仅指纹 {none}</span>
      </div>
    </div>
  );
};

export const ProvenanceView: React.FC<Props> = ({ onOpenLineage, onNotify }) => {
  const [overview, setOverview] = useState<ProvenanceOverview | null>(null);
  const [sessions, setSessions] = useState<ProvenanceSession[]>([]);
  const [characters, setCharacters] = useState<ProvenanceCharacterSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [wlFilter, setWlFilter] = useState<string>('all');
  const [q, setQ] = useState<string>('');
  const [expandedSessionId, setExpandedSessionId] = useState<number | null>(null);

  const [selectedCharId, setSelectedCharId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ProvenanceCharacterDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [openPromptIds, setOpenPromptIds] = useState<Record<number, boolean>>({});
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [editingAssetId, setEditingAssetId] = useState<number | null>(null);
  const [editVer, setEditVer] = useState<number>(1);
  const [editStage, setEditStage] = useState<string>('explore');
  const [editNote, setEditNote] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState(false);

  const reloadAll = () => {
    setLoading(true);
    setErrorMsg(null);
    Promise.all([
      api.getProvenanceOverview(),
      api.getProvenanceSessions(),
      api.getProvenanceCharacters(),
    ])
      .then(([ov, sess, chars]) => {
        setOverview(ov);
        setSessions(sess);
        setCharacters(chars);
      })
      .catch((e: any) => {
        setErrorMsg(e.message || '当前后端尚未合入 /api/provenance 数据层接口');
      })
      .finally(() => setLoading(false));
  };

  const reloadDetail = (cid: number) => {
    setLoadingDetail(true);
    api
      .getProvenanceCharacterDetail(cid)
      .then((d) => {
        setDetail(d);
        setOpenPromptIds({});
      })
      .catch((e: any) => onNotify(`加载角色过程档案失败: ${e.message}`))
      .finally(() => setLoadingDetail(false));
  };

  useEffect(() => {
    reloadAll();
  }, []);

  useEffect(() => {
    if (selectedCharId === null) {
      setDetail(null);
      setEditingAssetId(null);
      return;
    }
    reloadDetail(selectedCharId);
  }, [selectedCharId]);

  const startEditEntry = (e: { asset_id: number; version_num: number; stage: string; iteration_note: string }) => {
    setEditingAssetId(e.asset_id);
    setEditVer(e.version_num || 1);
    setEditStage(e.stage || 'explore');
    setEditNote(e.iteration_note || '');
  };

  const saveEditEntry = async (assetId: number) => {
    setSavingEdit(true);
    try {
      await api.updateProvenanceEntry(assetId, {
        version_num: Math.max(1, Number(editVer) || 1),
        stage: editStage,
        iteration_note: editNote,
      });
      setEditingAssetId(null);
      onNotify(`已更新资产 #${assetId} 为 V${Math.max(1, Number(editVer) || 1)}`);
      if (selectedCharId !== null) reloadDetail(selectedCharId);
      reloadAll();
    } catch (err: any) {
      onNotify(`保存失败: ${err.message}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text);
    onNotify(`已复制${label}`);
  };

  const filteredCharacters = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return characters.filter((c) => {
      if (wlFilter !== 'all' && c.world_line_code !== wlFilter) return false;
      if (!kw) return true;
      return (
        c.code.toLowerCase().includes(kw) ||
        c.name_zh.toLowerCase().includes(kw) ||
        c.name_en.toLowerCase().includes(kw) ||
        c.world_line_code.toLowerCase().includes(kw) ||
        c.archetype.toLowerCase().includes(kw)
      );
    });
  }, [characters, wlFilter, q]);

  const worldLineCodes = useMemo(
    () => Array.from(new Set(characters.map((c) => c.world_line_code).filter(Boolean))).sort(),
    [characters]
  );

  if (loading) {
    return <div className="scroll-area" style={{ color: 'var(--text-muted)' }}>正在加载创作过程档案…</div>;
  }

  if (errorMsg || !overview) {
    return (
      <div className="scroll-area">
        <div className="section-box" style={{ maxWidth: 640, margin: '40px auto', padding: 24, gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fbbf24', fontWeight: 600 }}>
            <ShieldAlert size={18} /> 创作过程档案后端接口未就绪
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>
            前端「创作过程档案」视图已就绪，正在等待后端合入 <code>dev/provenance</code> 分支的 <code>/api/provenance/*</code> 接口。
          </div>
          <div className="mono" style={{ fontSize: 11, color: 'var(--text-dim)' }}>{errorMsg}</div>
        </div>
      </div>
    );
  }

  // LEVEL 2: CHARACTER PROVENANCE DETAIL
  if (selectedCharId !== null) {
    const charSessions = detail
      ? sessions.filter((s) => detail.summary.sessions.includes(s.slug))
      : [];

    return (
      <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button className="btn btn-sm" onClick={() => setSelectedCharId(null)}>
              <ArrowLeft size={14} /> 返回全库总览
            </button>
            <span className="chip chip-accent">
              <FileCheck2 size={11} /> 创作过程证明档案
            </span>
            {detail && (
              <>
                <h2 style={{ margin: 0, fontSize: 18 }}>
                  #{detail.summary.code} {detail.summary.name_zh}{' '}
                  <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>({detail.summary.name_en})</span>
                </h2>
                {detail.summary.world_line_code && (
                  <span className="chip chip-violet">{detail.summary.world_line_code}</span>
                )}
              </>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="btn btn-sm"
              style={{ borderColor: 'rgba(103, 232, 249, 0.5)', color: 'var(--accent)' }}
              onClick={() => setShowAttachModal(true)}
            >
              <FolderPlus size={13} /> 拖入 / 添加过程稿
            </button>
            <a
              href={`/api/provenance/characters/${selectedCharId}/export`}
              download
              className="btn btn-primary btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <Download size={13} /> 导出本角色证明档案 (HTML)
            </a>
          </div>
        </div>

        {showAttachModal && detail && (
          <ProcessAttachModal
            characterId={selectedCharId}
            characterLabel={`#${detail.summary.code} ${detail.summary.name_zh}`}
            canonicalAssetId={detail.summary.canonical_asset_id}
            onClose={() => setShowAttachModal(false)}
            onAttached={() => {
              reloadDetail(selectedCharId);
              reloadAll();
            }}
            onNotify={onNotify}
          />
        )}

        {loadingDetail || !detail ? (
          <div style={{ color: 'var(--text-muted)' }}>加载角色明细中…</div>
        ) : (
          <>
            {/* ① Character Summary Card */}
            <div className="section-box" style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr', gap: 16 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>角色基本信息</div>
                <div style={{ fontSize: 13 }}>
                  <b>{detail.summary.name_zh}</b> · {detail.summary.archetype}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  所属世界线：{detail.summary.world_line_code || '未标注'}{' '}
                  {detail.summary.world_names.join(' / ')}
                </div>
                <div className="mono" style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                  Canonical 资产 ID：{detail.summary.canonical_asset_id ?? '无'} · 首末产出：
                  {(detail.summary.first_asset_at || '-').slice(0, 10)} → {(detail.summary.last_asset_at || '-').slice(0, 10)}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>可查证规模 & 阶段推导分布</div>
                <div style={{ display: 'flex', gap: 12, fontSize: 12.5 }}>
                  <span>过程稿 <b>{detail.summary.asset_total}</b></span>
                  <span>批次 <b>{detail.summary.session_count}</b></span>
                  <span>提示词 <b>{detail.summary.prompt_covered}</b></span>
                  <span>谱系 <b>{detail.summary.lineage_covered}</b></span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                  <span className="chip">探索 {detail.summary.stages.explore}</span>
                  <span className="chip chip-accent">候选 {detail.summary.stages.candidate}</span>
                  <span className="chip chip-final">入选 {detail.summary.stages.selected}</span>
                  {detail.summary.stages.discarded > 0 && (
                    <span className="chip">淘汰 {detail.summary.stages.discarded}</span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>证据等级分布（三色区分强度）</div>
                <EvidenceTriBar
                  full={detail.summary.evidence.full}
                  partial={detail.summary.evidence.partial}
                  none={detail.summary.evidence.none}
                  total={detail.summary.asset_total}
                />
              </div>
            </div>

            {/* ② Character Sessions Timeline */}
            <div className="section-box">
              <div className="section-label">
                <span>② 参与的创作批次时间线（{charSessions.length} 批）</span>
              </div>
              {charSessions.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>暂无批次记录</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {charSessions.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                          {s.title} <span className="chip" style={{ marginLeft: 6 }}>{s.tool_chain}</span>
                          {s.world_line_code && <span className="chip chip-violet" style={{ marginLeft: 6 }}>{s.world_line_code}</span>}
                        </div>
                        <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-dim)', marginTop: 3, wordBreak: 'break-all' }}>
                          目录：{s.batch_dir}
                        </div>
                      </div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right' }}>
                        <div>{s.started_at} → {s.ended_at}</div>
                        <div style={{ color: 'var(--text-dim)' }}>本批共 {s.asset_count} 稿 / {s.character_count} 角色</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ③ Process Entries Table */}
            <div className="section-box">
              <div className="section-label">
                <span>③ 过程稿明细表（{detail.entries.length} 条 · 展示完整磁盘绝对路径与 SHA-256 指纹）</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                  <thead>
                    <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                      <th style={{ padding: '7px 8px' }}>预览与绝对路径</th>
                      <th style={{ padding: '7px 8px', width: 120 }}>批次 / 引擎</th>
                      <th style={{ padding: '7px 8px', width: 155 }}>阶段与推导依据</th>
                      <th style={{ padding: '7px 8px', width: 92 }}>证据等级</th>
                      <th style={{ padding: '7px 8px', width: 165 }}>SHA-256 / 种子 / 备注</th>
                      <th style={{ padding: '7px 8px', width: 110 }}>提示词 / 时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.entries.map((e) => {
                      const evStyle = EVIDENCE_STYLES[e.evidence] || EVIDENCE_STYLES.none;
                      const isOpen = !!openPromptIds[e.asset_id];
                      const reason =
                        e.selected_reason ||
                        stageReasonFallback(e.stage, e.status, e.version_num, e.is_canonical);
                      return (
                        <React.Fragment key={e.asset_id}>
                          <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', verticalAlign: 'top' }}>
                            <td style={{ padding: '8px' }}>
                              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                                {e.thumb_rel && (
                                  <img
                                    src={`/media/thumb/${e.thumb_rel}`}
                                    alt={e.filename}
                                    onClick={() => onOpenLineage(e.asset_id)}
                                    style={{ width: 56, height: 38, objectFit: 'cover', borderRadius: 4, cursor: 'pointer', flexShrink: 0 }}
                                    loading="lazy"
                                  />
                                )}
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, color: 'var(--text)' }}>
                                    {e.filename}{' '}
                                    {e.is_canonical && <span className="chip chip-final" style={{ fontSize: 10 }}>Canonical</span>}
                                  </div>
                                  <div
                                    className="mono"
                                    style={{ fontSize: 10, color: 'var(--text-dim)', wordBreak: 'break-all', marginTop: 2 }}
                                  >
                                    {e.primary_path}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td style={{ padding: '8px' }}>
                              <div>{e.session_title || e.folder_name}</div>
                              <div style={{ fontSize: 10.5, color: 'var(--text-dim)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span>{e.asset_type} · {e.engine} · <b style={{ color: 'var(--accent)' }}>V{e.version_num}</b></span>
                                <button
                                  className="icon-btn"
                                  style={{ width: 18, height: 18 }}
                                  title="修改第几版 / 阶段 / 过程备注"
                                  onClick={() =>
                                    editingAssetId === e.asset_id ? setEditingAssetId(null) : startEditEntry(e)
                                  }
                                >
                                  <Pencil size={10} />
                                </button>
                              </div>
                            </td>
                            <td style={{ padding: '8px' }}>
                              <span className={`chip ${e.stage === 'selected' ? 'chip-final' : e.stage === 'candidate' ? 'chip-accent' : ''}`}>
                                {e.stage_label}
                              </span>
                              <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 3, lineHeight: 1.4 }}>
                                依据：{reason}
                              </div>
                            </td>
                            <td style={{ padding: '8px' }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 10.5,
                                  fontWeight: e.evidence === 'full' ? 600 : 400,
                                  background: evStyle.bg,
                                  color: evStyle.color,
                                  border: evStyle.border,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {e.evidence_label || evStyle.label}
                              </span>
                            </td>
                            <td style={{ padding: '8px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }} title={e.sha256}>
                                  {e.sha256.slice(0, 14)}…
                                </span>
                                <button
                                  className="icon-btn"
                                  style={{ width: 18, height: 18 }}
                                  title="复制完整 SHA-256"
                                  onClick={() => copyText(e.sha256, 'SHA-256')}
                                >
                                  <Copy size={10} />
                                </button>
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 2 }}>
                                Seed：上游未提供
                              </div>
                              <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 1 }}>
                                备注：{e.iteration_note ? e.iteration_note : '上游未提供'}
                              </div>
                            </td>
                            <td style={{ padding: '8px' }}>
                              {e.prompts.length > 0 ? (
                                <button
                                  className="btn btn-sm"
                                  style={{ padding: '2px 7px', fontSize: 10.5 }}
                                  onClick={() =>
                                    setOpenPromptIds((prev) => ({ ...prev, [e.asset_id]: !prev[e.asset_id] }))
                                  }
                                >
                                  {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />} 提示词 ({e.prompts.length})
                                </button>
                              ) : (
                                <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>无提示词记录</span>
                              )}
                              <div className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 4 }}>
                                {(e.created_at || '').slice(0, 19).replace('T', ' ')}
                              </div>
                            </td>
                          </tr>
                          {editingAssetId === e.asset_id && (
                            <tr style={{ background: 'rgba(103, 232, 249, 0.06)', borderBottom: '1px solid var(--border)' }}>
                              <td colSpan={6} style={{ padding: '8px 12px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
                                  <span style={{ color: 'var(--accent)', fontWeight: 600 }}>编辑过程稿 #{e.asset_id}：</span>
                                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    第几版 V
                                    <input
                                      type="number"
                                      min={1}
                                      className="input mono"
                                      value={editVer}
                                      onChange={(ev) => setEditVer(Math.max(1, parseInt(ev.target.value, 10) || 1))}
                                      style={{ width: 52, padding: '2px 6px', fontSize: 11.5 }}
                                    />
                                  </label>
                                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    阶段
                                    <select
                                      className="select"
                                      value={editStage}
                                      onChange={(ev) => setEditStage(ev.target.value)}
                                      style={{ padding: '2px 6px', fontSize: 11.5 }}
                                    >
                                      <option value="explore">探索稿</option>
                                      <option value="candidate">候选稿</option>
                                      <option value="selected">入选稿</option>
                                      <option value="discarded">淘汰稿</option>
                                    </select>
                                  </label>
                                  <input
                                    className="input"
                                    placeholder="真实过程备注（留空则显示上游未提供）"
                                    value={editNote}
                                    onChange={(ev) => setEditNote(ev.target.value)}
                                    style={{ flex: 1, minWidth: 200, padding: '2px 8px', fontSize: 11.5 }}
                                  />
                                  <button
                                    className="btn btn-primary btn-sm"
                                    style={{ padding: '2px 10px', fontSize: 11 }}
                                    disabled={savingEdit}
                                    onClick={() => saveEditEntry(e.asset_id)}
                                  >
                                    {savingEdit ? '保存中…' : '保存'}
                                  </button>
                                  <button
                                    className="btn btn-sm"
                                    style={{ padding: '2px 8px', fontSize: 11 }}
                                    onClick={() => setEditingAssetId(null)}
                                  >
                                    取消
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                          {isOpen && e.prompts.length > 0 && (
                            <tr style={{ background: 'rgba(103,232,249,0.04)' }}>
                              <td colSpan={6} style={{ padding: '8px 14px' }}>
                                {e.prompts.map((pr, idx) => (
                                  <div key={idx} style={{ marginBottom: idx < e.prompts.length - 1 ? 8 : 0 }}>
                                    <div style={{ fontSize: 10.5, color: 'var(--accent)', marginBottom: 3 }}>
                                      Prompt #{idx + 1} {pr.model_name ? `· 模型：${pr.model_name}` : ''} · Seed：{pr.seed || '上游未提供'}
                                    </div>
                                    <div
                                      className="mono"
                                      style={{
                                        fontSize: 11,
                                        color: 'var(--text)',
                                        whiteSpace: 'pre-wrap',
                                        wordBreak: 'break-word',
                                        padding: '6px 8px',
                                        borderRadius: 6,
                                        background: 'rgba(0,0,0,0.35)',
                                        border: '1px solid var(--border)',
                                      }}
                                    >
                                      {pr.prompt_text}
                                    </div>
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* ④ Lineage Links Table (3-tier scope: character / roster / outside) */}
            <div className="section-box">
              <div className="section-label">
                <span>④ 谱系链路表（{detail.lineage_links.length} 条 · 三档归属区分：本角色 / 跨角色原创 / 范围外引用）</span>
              </div>
              {detail.lineage_links.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>该角色暂无谱系边记录</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                    <thead>
                      <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                        <th style={{ padding: '7px 8px', width: 95 }}>方向 / 关系</th>
                        <th style={{ padding: '7px 8px' }}>端点文件与绝对路径</th>
                        <th style={{ padding: '7px 8px', width: 140 }}>SHA-256</th>
                        <th style={{ padding: '7px 8px', width: 170 }}>归属层级</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.lineage_links.map((lk) => {
                        const sc = SCOPE_STYLES[lk.scope] || SCOPE_STYLES.outside;
                        return (
                          <tr key={`${lk.edge_id}-${lk.direction}-${lk.asset_id}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                            <td style={{ padding: '7px 8px' }}>
                              <div>{lk.direction === 'parent' ? '↑ 上游父稿' : '↓ 下游衍生'}</div>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>
                                {lk.relation_type}{lk.note ? ` · ${lk.note}` : ''}
                              </div>
                            </td>
                            <td style={{ padding: '7px 8px' }}>
                              <div style={{ fontWeight: 500 }}>{lk.filename}</div>
                              <div className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', wordBreak: 'break-all' }}>
                                {lk.primary_path}
                              </div>
                            </td>
                            <td className="mono" style={{ padding: '7px 8px', fontSize: 10, color: 'var(--text-muted)' }}>
                              {lk.sha256.slice(0, 14)}…
                            </td>
                            <td style={{ padding: '7px 8px' }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  fontSize: 10.5,
                                  background: sc.bg,
                                  color: sc.color,
                                  border: sc.border,
                                }}
                              >
                                {sc.label}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* ⑤ Dynamic Honest Disclosure (verbatim from backend) */}
            {detail.disclosure && detail.disclosure.length > 0 && (
              <div className="section-box" style={{ borderColor: 'rgba(251, 191, 36, 0.3)', background: 'rgba(251, 191, 36, 0.04)' }}>
                <div className="section-label">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#fbbf24' }}>
                    <ShieldCheck size={14} /> 档案证据边界与诚实声明（由后端按库内实测动态生成）
                  </span>
                </div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.7 }}>
                  {detail.disclosure.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // LEVEL 1: FULL-LIBRARY PROVENANCE OVERVIEW
  return (
    <div className="scroll-area" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>创作过程档案（原创证明与全链路追溯）</h2>
          <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>
            所有统计均来自库内可查证字段（提示词记录、谱系边、文件时间戳与 SHA-256 指纹），生成时间：{overview.generated_at}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className="btn btn-sm"
            style={{ borderColor: 'rgba(103, 232, 249, 0.5)', color: 'var(--accent)' }}
            onClick={() => setShowAttachModal(true)}
          >
            <FolderPlus size={13} /> 拖入 / 添加过程稿
          </button>
          <a
            href="/api/provenance/export"
            download
            className="btn btn-primary btn-sm"
            style={{ textDecoration: 'none' }}
          >
            <Download size={13} /> 导出全库证明档案 (HTML)
          </a>
        </div>
      </div>

      {showAttachModal && selectedCharId === null && (
        <ProcessAttachModal
          onClose={() => setShowAttachModal(false)}
          onAttached={() => reloadAll()}
          onNotify={onNotify}
        />
      )}

      {/* Top 4 KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
        <div className="section-box" style={{ gap: 4 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>覆盖原创角色</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--accent)' }}>{overview.character_count}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>全集可追溯档案</div>
        </div>
        <div className="section-box" style={{ gap: 4 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>全库过程覆盖率</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span
              style={{
                fontSize: 24,
                fontWeight: 700,
                color: overview.library_coverage_percent < 20 ? '#fbbf24' : '#34d399',
              }}
            >
              {overview.library_coverage_percent.toFixed(1)}%
            </span>
            <span className="mono" style={{ fontSize: 12, color: 'var(--text-dim)' }}>
              {overview.assets_with_process} / {overview.library_asset_total}
            </span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            已归档 {overview.assets_with_process} 条（探索 {overview.stages.explore} · 候选 {overview.stages.candidate} · 入选 {overview.stages.selected}）
          </div>
        </div>
        <div className="section-box" style={{ gap: 4 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>创作批次</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--accent-2)' }}>{overview.session_count}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>提示词覆盖 {overview.prompt_covered} / {overview.assets_with_process} 项</div>
        </div>
        <div className="section-box" style={{ gap: 4 }}>
          <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>已归档子集证据覆盖率</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#34d399' }}>
            {overview.evidence_coverage_percent.toFixed(1)}%
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
            仅统计已归档 {overview.assets_with_process} 条子集（非全库）
          </div>
          <EvidenceTriBar
            full={overview.evidence.full}
            partial={overview.evidence.partial}
            none={overview.evidence.none}
            total={overview.assets_with_process}
          />
        </div>
      </div>

      {/* 14 Creation Sessions Timeline */}
      <div className="section-box">
        <div className="section-label">
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Layers size={13} color="var(--accent)" /> 创作批次时间线（共 {sessions.length} 批 · 点击展开查看绝对目录与覆盖角色）
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {sessions.map((s) => {
            const expanded = expandedSessionId === s.id;
            const sessChars = characters.filter((c) => c.sessions.includes(s.slug));
            return (
              <div
                key={s.id}
                style={{
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--bg)',
                  overflow: 'hidden',
                }}
              >
                <div
                  onClick={() => setExpandedSessionId(expanded ? null : s.id)}
                  style={{
                    padding: '8px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <b style={{ fontSize: 12.5 }}>{s.title}</b>
                    {s.world_line_code && <span className="chip chip-violet">{s.world_line_code}</span>}
                    <span className="chip">{s.tool_chain}</span>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0 }}>
                    {s.started_at.slice(0, 10)} → {s.ended_at.slice(0, 10)} · {s.asset_count} 稿 / {s.character_count} 角色
                  </div>
                </div>
                {expanded && (
                  <div style={{ padding: '8px 14px 12px', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-dim)', wordBreak: 'break-all' }}>
                      批次目录：{s.batch_dir}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{s.notes}</div>
                    {sessChars.length > 0 && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                        {sessChars.map((c) => (
                          <button
                            key={c.character_id}
                            className="chip chip-accent"
                            style={{ cursor: 'pointer', border: '1px solid rgba(103,232,249,0.35)' }}
                            onClick={() => setSelectedCharId(c.character_id)}
                          >
                            #{c.code} {c.name_zh}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Characters Evidence Matrix */}
      <div className="section-box">
        <div className="section-label" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <GitBranch size={13} color="var(--accent-2)" /> {characters.length} 位角色证据分布表（点击任意行查看完整证明档案）
          </span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <select
              className="select"
              style={{ padding: '3px 8px', fontSize: 11.5 }}
              value={wlFilter}
              onChange={(e) => setWlFilter(e.target.value)}
            >
              <option value="all">全部世界线 ({characters.length})</option>
              {worldLineCodes.map((wl) => (
                <option key={wl} value={wl}>{wl}</option>
              ))}
            </select>
            <div style={{ position: 'relative', width: 180 }}>
              <Search size={12} style={{ position: 'absolute', left: 8, top: 7, color: 'var(--text-dim)' }} />
              <input
                className="input"
                style={{ width: '100%', padding: '4px 8px 4px 24px', fontSize: 11.5 }}
                placeholder="搜索编号/角色名…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                <th style={{ padding: '8px 10px' }}>角色</th>
                <th style={{ padding: '8px 8px', width: 85 }}>世界线</th>
                <th style={{ padding: '8px 8px', width: 75 }}>过程稿</th>
                <th style={{ padding: '8px 8px', width: 90 }}>提示词可查</th>
                <th style={{ padding: '8px 8px', width: 85 }}>谱系可查</th>
                <th style={{ padding: '8px 8px', width: 200 }}>证据等级（完整 / 部分 / 仅指纹）</th>
                <th style={{ padding: '8px 8px', width: 90 }}>导出</th>
              </tr>
            </thead>
            <tbody>
              {filteredCharacters.map((c) => (
                <tr
                  key={c.character_id}
                  onClick={() => setSelectedCharId(c.character_id)}
                  style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer' }}
                >
                  <td style={{ padding: '7px 10px' }}>
                    <span className="mono" style={{ color: 'var(--accent)', marginRight: 6 }}>#{c.code}</span>
                    <b>{c.name_zh}</b>
                    <span style={{ color: 'var(--text-dim)', marginLeft: 6, fontSize: 11 }}>{c.name_en}</span>
                  </td>
                  <td style={{ padding: '7px 8px' }}>
                    <span className="chip chip-violet">{c.world_line_code || '-'}</span>
                  </td>
                  <td className="mono" style={{ padding: '7px 8px' }}>{c.asset_total}</td>
                  <td className="mono" style={{ padding: '7px 8px', color: c.prompt_covered > 0 ? '#34d399' : 'var(--text-dim)' }}>
                    {c.prompt_covered}
                  </td>
                  <td className="mono" style={{ padding: '7px 8px', color: c.lineage_covered > 0 ? '#67e8f9' : 'var(--text-dim)' }}>
                    {c.lineage_covered}
                  </td>
                  <td style={{ padding: '7px 8px' }}>
                    <EvidenceTriBar
                      full={c.evidence.full}
                      partial={c.evidence.partial}
                      none={c.evidence.none}
                      total={c.asset_total}
                    />
                  </td>
                  <td style={{ padding: '7px 8px' }} onClick={(e) => e.stopPropagation()}>
                    <a
                      href={`/api/provenance/characters/${c.character_id}/export`}
                      download
                      className="btn btn-sm"
                      style={{ textDecoration: 'none', padding: '2px 8px', fontSize: 11 }}
                    >
                      HTML
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
