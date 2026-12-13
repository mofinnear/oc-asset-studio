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

export const BRIDGE_COLOR_LABELS = [
  { key: 'red', name: '红色 · 需修改', hex: '#F43F5E', shortcut: '6' },
  { key: 'yellow', name: '黄色 · 待定', hex: '#FBBF24', shortcut: '7' },
  { key: 'green', name: '绿色 · 已通过', hex: '#34D399', shortcut: '8' },
  { key: 'blue', name: '蓝色 · 复核', hex: '#38BDF8', shortcut: '9' },
  { key: 'purple', name: '紫色 · 精选', hex: '#A78BFA', shortcut: '' },
] as const;

export function colorLabelHex(key?: string): string | null {
  if (!key) return null;
  return BRIDGE_COLOR_LABELS.find((c) => c.key === key)?.hex || null;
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
  colorLabelBar?: {
    current: string;
    onSelect: (label: string) => void;
  };
  onClose: () => void;
}

const MODAL_BACKDROP: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1300,
  background: 'rgba(5, 7, 12, 0.72)',
  backdropFilter: 'blur(6px)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

const MODAL_CARD: React.CSSProperties = {
  width: '100%',
  maxWidth: 460,
  borderRadius: 14,
  border: '1px solid rgba(255,255,255,0.14)',
  background: '#161923',
  color: '#e2e8f0',
  padding: 20,
  boxShadow: '0 24px 64px rgba(0,0,0,0.75)',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
};

export const ContextMenu: React.FC<ContextMenuProps> = ({
  x,
  y,
  header,
  items,
  ratingBar,
  colorLabelBar,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const subMenuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hoverSubId, setHoverSubId] = useState<string | null>(null);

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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node) {
        if (menuRef.current?.contains(e.target)) return;
        if (subMenuRef.current?.contains(e.target)) return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);

  const openSubItem = openSub ? items.find((it) => it.id === openSub && it.submenu) || null : null;

  const computeSubPos = (rowEl: HTMLElement) => {
    const r = rowEl.getBoundingClientRect();
    const subW = 200;
    const subMaxH = 280;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = r.right + 4;
    if (left + subW > vw - 12) {
      left = Math.max(12, r.left - subW - 4);
    }
    let top = r.top - 4;
    if (top + subMaxH > vh - 12) {
      top = Math.max(12, vh - subMaxH - 12);
    }
    setSubPos({ left, top });
  };

  return (
    <>
      <div
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 699,
          background: 'transparent',
        }}
      />
      <div
        ref={menuRef}
        data-testid="bridge-context-menu"
        onContextMenu={(e) => e.preventDefault()}
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          zIndex: 700,
          minWidth: 236,
          maxWidth: 290,
          maxHeight: 'calc(100vh - 24px)',
          overflowY: 'auto',
          borderRadius: 12,
          border: '1px solid rgba(255,255,255,0.14)',
          background: 'rgba(20, 23, 33, 0.96)',
          backdropFilter: 'blur(16px)',
          boxShadow: '0 18px 48px rgba(0,0,0,0.72)',
          padding: '6px 0',
          fontSize: 12.5,
          color: '#e2e8f0',
          userSelect: 'none',
        }}
      >
      {header && (
        <div
          style={{
            padding: '5px 12px 7px',
            fontSize: 11,
            fontWeight: 600,
            color: '#94a3b8',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            marginBottom: 4,
          }}
        >
          {header}
        </div>
      )}

      {ratingBar && (
        <div
          style={{
            padding: '5px 12px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            marginBottom: 4,
          }}
        >
          <span style={{ fontSize: 11, color: '#94a3b8' }}>评分</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <button
              type="button"
              title="清除评分 (0)"
              onClick={() => {
                ratingBar.onRate(0);
                onClose();
              }}
              style={{
                padding: '1px 6px',
                borderRadius: 4,
                border: 'none',
                fontSize: 10.5,
                cursor: 'pointer',
                background: ratingBar.current === 0 ? 'rgba(255,255,255,0.15)' : 'transparent',
                color: ratingBar.current === 0 ? '#fff' : '#64748b',
              }}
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
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: '0 2px',
                  fontSize: 14,
                  lineHeight: 1,
                  cursor: 'pointer',
                  color: star <= ratingBar.current ? '#fbbf24' : '#475569',
                }}
              >
                ★
              </button>
            ))}
          </div>
        </div>
      )}

      {colorLabelBar && (
        <div
          style={{
            padding: '5px 12px 7px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            marginBottom: 4,
          }}
        >
          <span style={{ fontSize: 11, color: '#94a3b8' }}>颜色标签</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              title="清除颜色标签 (0)"
              onClick={() => {
                colorLabelBar.onSelect('');
                onClose();
              }}
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: !colorLabelBar.current ? '1.5px solid #fff' : '1px solid rgba(255,255,255,0.25)',
                background: 'rgba(255,255,255,0.06)',
                color: '#cbd5e1',
                fontSize: 10,
                lineHeight: 1,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
            {BRIDGE_COLOR_LABELS.map((c) => (
              <button
                key={c.key}
                type="button"
                title={c.shortcut ? `${c.name} (${c.shortcut})` : c.name}
                onClick={() => {
                  colorLabelBar.onSelect(colorLabelBar.current === c.key ? '' : c.key);
                  onClose();
                }}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: '50%',
                  background: c.hex,
                  border: colorLabelBar.current === c.key ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                  boxShadow: colorLabelBar.current === c.key ? `0 0 0 2px ${c.hex}55` : 'none',
                  cursor: 'pointer',
                  padding: 0,
                }}
              />
            ))}
          </div>
        </div>
      )}

      {items.map((item) => {
        const isHovered = hoverId === item.id && !item.disabled;
        return (
          <React.Fragment key={item.id}>
            {item.dividerBefore && (
              <div style={{ margin: '4px 0', borderTop: '1px solid rgba(255,255,255,0.08)' }} />
            )}
            <div
              style={{ position: 'relative' }}
              onMouseEnter={(e) => {
                setHoverId(item.id);
                if (item.submenu) {
                  setOpenSub(item.id);
                  computeSubPos(e.currentTarget);
                } else {
                  setOpenSub(null);
                }
              }}
              onMouseLeave={() => setHoverId(null)}
            >
              <button
                type="button"
                disabled={item.disabled}
                onClick={(e) => {
                  if (item.disabled) return;
                  if (item.submenu) {
                    if (openSub === item.id) {
                      setOpenSub(null);
                    } else {
                      setOpenSub(item.id);
                      computeSubPos(e.currentTarget.parentElement || e.currentTarget);
                    }
                    return;
                  }
                  item.onClick?.();
                  onClose();
                }}
                style={{
                  width: '100%',
                  padding: '6px 12px',
                  border: 'none',
                  background: isHovered
                    ? item.danger
                      ? 'rgba(244, 63, 94, 0.22)'
                      : 'rgba(103, 232, 249, 0.16)'
                    : 'transparent',
                  color: item.disabled
                    ? '#475569'
                    : item.danger
                    ? '#fb7185'
                    : isHovered
                    ? '#ffffff'
                    : '#e2e8f0',
                  cursor: item.disabled ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  textAlign: 'left',
                  fontSize: 12.5,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ width: 16, textAlign: 'center', fontSize: 13, flexShrink: 0 }}>
                    {item.icon || ''}
                  </span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label}
                  </span>
                </span>
                {item.submenu ? (
                  <span style={{ fontSize: 10, color: '#94a3b8' }}>▸</span>
                ) : item.shortcut ? (
                  <span style={{ fontSize: 10.5, color: '#64748b', fontFamily: 'monospace', flexShrink: 0 }}>
                    {item.shortcut}
                  </span>
                ) : null}
              </button>
            </div>
          </React.Fragment>
        );
      })}
      </div>

      {openSubItem && openSubItem.submenu && subPos && (
        <div
          ref={subMenuRef}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            position: 'fixed',
            left: subPos.left,
            top: subPos.top,
            minWidth: 192,
            maxWidth: 260,
            maxHeight: 280,
            overflowY: 'auto',
            borderRadius: 10,
            border: '1px solid rgba(255,255,255,0.14)',
            background: 'rgba(20, 23, 33, 0.98)',
            backdropFilter: 'blur(16px)',
            boxShadow: '0 16px 40px rgba(0,0,0,0.72)',
            padding: '5px 0',
            zIndex: 720,
            userSelect: 'none',
          }}
        >
          {openSubItem.submenu.length === 0 ? (
            <div style={{ padding: '6px 12px', fontSize: 11.5, color: '#64748b' }}>暂无可选项</div>
          ) : (
            openSubItem.submenu.map((sub) => {
              const isSubHover = hoverSubId === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  onMouseEnter={() => setHoverSubId(sub.id)}
                  onMouseLeave={() => setHoverSubId(null)}
                  onClick={() => {
                    sub.onClick();
                    onClose();
                  }}
                  style={{
                    width: '100%',
                    padding: '6px 12px',
                    border: 'none',
                    background: isSubHover ? 'rgba(103, 232, 249, 0.16)' : 'transparent',
                    color: isSubHover ? '#ffffff' : '#e2e8f0',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    textAlign: 'left',
                    fontSize: 12,
                  }}
                >
                  {sub.color && (
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: sub.color,
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sub.label}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </>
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
    <div style={MODAL_BACKDROP} onClick={onClose}>
      <form onSubmit={submit} onClick={(e) => e.stopPropagation()} style={MODAL_CARD}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: '#fff' }}>
            重命名{isDir ? '文件夹' : '文件'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 15 }}
          >
            ✕
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            ref={inputRef}
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: '100%', padding: '8px 10px', fontSize: 13 }}
            placeholder="输入新名称..."
          />
          <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
            会同步更新本地原文件名、数据库索引与 AI 标签关联，不会丢失任何标注。
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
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
    <div style={MODAL_BACKDROP} onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        style={{ ...MODAL_CARD, maxWidth: 540 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: '#fff' }}>
            {mode === 'move' ? '移动到文件夹' : '复制到文件夹'}（共 {itemCount} 项）
          </h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 15 }}
          >
            ✕
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label style={{ fontSize: 12, color: '#94a3b8' }}>目标文件夹绝对路径</label>
          <input
            autoFocus
            className="input mono"
            value={destDir}
            onChange={(e) => setDestDir(e.target.value)}
            placeholder="/Volumes/... 或 D:\..."
            style={{ width: '100%', padding: '8px 10px', fontSize: 12.5 }}
          />
          {quickDirs.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>常用目录快捷填入：</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 110, overflowY: 'auto' }}>
                {quickDirs.map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDestDir(q.path)}
                    title={q.path}
                    style={{ maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    📁 {q.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div style={{ fontSize: 11, color: '#94a3b8' }}>
            {mode === 'move'
              ? '同名文件会自动追加 _copy 防覆盖；移动后自动同步数据库路径，跨卷移动会先复制再安全移入待删区。'
              : '同名文件会自动追加 _copy 防覆盖，绝不覆盖目标目录现有文件。'}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !destDir.trim()}>
            {busy ? '执行中…' : mode === 'move' ? '确认移动' : '确认复制'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface BatchRenameModalProps {
  items: { path: string; filename: string }[];
  onConfirm: (renames: { path: string; new_name: string }[]) => Promise<void> | void;
  onClose: () => void;
}

export const BatchRenameModal: React.FC<BatchRenameModalProps> = ({
  items,
  onConfirm,
  onClose,
}) => {
  const [mode, setMode] = useState<'template' | 'replace'>('template');
  const [prefix, setPrefix] = useState('');
  const [baseName, setBaseName] = useState('');
  const [keepOriginal, setKeepOriginal] = useState(true);
  const [useSeq, setUseSeq] = useState(true);
  const [startNum, setStartNum] = useState(1);
  const [padDigits, setPadDigits] = useState(3);
  const [suffix, setSuffix] = useState('');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [busy, setBusy] = useState(false);

  const previews = items.map((item, idx) => {
    const dot = item.filename.lastIndexOf('.');
    const stem = dot > 0 ? item.filename.slice(0, dot) : item.filename;
    const ext = dot > 0 ? item.filename.slice(dot) : '';
    let nextStem = stem;
    if (mode === 'template') {
      const core = keepOriginal ? stem : baseName.trim() || 'asset';
      const seq = useSeq ? `_${String(startNum + idx).padStart(padDigits, '0')}` : '';
      nextStem = `${prefix}${core}${seq}${suffix}`;
    } else {
      nextStem = findText ? stem.split(findText).join(replaceText) : stem;
    }
    const new_name = `${nextStem}${ext}`;
    return { path: item.path, old_name: item.filename, new_name };
  });

  const nameCounts = new Map<string, number>();
  for (const p of previews) {
    nameCounts.set(p.new_name.toLowerCase(), (nameCounts.get(p.new_name.toLowerCase()) || 0) + 1);
  }
  const hasConflict = previews.some((p) => (nameCounts.get(p.new_name.toLowerCase()) || 0) > 1);
  const changedCount = previews.filter((p) => p.old_name !== p.new_name).length;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (hasConflict || changedCount === 0) return;
    setBusy(true);
    try {
      await onConfirm(
        previews
          .filter((p) => p.old_name !== p.new_name)
          .map((p) => ({ path: p.path, new_name: p.new_name }))
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={MODAL_BACKDROP} onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        style={{ ...MODAL_CARD, maxWidth: 680 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, color: '#fff' }}>
              批量重命名（Adobe Bridge 模式）
            </h3>
            <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 3 }}>
              共 {items.length} 个文件 · 将修改 {changedCount} 项 · 同步更新本地原文件名与数据库索引
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 15 }}
          >
            ✕
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'template' ? 'btn-primary' : ''}`}
            onClick={() => setMode('template')}
          >
            模板 + 序列号
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'replace' ? 'btn-primary' : ''}`}
            onClick={() => setMode('replace')}
          >
            查找并替换
          </button>
        </div>

        {mode === 'template' ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
            <div>
              <label style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>前缀</label>
              <input
                className="input"
                style={{ width: '100%', padding: '6px 8px' }}
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="例如：2026_角色_"
              />
            </div>
            <div>
              <label style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>后缀（扩展名前）</label>
              <input
                className="input"
                style={{ width: '100%', padding: '6px 8px' }}
                value={suffix}
                onChange={(e) => setSuffix(e.target.value)}
                placeholder="例如：_final"
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={keepOriginal}
                  onChange={(e) => setKeepOriginal(e.target.checked)}
                />
                保留原文件名
              </label>
              {!keepOriginal && (
                <input
                  className="input"
                  style={{ flex: 1, padding: '5px 8px' }}
                  value={baseName}
                  onChange={(e) => setBaseName(e.target.value)}
                  placeholder="自定义主名称"
                />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input type="checkbox" checked={useSeq} onChange={(e) => setUseSeq(e.target.checked)} />
                序号
              </label>
              {useSeq && (
                <>
                  <input
                    type="number"
                    min={0}
                    className="input"
                    style={{ width: 64, padding: '5px 6px' }}
                    value={startNum}
                    onChange={(e) => setStartNum(Math.max(0, Number(e.target.value)))}
                    title="起始序号"
                  />
                  <select
                    className="select"
                    style={{ padding: '5px 6px' }}
                    value={padDigits}
                    onChange={(e) => setPadDigits(Number(e.target.value))}
                  >
                    <option value={2}>2位 (01)</option>
                    <option value={3}>3位 (001)</option>
                    <option value={4}>4位 (0001)</option>
                  </select>
                </>
              )}
            </div>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
            <div>
              <label style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>查找文本</label>
              <input
                className="input"
                style={{ width: '100%', padding: '6px 8px' }}
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                placeholder="输入要替换的片段"
              />
            </div>
            <div>
              <label style={{ color: '#94a3b8', display: 'block', marginBottom: 4 }}>替换为</label>
              <input
                className="input"
                style={{ width: '100%', padding: '6px 8px' }}
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder="新文本（留空即删除）"
              />
            </div>
          </div>
        )}

        <div
          style={{
            borderRadius: 10,
            border: '1px solid rgba(255,255,255,0.1)',
            background: 'rgba(0,0,0,0.32)',
            maxHeight: 220,
            overflowY: 'auto',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
            <thead>
              <tr style={{ background: '#1e2230', color: '#94a3b8', textAlign: 'left' }}>
                <th style={{ padding: '7px 10px' }}>原文件名</th>
                <th style={{ padding: '7px 10px' }}>新文件名预览</th>
              </tr>
            </thead>
            <tbody>
              {previews.map((p) => {
                const dup = (nameCounts.get(p.new_name.toLowerCase()) || 0) > 1;
                return (
                  <tr key={p.path} style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                    <td className="mono" style={{ padding: '6px 10px', color: '#94a3b8' }}>
                      {p.old_name}
                    </td>
                    <td
                      className="mono"
                      style={{
                        padding: '6px 10px',
                        color: dup ? '#fb7185' : p.old_name !== p.new_name ? '#67e8f9' : '#64748b',
                      }}
                    >
                      {p.new_name} {dup && '（重名冲突）'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 11.5, color: '#fb7185' }}>
            {hasConflict ? '存在重名冲突，请开启序号或修改规则' : ''}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={busy || hasConflict || changedCount === 0}
            >
              {busy ? '正在批量重命名…' : `执行重命名 (${changedCount})`}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

interface CompareReviewItem {
  id: number;
  filename: string;
  raw_url: string;
  width: number;
  height: number;
  rating: number;
  status: string;
  color_label?: string;
}

interface CompareReviewModalProps {
  items: CompareReviewItem[];
  onRate: (id: number, rating: number) => void;
  onColorLabel: (id: number, label: string) => void;
  onToggleFinal: (id: number, currentStatus: string) => void;
  onClose: () => void;
}

export const CompareReviewModal: React.FC<CompareReviewModalProps> = ({
  items,
  onRate,
  onColorLabel,
  onToggleFinal,
  onClose,
}) => {
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cols = items.length <= 2 ? 2 : items.length === 3 ? 3 : 2;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1350,
        background: 'rgba(8, 10, 15, 0.96)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          height: 50,
          padding: '0 20px',
          borderBottom: '1px solid rgba(255,255,255,0.1)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: '#fff' }}>
            审片并排对比（{items.length} 张）
          </span>
          <span style={{ fontSize: 12, color: '#94a3b8' }}>
            同步缩放对比细节，直接打星 / 标色 / 定稿
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            >
              −
            </button>
            <span className="mono" style={{ width: 46, textAlign: 'center', fontSize: 12 }}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
            >
              +
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setZoom(1)}>
              适配
            </button>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            退出对比 (Esc)
          </button>
        </div>
      </div>

      <div
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gap: 12,
          padding: 16,
          overflow: 'hidden',
        }}
      >
        {items.slice(0, 4).map((it) => {
          const hex = colorLabelHex(it.color_label);
          return (
            <div
              key={it.id}
              style={{
                borderRadius: 12,
                border: `1.5px solid ${hex || 'rgba(255,255,255,0.12)'}`,
                background: '#08090d',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  flex: 1,
                  overflow: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 10,
                }}
              >
                <img
                  src={it.raw_url}
                  alt={it.filename}
                  style={{
                    maxWidth: '100%',
                    maxHeight: '100%',
                    objectFit: 'contain',
                    transform: `scale(${zoom})`,
                    transformOrigin: 'center center',
                    transition: 'transform 120ms ease',
                    userSelect: 'none',
                  }}
                />
              </div>
              <div
                style={{
                  padding: '8px 12px',
                  borderTop: '1px solid rgba(255,255,255,0.08)',
                  background: '#12151f',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: '#e2e8f0', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {it.filename}
                  </div>
                  <div className="mono" style={{ fontSize: 10.5, color: '#94a3b8' }}>
                    {it.width}×{it.height}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <div style={{ display: 'flex', gap: 2 }}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => onRate(it.id, s === it.rating ? 0 : s)}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          padding: 0,
                          fontSize: 14,
                          color: s <= it.rating ? '#fbbf24' : '#475569',
                        }}
                      >
                        ★
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {BRIDGE_COLOR_LABELS.map((c) => (
                      <button
                        key={c.key}
                        type="button"
                        title={c.name}
                        onClick={() => onColorLabel(it.id, it.color_label === c.key ? '' : c.key)}
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: '50%',
                          background: c.hex,
                          border: it.color_label === c.key ? '2px solid #fff' : 'none',
                          opacity: it.color_label === c.key ? 1 : 0.45,
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm ${it.status === 'final' ? 'btn-primary' : ''}`}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                    onClick={() => onToggleFinal(it.id, it.status)}
                  >
                    {it.status === 'final' ? '★ 定稿' : '定稿'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
