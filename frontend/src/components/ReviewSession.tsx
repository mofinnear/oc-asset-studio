import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Loader2, SkipForward, Trash2, Undo2, X } from 'lucide-react';
import { api } from '../api';
import type { AssetItem } from '../types';
import { statusLabel } from '../statusMeta';

/**
 * v1.8 逐张审阅面板。
 *
 * 设计口径（业主明确要求「我一点点去查看，然后改删了删」）：
 *  - 只做「人工判定」，不做任何自动画质识别，也不替业主动任何图片；
 *  - 「保留」只写 reviewed=1，不动素材的制作状态；
 *  - 「废弃」写 status='rejected' + reviewed=1，只是打标记；
 *  - 真正把文件挪进 99_待删除 必须由业主在素材库侧显式点「移入待删除区」；
 *  - 翻看（跳过/前后翻）绝不自动置位 reviewed。
 *
 * 队列一次性取回（分页 500），审阅过程中不再回头取数，
 * 因此不会出现「判定后条目离开服务端集合导致 offset 漂移」造成的漏项或重复。
 */

type Scope = 'unreviewed' | 'all' | 'rejected' | 'reviewed';

const PAGE = 250;
/** 单次会话最多载入的条目数，防止极端大库把浏览器内存吃满 */
const MAX_QUEUE = 6000;

const SCOPE_OPTIONS: { key: Scope; label: string; hint: string }[] = [
  { key: 'unreviewed', label: '未审阅', hint: '尚未判定过的素材（默认）' },
  { key: 'all', label: '全部素材', hint: '含已判定过的素材' },
  { key: 'rejected', label: '已标废弃', hint: '已标记为废弃、待移入待删除区的素材' },
  { key: 'reviewed', label: '已审阅', hint: '已判定过的素材' },
];

interface UndoEntry {
  id: number;
  prevStatus: string;
  prevReviewed: number;
  label: string;
}

interface Props {
  onClose: () => void;
  onNotify: (msg: string) => void;
  onRefreshAll: () => void;
  /** 审阅结束后通知素材库刷新列表 */
  onReviewed?: () => void;
}

export function ReviewSession({ onClose, onNotify, onRefreshAll, onReviewed }: Props) {
  const [scope, setScope] = useState<Scope>('unreviewed');
  const [queue, setQueue] = useState<AssetItem[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState({ loaded: 0, total: 0 });
  const [busy, setBusy] = useState(false);
  const [judged, setJudged] = useState(0);
  const [rejectedCount, setRejectedCount] = useState(0);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const decidedIdsRef = useRef<Set<number>>(new Set());
  const indexRef = useRef(0);
  const queueRef = useRef<AssetItem[]>([]);

  indexRef.current = index;
  queueRef.current = queue;

  // ---- 取队列：一次性分页取回，审阅期间不再回头取数 ----
  const loadQueue = useCallback(
    async (sc: Scope) => {
      setLoading(true);
      setLoadProgress({ loaded: 0, total: 0 });
      const acc: AssetItem[] = [];
      let offset = 0;
      let serverTotal = 0;
      try {
        for (let guard = 0; guard < 40; guard++) {
          const res = await api.getAssets({
            smart_view: sc === 'all' ? undefined : sc,
            // 审阅要逐张看，不折叠堆叠：每个版本单独成行
            collapse_stacks: false,
            limit: PAGE,
            offset,
          });
          serverTotal = res.total;
          acc.push(...res.items);
          offset += res.items.length;
          setLoadProgress({ loaded: acc.length, total: serverTotal });
          if (res.items.length === 0) break;
          if (acc.length >= serverTotal) break;
          if (acc.length >= MAX_QUEUE) {
            onNotify(`队列已达上限 ${MAX_QUEUE} 项，本轮只载入前 ${acc.length} 项`);
            break;
          }
        }
        decidedIdsRef.current = new Set();
        setUndoStack([]);
        setJudged(0);
        setRejectedCount(0);
        setQueue(acc);
        queueRef.current = acc;
        setIndex(0);
      } catch (e: any) {
        onNotify(`载入审阅队列失败: ${e.message}`);
      } finally {
        setLoading(false);
      }
    },
    [onNotify]
  );

  useEffect(() => {
    void loadQueue(scope);
  }, [scope, loadQueue]);

  // ---- 翻到下一张尚未判定的素材 ----
  const gotoNextUndecided = (from: number) => {
    const list = queueRef.current;
    let i = from;
    while (i < list.length && decidedIdsRef.current.has(list[i].id)) i++;
    setIndex(i);
  };

  const gotoPrev = () => {
    const list = queueRef.current;
    let i = indexRef.current - 1;
    while (i >= 0 && decidedIdsRef.current.has(list[i].id)) i--;
    setIndex(Math.max(0, i));
  };

  // ---- 判定：保留 / 废弃 ----
  const judge = useCallback(
    async (kind: 'keep' | 'reject') => {
      const list = queueRef.current;
      const cur = list[indexRef.current];
      if (!cur || busy) return;
      setBusy(true);
      try {
        const patch =
          kind === 'reject'
            ? { status: 'rejected', reviewed: 1 }
            : { reviewed: 1 };
        await api.updateAsset(cur.id, patch);
        decidedIdsRef.current.add(cur.id);
        setUndoStack((prev) =>
          [
            ...prev,
            {
              id: cur.id,
              prevStatus: cur.status || 'draft',
              prevReviewed: cur.reviewed ?? 0,
              label: kind === 'reject' ? '废弃' : '保留',
            },
          ].slice(-50)
        );
        // 本地同步显示，避免等待整表刷新
        setQueue((prev) =>
          prev.map((it) =>
            it.id === cur.id
              ? {
                  ...it,
                  reviewed: 1,
                  status: kind === 'reject' ? 'rejected' : it.status,
                }
              : it
          )
        );
        setJudged((n) => n + 1);
        if (kind === 'reject') setRejectedCount((n) => n + 1);
        // v1.8 修复：判定后立刻通知上层刷新（含 summary 三计数），否则侧栏计数停在旧值
        onReviewed?.();
        gotoNextUndecided(indexRef.current + 1);
      } catch (e: any) {
        onNotify(`保存判定失败: ${e.message}`);
      } finally {
        setBusy(false);
      }
    },
    [busy, onNotify]
  );

  // ---- 撤销上一次判定 ----
  const undoLast = useCallback(async () => {
    const stack = undoStack;
    const last = stack[stack.length - 1];
    if (!last || busy) return;
    setBusy(true);
    try {
      await api.updateAsset(last.id, {
        status: last.prevStatus,
        reviewed: last.prevReviewed,
      });
      decidedIdsRef.current.delete(last.id);
      setUndoStack((prev) => prev.slice(0, -1));
      setJudged((n) => Math.max(0, n - 1));
      if (last.label === '废弃') setRejectedCount((n) => Math.max(0, n - 1));
      setQueue((prev) =>
        prev.map((it) =>
          it.id === last.id
            ? { ...it, status: last.prevStatus, reviewed: last.prevReviewed }
            : it
        )
      );
      const pos = queueRef.current.findIndex((it) => it.id === last.id);
      if (pos >= 0) setIndex(pos);
      onNotify(`已撤销上一张的「${last.label}」判定`);
      // v1.8 修复：撤销同样要刷新上层计数
      onReviewed?.();
    } catch (e: any) {
      onNotify(`撤销失败: ${e.message}`);
    } finally {
      setBusy(false);
    }
  }, [undoStack, busy, onNotify]);

  // v1.8 修复：关闭面板统一走 closePanel（刷新 summary 计数 + 素材库列表），Esc 也必须走这里
  const closePanel = useCallback(() => {
    onRefreshAll();
    onReviewed?.();
    onClose();
  }, [onRefreshAll, onReviewed, onClose]);

  // ---- 面板内快捷键（组件自己处理；素材库全局快捷键在 reviewOpen 时会早退） ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        e.preventDefault();
        closePanel();
        return;
      }
      if (e.key === 'ArrowRight' || e.code === 'Space') {
        e.preventDefault();
        gotoNextUndecided(indexRef.current + 1);
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        gotoPrev();
        return;
      }
      if (k === 'k') {
        e.preventDefault();
        void judge('keep');
        return;
      }
      if (k === 'x') {
        e.preventDefault();
        void judge('reject');
        return;
      }
      if (k === 'z') {
        e.preventDefault();
        void undoLast();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const cur = queue[index] || null;
  const finished = !loading && queue.length > 0 && index >= queue.length;

  const handleClose = () => {
    closePanel();
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: 'rgba(6,7,10,0.97)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* 顶栏 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '10px 16px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--surface)',
          flexShrink: 0,
        }}
      >
        <b style={{ fontSize: 14 }}>逐张审阅</b>
        <select
          className="select"
          style={{ width: 132 }}
          value={scope}
          onChange={(e) => setScope(e.target.value as Scope)}
        >
          {SCOPE_OPTIONS.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
          {loading
            ? `载入中… ${loadProgress.loaded} / ${loadProgress.total}`
            : `队列 ${queue.length} 项 · 已判定 ${judged}（其中废弃 ${rejectedCount}）`}
        </span>
        <div style={{ flex: 1 }} />
        <button
          className="btn btn-sm"
          onClick={() => void undoLast()}
          disabled={undoStack.length === 0 || busy}
          title="撤销上一张判定 (Z)"
        >
          <Undo2 size={12} /> 撤销上一张
        </button>
        <button className="icon-btn" onClick={handleClose} title="关闭 (Esc)">
          <X size={16} />
        </button>
      </div>

      {/* 主体 */}
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        {/* 图片区 */}
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
            minWidth: 0,
            position: 'relative',
          }}
        >
          {loading ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-dim)' }}>
              <Loader2 size={16} /> 正在载入审阅队列… {loadProgress.loaded} / {loadProgress.total}
            </div>
          ) : finished ? (
            <div style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
              <div style={{ fontSize: 15, marginBottom: 6 }}>本轮审阅队列已走完</div>
              <div style={{ fontSize: 12 }}>
                共判定 {judged} 张，其中标记废弃 {rejectedCount} 张。
                <br />
                废弃的素材不会自动删除 —— 请到素材库「已标废弃」里点「移入待删除区」再清。
              </div>
              <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'center' }}>
                <button className="btn btn-sm" onClick={() => void loadQueue(scope)}>
                  重新载入队列
                </button>
                <button className="btn btn-primary btn-sm" onClick={handleClose}>
                  完成并返回素材库
                </button>
              </div>
            </div>
          ) : !cur ? (
            <div style={{ color: 'var(--text-dim)' }}>队列为空，没有可审阅的素材。</div>
          ) : cur.media_kind === 'image' ? (
            <img
              src={cur.raw_url}
              alt={cur.filename}
              style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
            />
          ) : (
            <div style={{ color: 'var(--text-dim)' }}>
              这一项是 {cur.media_kind} 文件，请回到素材库中查看。
            </div>
          )}

          {/* 左右翻页 */}
          {!loading && !finished && cur && (
            <>
              <button
                className="lightbox-nav"
                style={{ left: 16 }}
                onClick={gotoPrev}
                title="上一张 (←)"
              >
                <ChevronLeft size={22} />
              </button>
              <button
                className="lightbox-nav"
                style={{ right: 16 }}
                onClick={() => gotoNextUndecided(index + 1)}
                title="跳过这张 (→ / 空格)"
              >
                <ChevronRight size={22} />
              </button>
            </>
          )}
        </div>

        {/* 右侧信息与操作 */}
        <div
          style={{
            width: 268,
            flexShrink: 0,
            borderLeft: '1px solid var(--border)',
            background: 'var(--surface)',
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            overflowY: 'auto',
          }}
        >
          {cur && (
            <>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all' }}>{cur.filename}</div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-dim)', marginTop: 4, wordBreak: 'break-all' }}>
                  {cur.primary_path}
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                <span className="chip" style={{ color: 'var(--text-muted)' }}>
                  {cur.width}×{cur.height}
                </span>
                <span className="chip">{statusLabel(cur.status)}</span>
                <span className="chip" style={{ color: 'var(--warn)' }}>
                  {'★'.repeat(cur.rating) || '未评分'}
                </span>
                {cur.reviewed ? (
                  <span className="chip chip-accent">已判定</span>
                ) : (
                  <span className="chip">未判定</span>
                )}
                {cur.alias_count > 1 && <span className="chip">{cur.alias_count} 副本</span>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <button
                  className="btn btn-primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => void judge('keep')}
                  disabled={busy}
                >
                  <Check size={14} /> 保留 (K)
                </button>
                <button
                  className="btn btn-danger"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => void judge('reject')}
                  disabled={busy}
                >
                  <Trash2 size={14} /> 标为废弃 (X)
                </button>
                <button
                  className="btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => gotoNextUndecided(index + 1)}
                  disabled={busy}
                >
                  <SkipForward size={14} /> 跳过这一张 (→)
                </button>
              </div>

              <div style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.7 }}>
                K 保留 · X 标为废弃 · → / 空格 跳过 · ← 上一张 · Z 撤销 · Esc 退出
                <br />
                「废弃」只是打标记，不会删除文件；文件要由你在素材库里手动移入 99_待删除区。
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
