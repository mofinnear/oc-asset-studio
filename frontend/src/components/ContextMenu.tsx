import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onClick?: () => void;
  submenu?: { id: string; label: string; color?: string; onClick: () => void }[];
}

interface ContextMenuProps {
  x: number;
  y: number;
  header?: string;
  items: ContextMenuItem[];
  ratingBar?: {
    current: number;
    onRate: (rating: number) => void;
  };
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  header,
  items,
  ratingBar,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSub, setOpenSub] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    let top = y;
    if (left + rect.width > vw - 12) left = Math.max(12, vw - rect.width - 12);
    if (top + rect.height > vh - 12) top = Math.max(12, vh - rect.height - 12);
    setPos({ left, top });
  }, [x, y, items.length]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[120] min-w-[228px] max-w-[280px] rounded-xl border border-white/15 bg-[#171923]/95 backdrop-blur-xl shadow-2xl shadow-black/70 py-1.5 text-[12.5px] text-slate-200 select-none animate-in fade-in duration-100"
    >
      {header && (
        <div className="px-3 py-1.5 text-[11px] font-medium text-slate-400 truncate border-b border-white/10 mb-1">
          {header}
        </div>
      )}

      {ratingBar && (
        <div className="px-3 py-1.5 flex items-center justify-between border-b border-white/10 mb-1">
          <span className="text-[11px] text-slate-400">评分</span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              title="清除评分 (0)"
              onClick={() => {
                ratingBar.onRate(0);
                onClose();
              }}
              className={`px-1.5 py-0.5 rounded text-[10px] transition ${
                ratingBar.current === 0
                  ? 'bg-white/15 text-white'
                  : 'text-slate-500 hover:text-slate-200 hover:bg-white/10'
              }`}
            >
              0
            </button>
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                title={`${star} 星`}
                onClick={() => {
                  ratingBar.onRate(star);
                  onClose();
                }}
                className={`px-0.5 text-[14px] leading-none transition hover:scale-125 ${
                  star <= ratingBar.current ? 'text-amber-400' : 'text-slate-600 hover:text-amber-300'
                }`}
              >
                ★
              </button>
            ))}
          </div>
        </div>
      )}

      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && <div className="my-1 border-t border-white/10" />}
          <div
            className="relative"
            onMouseEnter={() => setOpenSub(item.submenu ? item.id : null)}
          >
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                if (item.submenu) {
                  setOpenSub(openSub === item.id ? null : item.id);
                  return;
                }
                item.onClick?.();
                onClose();
              }}
              className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left transition ${
                item.disabled
                  ? 'opacity-40 cursor-not-allowed'
                  : item.danger
                  ? 'text-rose-400 hover:bg-rose-500/20 hover:text-rose-200'
                  : 'text-slate-200 hover:bg-indigo-500/25 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-4 text-center text-[13px] shrink-0 opacity-85">
                  {item.icon || ''}
                </span>
                <span className="truncate">{item.label}</span>
              </span>
              {item.submenu ? (
                <span className="text-[10px] text-slate-400">▸</span>
              ) : item.shortcut ? (
                <span className="text-[10px] text-slate-500 font-mono shrink-0">
                  {item.shortcut}
                </span>
              ) : null}
            </button>

            {item.submenu && openSub === item.id && (
              <div className="absolute left-full top-0 ml-1 min-w-[180px] max-h-[260px] overflow-y-auto rounded-xl border border-white/15 bg-[#171923]/95 backdrop-blur-xl shadow-2xl shadow-black/70 py-1.5 z-[125]">
                {item.submenu.length === 0 ? (
                  <div className="px-3 py-1.5 text-[11px] text-slate-500">暂无可选项</div>
                ) : (
                  item.submenu.map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => {
                        sub.onClick();
                        onClose();
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-[12px] text-slate-200 hover:bg-indigo-500/25 hover:text-white transition"
                    >
                      {sub.color && (
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: sub.color }}
                        />
                      )}
                      <span className="truncate">{sub.label}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
};

interface RenameModalProps {
  currentName: string;
  isDir?: boolean;
  onConfirm: (newName: string) => Promise<void> | void;
  onClose: () => void;
}

export const RenameModal: React.FC<RenameModalProps> = ({
  currentName,
  isDir,
  onConfirm,
  onClose,
}) => {
  const [name, setName] = useState(currentName);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const dotIdx = !isDir ? currentName.lastIndexOf('.') : -1;
    if (dotIdx > 0) {
      el.setSelectionRange(0, dotIdx);
    } else {
      el.select();
    }
  }, [currentName, isDir]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || trimmed === currentName) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await onConfirm(trimmed);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-white/15 bg-[#181b26] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            重命名{isDir ? '文件夹' : '文件'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white text-sm"
          >
            ✕
          </button>
        </div>
        <div className="space-y-1.5">
          <input
            ref={inputRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-black/40 border border-white/15 text-sm text-white focus:outline-none focus:border-indigo-400"
            placeholder="输入新名称..."
          />
          <p className="text-[11px] text-slate-400">
            会同步更新本地原文件名、数据库索引与 AI 标签关联，不会丢失任何标注。
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-slate-300"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs font-medium text-white"
          >
            {busy ? '处理中…' : '确认重命名'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface FolderTransferModalProps {
  mode: 'move' | 'copy';
  itemCount: number;
  defaultDir?: string;
  quickDirs?: { label: string; path: string }[];
  onConfirm: (destDir: string) => Promise<void> | void;
  onClose: () => void;
}

export const FolderTransferModal: React.FC<FolderTransferModalProps> = ({
  mode,
  itemCount,
  defaultDir = '',
  quickDirs = [],
  onConfirm,
  onClose,
}) => {
  const [destDir, setDestDir] = useState(defaultDir);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destDir.trim()) return;
    setBusy(true);
    try {
      await onConfirm(destDir.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#181b26] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            {mode === 'move' ? '移动到文件夹' : '复制到文件夹'}（共 {itemCount} 项）
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white text-sm"
          >
            ✕
          </button>
        </div>

        <div className="space-y-2">
          <label className="text-xs text-slate-400 block">目标文件夹绝对路径</label>
          <input
            autoFocus
            value={destDir}
            onChange={(e) => setDestDir(e.target.value)}
            placeholder="/Volumes/... 或 D:\..."
            className="w-full px-3 py-2 rounded-lg bg-black/40 border border-white/15 text-sm text-white font-mono focus:outline-none focus:border-indigo-400"
          />
          {quickDirs.length > 0 && (
            <div className="space-y-1 pt-1">
              <div className="text-[11px] text-slate-400">常用目录快捷填入：</div>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                {quickDirs.map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    onClick={() => setDestDir(q.path)}
                    title={q.path}
                    className="px-2 py-1 rounded-md bg-white/5 hover:bg-indigo-500/25 border border-white/10 text-[11px] text-slate-300 truncate max-w-[220px]"
                  >
                    📁 {q.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="text-[11px] text-slate-400">
            {mode === 'move'
              ? '同名文件会自动追加 _copy 防覆盖；移动后自动同步数据库路径，跨卷移动会先复制再安全移入待删区。'
              : '同名文件会自动追加 _copy 防覆盖，绝不覆盖目标目录现有文件。'}
          </p>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-slate-300"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={busy || !destDir.trim()}
            className="px-4 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-xs font-medium text-white"
          >
            {busy ? '执行中…' : mode === 'move' ? '确认移动' : '确认复制'}
          </button>
        </div>
      </form>
    </div>
  );
};
