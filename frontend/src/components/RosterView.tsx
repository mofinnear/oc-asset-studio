import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns,
  Copy,
  Download,
  FileText,
  FolderInput,
  FolderPlus,
  GitBranch,
  Globe,
  Grid,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import { notifyAssetsChanged } from '../dragdrop';
import type {
  AssetItem,
  CharacterItem,
  CharacterWorldContext,
  TagItem,
  TopicAssetEntry,
  TopicItem,
  WorldSummary,
} from '../types';
import {
  BatchRenameModal,
  ContextMenu,
  FolderTransferModal,
  RenameModal,
  type ContextMenuItem,
} from './ContextMenu';
import { ProcessAttachModal } from './ProcessAttachModal';
import { WorldDetailView } from './WorldDetailView';

const ROSTER_SIDEBAR_KEY = 'studio.roster.sidebarOpen';
const ROSTER_LAYOUT_KEY = 'studio.roster.layoutMode';
const ROSTER_TILE_SIZE_KEY = 'studio.roster.tileSize';
const ROSTER_GROUP_BY_KEY = 'studio.roster.groupBy';
const ROSTER_TAG_PANEL_KEY = 'studio.roster.tagPanelOpen';
const ROSTER_TAG_ORDER_KEY = 'studio.roster.tagOrder';

function readTagOrder(): Record<string, number[]> {
  try {
    const raw = localStorage.getItem(ROSTER_TAG_ORDER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

const PREFERRED_GROUP_ORDER = ['角色设定', '画面类型', '角度', '版本', '画风', '场景', '构图', '工作流'];
const TAG_COLOR_SWATCHES = ['#67E8F9', '#FBBF24', '#F472B6', '#34D399', '#A78BFA', '#60A5FA', '#FB923C', '#F87171', '#94A3B8'];
const EXCLUSIVE_TAG_GROUPS = new Set(['角色设定', '画面类型', '版本']);

function readGroupBy(): string {
  try {
    return localStorage.getItem(ROSTER_GROUP_BY_KEY) || '角色设定';
  } catch {
    return '角色设定';
  }
}

function readTagPanelOpen(): boolean {
  try {
    const v = localStorage.getItem(ROSTER_TAG_PANEL_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

function readSidebarOpen(): boolean {
  try {
    const v = localStorage.getItem(ROSTER_SIDEBAR_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

function readLayoutMode(): 'masonry' | 'grid' {
  try {
    const v = localStorage.getItem(ROSTER_LAYOUT_KEY);
    return v === 'grid' ? 'grid' : 'masonry';
  } catch {
    return 'masonry';
  }
}

function readTileSize(): number {
  try {
    const n = Number(localStorage.getItem(ROSTER_TILE_SIZE_KEY));
    if (Number.isFinite(n) && n >= 150 && n <= 900) return n;
  } catch {
    // ignore
  }
  return 240;
}

interface Props {
  characters: CharacterItem[];
  tags?: TagItem[];
  selectedCharId?: number | null;
  onSelectCharId?: (id: number | null) => void;
  isActive?: boolean;
  lastFocusAssetId?: number | null;
  onOpenLineage: (assetId: number, compareId?: number, navIds?: number[]) => void;
  onRefresh?: () => Promise<void> | void;
  onRefreshTags?: () => void;
  refreshing?: boolean;
  onNotify: (msg: string) => void;
  onGoLibrary?: () => void;
  onGoIngest?: () => void;
}

export const RosterView: React.FC<Props> = ({
  characters,
  tags = [],
  selectedCharId,
  onSelectCharId,
  isActive = true,
  lastFocusAssetId = null,
  onOpenLineage,
  onGoLibrary,
  onGoIngest,
  onRefresh,
  onRefreshTags,
  refreshing = false,
  onNotify,
}) => {
  const [internalSelected, setInternalSelected] = useState<CharacterItem | null>(null);
  const selected =
    selectedCharId !== undefined
      ? characters.find((c) => c.id === selectedCharId) || null
      : internalSelected;
  const setSelected = (c: CharacterItem | null) => {
    if (onSelectCharId) {
      onSelectCharId(c ? c.id : null);
    } else {
      setInternalSelected(c);
    }
  };
  const [charAssets, setCharAssets] = useState<AssetItem[]>([]);
  const [charWorldCtx, setCharWorldCtx] = useState<CharacterWorldContext | null>(null);
  const [loadingAssets, setLoadingAssets] = useState(false);

  // Collapsible detail panels & action menu (default collapsed for clean gallery-first UI)
  const [showProfilePanel, setShowProfilePanel] = useState(false);
  const [showPalettePanel, setShowPalettePanel] = useState(false);
  const [showPromptPanel, setShowPromptPanel] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  useEffect(() => {
    setShowMoreMenu(false);
  }, [selected?.id]);

  // Collapsible left sidebar state (persisted)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(readSidebarOpen);
  const [sidebarQuery, setSidebarQuery] = useState<string>('');
  const [layoutMode, setLayoutModeState] = useState<'masonry' | 'grid'>(readLayoutMode);
  const [tileSize, setTileSizeState] = useState<number>(readTileSize);
  const [canvasWidth, setCanvasWidth] = useState<number>(1000);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const scrollMapRef = useRef<Record<string, number>>({});
  const prevActiveRef = useRef<boolean>(isActive);

  const setLayoutMode = (next: 'masonry' | 'grid') => {
    setLayoutModeState(next);
    try {
      localStorage.setItem(ROSTER_LAYOUT_KEY, next);
    } catch {
      // ignore
    }
  };

  const setTileSize = (next: number) => {
    setTileSizeState(next);
    try {
      localStorage.setItem(ROSTER_TILE_SIZE_KEY, String(next));
    } catch {
      // ignore
    }
  };

  const colCount = Math.max(1, Math.floor((canvasWidth + 12) / (tileSize + 12)));

  const renderLayoutControls = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
      {onRefresh && (
        <button
          className="icon-btn"
          onClick={() => void onRefresh()}
          disabled={refreshing}
          title="刷新并扫描新放入的图片"
          aria-label="刷新并扫描新放入的图片"
        >
          <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
        </button>
      )}
      <div className="segmented">
        <button
          className={layoutMode === 'masonry' ? 'active' : ''}
          onClick={() => setLayoutMode('masonry')}
          title="瀑布流（保持原图比例）"
        >
          <LayoutGrid size={13} />
        </button>
        <button
          className={layoutMode === 'grid' ? 'active' : ''}
          onClick={() => setLayoutMode('grid')}
          title="规整网格"
        >
          <Grid size={13} />
        </button>
      </div>
      <input
        type="range"
        min={150}
        max={900}
        value={tileSize}
        onChange={(e) => setTileSize(Number(e.target.value))}
        style={{ width: 76, accentColor: 'var(--accent)' }}
        title={`调整图片大小（当前 ${colCount === 1 ? '一行 1 张大图' : `每行约 ${colCount} 张`}）`}
        aria-label="调整图片大小"
      />
    </div>
  );
  const toggleSidebar = (next: boolean) => {
    setSidebarOpen(next);
    try {
      localStorage.setItem(ROSTER_SIDEBAR_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };
  const filteredSidebarChars = useMemo(() => {
    const kw = sidebarQuery.trim().toLowerCase();
    if (!kw) return characters;
    return characters.filter(
      (c) =>
        c.code.toLowerCase().includes(kw) ||
        c.name_zh.toLowerCase().includes(kw) ||
        c.name_en.toLowerCase().includes(kw) ||
        c.archetype.toLowerCase().includes(kw)
    );
  }, [characters, sidebarQuery]);

  // World / Series view state
  const [viewMode, setViewMode] = useState<'characters' | 'worlds'>('characters');
  const scrollKey = selected ? `char:${selected.id}` : `list:${viewMode}`;

  const handleCanvasScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!isActive) return;
    scrollMapRef.current[scrollKey] = e.currentTarget.scrollTop;
  };

  useEffect(() => {
    const justReturned = !prevActiveRef.current && isActive;
    prevActiveRef.current = isActive;
    if (!isActive) return;
    const saved = scrollMapRef.current[scrollKey];
    const raf = requestAnimationFrame(() => {
      const el = canvasRef.current;
      if (!el) return;
      if (typeof saved === 'number' && saved > 0) {
        el.scrollTop = saved;
      }
      if (justReturned && selected && lastFocusAssetId) {
        const card = el.querySelector(`[data-asset-id="${lastFocusAssetId}"]`) as HTMLElement | null;
        if (card) {
          card.scrollIntoView({ block: 'nearest' });
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive, scrollKey, lastFocusAssetId]);
  const [worlds, setWorlds] = useState<WorldSummary[]>([]);
  const [activeWorldId, setActiveWorldId] = useState<number | null>(null);
  const [showNewWorld, setShowNewWorld] = useState(false);
  const [wName, setWName] = useState('');
  const [wEra, setWEra] = useState('');
  const [wEnv, setWEnv] = useState('');
  const [wArt, setWArt] = useState('');
  const [showAttachModal, setShowAttachModal] = useState(false);
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const shiftAnchorIdRef = useRef<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; asset: AssetItem } | null>(null);
  const [renameTarget, setRenameTarget] = useState<AssetItem | null>(null);
  const [batchRenameAssets, setBatchRenameAssets] = useState<AssetItem[] | null>(null);
  const [transferModal, setTransferModal] = useState<{ mode: 'move' | 'copy'; assets: AssetItem[] } | null>(null);
  const [quickDirs, setQuickDirs] = useState<{ label: string; path: string }[]>([]);
  const [groupBy, setGroupByState] = useState<string>(readGroupBy);
  const [selectedFilterKeys, setSelectedFilterKeys] = useState<string[]>([]);
  const [showGroupMenu, setShowGroupMenu] = useState(false);
  const [showTagFilterMenu, setShowTagFilterMenu] = useState(false);
  const [tagPanelOpen, setTagPanelOpenState] = useState<boolean>(readTagPanelOpen);
  const [tagOrder, setTagOrderState] = useState<Record<string, number[]>>(readTagOrder);
  const [classifying, setClassifying] = useState(false);

  const saveTagOrder = (next: Record<string, number[]>) => {
    setTagOrderState(next);
    try {
      localStorage.setItem(ROSTER_TAG_ORDER_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const reorderTagInGroup = (groupName: string, dragTagId: number, targetTagId: number) => {
    if (dragTagId === targetTagId) return;
    const list = (tagGroups.map.get(groupName) || []).map((t) => t.id);
    const from = list.indexOf(dragTagId);
    const to = list.indexOf(targetTagId);
    if (from < 0 || to < 0) return;
    list.splice(from, 1);
    list.splice(to, 0, dragTagId);
    saveTagOrder({ ...tagOrder, [groupName]: list });
  };

  const moveTagOrderStep = (groupName: string, tagId: number, delta: number | 'top') => {
    const list = (tagGroups.map.get(groupName) || []).map((t) => t.id);
    const idx = list.indexOf(tagId);
    if (idx < 0) return;
    const targetIdx =
      delta === 'top' ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (targetIdx === idx) return;
    list.splice(idx, 1);
    list.splice(targetIdx, 0, tagId);
    saveTagOrder({ ...tagOrder, [groupName]: list });
  };

  // Tag & Tag-Group inline creator state (opened via right-click in tag panel)
  const [rightPanelTab, setRightPanelTab] = useState<'tags' | 'topics'>('tags');
  const [creatingTag, setCreatingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagGroup, setNewTagGroup] = useState('角色设定');
  const [newTagColor, setNewTagColor] = useState(TAG_COLOR_SWATCHES[0]);
  const [panelCtxMenu, setPanelCtxMenu] = useState<
    | { kind: 'tag'; x: number; y: number; tag: TagItem }
    | { kind: 'group'; x: number; y: number; groupName: string }
    | { kind: 'bg'; x: number; y: number }
    | { kind: 'topic'; x: number; y: number; topic: TopicItem }
    | { kind: 'topic-bg'; x: number; y: number }
    | null
  >(null);

  // Topics (题材与 V1->Vn 创作演进手账)
  const [topics, setTopics] = useState<TopicItem[]>([]);
  const [activeTopicId, setActiveTopicId] = useState<number | null>(null);
  const [topicEntries, setTopicEntries] = useState<TopicAssetEntry[]>([]);
  const [loadingTopicEntries, setLoadingTopicEntries] = useState(false);
  const [dragOverTopicId, setDragOverTopicId] = useState<number | null>(null);
  const [topicNoteDrafts, setTopicNoteDrafts] = useState<Record<number, string>>({});
  const [topicDescDraft, setTopicDescDraft] = useState('');
  const [exportingPng, setExportingPng] = useState(false);

  /** 将当前题材的 V1→Vn 演进过程、图片、修改思路与 SHA-256 指纹合成为高清 PNG 长图并下载 */
  const handleExportTopicPng = async (topic: TopicItem, entries: TopicAssetEntry[]) => {
    if (!selected || entries.length === 0 || exportingPng) return;
    setExportingPng(true);
    try {
      const loadImg = (url: string) =>
        new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = url;
        });

      const loadedImgs = await Promise.all(entries.map((e) => loadImg(e.thumb_url || e.raw_url)));

      const W = 1240;
      const pad = 44;
      const imgColW = 420;
      const textColX = pad + imgColW + 28;
      const textColW = W - textColX - pad;

      const wrapText = (ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] => {
        const lines: string[] = [];
        const rawLines = (text || '').split('\n');
        for (const raw of rawLines) {
          if (!raw) {
            lines.push('');
            continue;
          }
          let cur = '';
          for (const ch of raw) {
            if (ctx.measureText(cur + ch).width > maxW && cur.length > 0) {
              lines.push(cur);
              cur = ch;
            } else {
              cur += ch;
            }
          }
          if (cur) lines.push(cur);
        }
        return lines;
      };

      // 预计算总高度
      const measureCanvas = document.createElement('canvas');
      const mctx = measureCanvas.getContext('2d')!;
      mctx.font = '18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';

      const descLines = topicDescDraft.trim()
        ? wrapText(mctx, `总体创作思路：${topicDescDraft.trim()}`, W - pad * 2 - 28)
        : [];
      const headerH = 128 + (descLines.length > 0 ? descLines.length * 26 + 34 : 0);

      const cardHeights: number[] = [];
      const cardLayouts: { imgH: number; noteLines: string[] }[] = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const img = loadedImgs[i];
        const imgH = img && img.naturalWidth > 0
          ? Math.min(460, Math.max(180, Math.round((imgColW * img.naturalHeight) / img.naturalWidth)))
          : 220;
        const noteText = (topicNoteDrafts[entry.asset_id] ?? entry.note ?? '').trim() || '（本版未填写修改说明）';
        mctx.font = '18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const noteLines = wrapText(mctx, noteText, textColW);
        const textH = 44 + 26 + noteLines.length * 26 + 48;
        const cardH = Math.max(imgH, textH) + 36;
        cardHeights.push(cardH);
        cardLayouts.push({ imgH, noteLines });
      }

      const footerH = 68;
      const totalH = headerH + cardHeights.reduce((a, b) => a + b + 20, 0) + footerH + pad;

      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = totalH;
      const ctx = canvas.getContext('2d')!;

      // 背景（印刷级浅色白纸风，方便打印、分享和作为举证材料）
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, W, totalH);

      // 顶部标题区
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText(`创作过程记录 · ${topic.name}`, pad, pad + 32);

      ctx.fillStyle = '#475569';
      ctx.font = '16px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText(
        `所属角色：#${selected.code} ${selected.name_zh}   ·   共 ${entries.length} 个演进版本   ·   导出时间：${new Date().toLocaleString()}`,
        pad,
        pad + 64
      );

      let y = pad + 88;
      if (descLines.length > 0) {
        const boxH = descLines.length * 26 + 24;
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(pad, y, W - pad * 2, boxH);
        ctx.fillStyle = '#0284c7';
        ctx.fillRect(pad, y, 5, boxH);
        ctx.fillStyle = '#0f172a';
        ctx.font = '18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        descLines.forEach((line, li) => {
          ctx.fillText(line, pad + 18, y + 26 + li * 26);
        });
        y += boxH + 22;
      }

      // 逐版绘制卡片
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const img = loadedImgs[i];
        const { imgH, noteLines } = cardLayouts[i];
        const cardH = cardHeights[i];

        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(pad, y, W - pad * 2, cardH, 12);
        ctx.fill();
        ctx.stroke();

        // 图片区
        const imgX = pad + 18;
        const imgY = y + 18;
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(imgX, imgY, imgColW, imgH);
        if (img && img.naturalWidth > 0) {
          const scale = Math.min(imgColW / img.naturalWidth, imgH / img.naturalHeight);
          const dw = img.naturalWidth * scale;
          const dh = img.naturalHeight * scale;
          ctx.drawImage(img, imgX + (imgColW - dw) / 2, imgY + (imgH - dh) / 2, dw, dh);
        }

        // 版本徽章
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.roundRect(imgX + 10, imgY + 10, 62, 28, 999);
        ctx.fill();
        ctx.fillStyle = '#38bdf8';
        ctx.font = '700 15px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(`V${entry.version_num}`, imgX + 24, imgY + 29);

        // 右侧文字区
        let ty = y + 38;
        ctx.fillStyle = '#0f172a';
        ctx.font = '700 19px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.fillText(`第 ${entry.version_num} 版 · ${entry.filename}`, textColX, ty);

        ty += 26;
        ctx.fillStyle = '#64748b';
        ctx.font = '14px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.fillText(
          `${entry.width}×${entry.height}   ·   创建时间：${entry.created_at || entry.added_at}`,
          textColX,
          ty
        );

        ty += 30;
        ctx.fillStyle = '#1e293b';
        ctx.font = '18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        noteLines.forEach((line) => {
          ctx.fillText(line, textColX, ty);
          ty += 26;
        });

        if (entry.sha256) {
          ctx.fillStyle = '#64748b';
          ctx.font = '12.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillText(`SHA-256: ${entry.sha256}`, textColX, y + cardH - 18);
        }

        y += cardH + 20;
      }

      // 页脚
      ctx.fillStyle = '#64748b';
      ctx.font = '14px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillText('由 OC Asset Studio 本地资产库生成 · 含完整版本演进记录与原图 SHA-256 指纹', pad, totalH - 28);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('生成 PNG 失败');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `创作过程-${selected.name_zh}-${topic.name}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      onNotify(`已导出高清创作过程长图：创作过程-${selected.name_zh}-${topic.name}.png`);
    } catch (err: any) {
      onNotify(`导出长图失败: ${err?.message || err}`);
    } finally {
      setExportingPng(false);
    }
  };

  // 3-way Drag & Drop highlight states
  const [dragOverSection, setDragOverSection] = useState<string | null>(null);
  const [dragOverAssetId, setDragOverAssetId] = useState<number | null>(null);
  const [dragOverTagId, setDragOverTagId] = useState<number | null>(null);
  const [dragOverGroup, setDragOverGroup] = useState<string | null>(null);

  const setGroupBy = (next: string) => {
    setGroupByState(next);
    setSelectedFilterKeys([]);
    setShowGroupMenu(false);
    try {
      localStorage.setItem(ROSTER_GROUP_BY_KEY, next);
    } catch {
      // ignore
    }
  };

  const setTagPanelOpen = (next: boolean) => {
    setTagPanelOpenState(next);
    try {
      localStorage.setItem(ROSTER_TAG_PANEL_KEY, next ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const tagGroups = useMemo(() => {
    const map = new Map<string, TagItem[]>();
    for (const t of tags) {
      const g = t.group_name || '通用';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(t);
    }
    for (const [g, list] of map.entries()) {
      const order = tagOrder[g];
      if (order && order.length > 0) {
        const rank = new Map<number, number>();
        order.forEach((id, i) => rank.set(id, i));
        list.sort((a, b) => {
          const ra = rank.has(a.id) ? rank.get(a.id)! : 99999 + a.id;
          const rb = rank.has(b.id) ? rank.get(b.id)! : 99999 + b.id;
          return ra - rb;
        });
      }
    }
    const names = Array.from(map.keys()).sort((a, b) => {
      const ia = PREFERRED_GROUP_ORDER.indexOf(a);
      const ib = PREFERRED_GROUP_ORDER.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b, 'zh-CN');
    });
    return { map, names };
  }, [tags, tagOrder]);

  useEffect(() => {
    api
      .getFsRoots()
      .then((roots) => {
        setQuickDirs(roots.map((r) => ({ label: r.name, path: r.path })));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setCheckedIds([]);
    shiftAnchorIdRef.current = null;
    setCtxMenu(null);
    setPanelCtxMenu(null);
    setSelectedFilterKeys([]);
    setShowGroupMenu(false);
    setShowTagFilterMenu(false);
    setActiveTopicId(null);
    setTopicEntries([]);
  }, [selected?.id]);

  const topicsSeqRef = useRef(0);
  const topicEntriesSeqRef = useRef(0);

  const reloadTopics = (charId?: number) => {
    const cid = charId ?? selected?.id;
    const seq = ++topicsSeqRef.current;
    if (!cid) {
      setTopics([]);
      return;
    }
    api
      .getCharacterTopics(cid)
      .then((list) => {
        if (seq !== topicsSeqRef.current) return;
        setTopics(list);
      })
      .catch(() => {});
  };

  const reloadTopicEntries = (tid?: number) => {
    const id = tid ?? activeTopicId;
    const seq = ++topicEntriesSeqRef.current;
    if (!id) {
      setTopicEntries([]);
      setLoadingTopicEntries(false);
      return;
    }
    setLoadingTopicEntries(true);
    api
      .getTopicAssets(id)
      .then((list) => {
        if (seq !== topicEntriesSeqRef.current) return;
        setTopicEntries(list);
        const drafts: Record<number, string> = {};
        list.forEach((it) => {
          drafts[it.asset_id] = it.note || '';
        });
        setTopicNoteDrafts(drafts);
      })
      .catch(() => {})
      .finally(() => {
        if (seq === topicEntriesSeqRef.current) setLoadingTopicEntries(false);
      });
  };

  useEffect(() => {
    reloadTopics(selected?.id);
  }, [selected?.id]);

  useEffect(() => {
    if (!activeTopicId) {
      setTopicEntries([]);
      setTopicDescDraft('');
      return;
    }
    const found = topics.find((t) => t.id === activeTopicId);
    setTopicDescDraft(found?.description || '');
    reloadTopicEntries(activeTopicId);
  }, [activeTopicId]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 120) setCanvasWidth(w - 32);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [selected?.id, sidebarOpen, viewMode, activeWorldId]);

  const loadWorlds = () => {
    api.getWorlds().then(setWorlds).catch(() => {});
  };

  useEffect(() => {
    loadWorlds();
  }, []);

  useEffect(() => {
    if (!selected) {
      setCharAssets([]);
      setCharWorldCtx(null);
      return;
    }
    let cancelled = false;
    const fetchCharDetail = (silent = false) => {
      if (!silent) setLoadingAssets(true);
      api
        .getAssets({ character_id: selected.id, limit: 200 })
        .then((res) => {
          if (!cancelled) setCharAssets(res.items);
        })
        .catch((e) => {
          if (!cancelled && !silent) onNotify(`加载角色资产失败: ${e.message}`);
        })
        .finally(() => {
          if (!cancelled && !silent) setLoadingAssets(false);
        });
      api
        .getCharacterWorldContext(selected.id)
        .then((ctx) => {
          if (!cancelled) setCharWorldCtx(ctx);
        })
        .catch(() => {});
    };
    setCharAssets([]);
    fetchCharDetail(false);
    const onAssetsChanged = () => {
      if (!cancelled) fetchCharDetail(true);
    };
    window.addEventListener('studio:assets-changed', onAssetsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('studio:assets-changed', onAssetsChanged);
    };
  }, [selected?.id]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    onNotify(`已复制${label}`);
  };

  const cleanMd = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');

  const renderSidebar = () => {
    if (!sidebarOpen) return null;
    return (
      <aside
        style={{
          width: 248,
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          background: 'var(--sidebar-bg, #101218)',
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minHeight: 0,
        }}
      >
        <div
          style={{
            padding: '10px 12px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Users size={13} color="var(--accent)" /> 角色导航（{characters.length}）
          </span>
          <button
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            title="收起左侧栏"
            onClick={() => toggleSidebar(false)}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>

        <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ position: 'relative' }}>
            <Search
              size={12}
              style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }}
            />
            <input
              className="input"
              placeholder="搜编号 / 中文名 / 英文名…"
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              style={{ width: '100%', padding: '4px 8px 4px 26px', fontSize: 11.5 }}
            />
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`btn btn-sm ${!selected && viewMode === 'characters' ? 'btn-primary' : ''}`}
              style={{ flex: 1, fontSize: 11, padding: '3px 6px' }}
              onClick={() => {
                setSelected(null);
                setActiveWorldId(null);
                setViewMode('characters');
              }}
            >
              全部主角
            </button>
            <button
              className={`btn btn-sm ${!selected && viewMode === 'worlds' ? 'btn-primary' : ''}`}
              style={{ flex: 1, fontSize: 11, padding: '3px 6px' }}
              onClick={() => {
                setSelected(null);
                setActiveWorldId(null);
                setViewMode('worlds');
              }}
            >
              世界观 ({worlds.length})
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '6px 6px' }}>
          {filteredSidebarChars.map((c) => {
            const isActive = selected?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveWorldId(null);
                  setSelected(c);
                }}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 8px',
                  marginBottom: 2,
                  borderRadius: 7,
                  border: isActive ? '1px solid rgba(103, 232, 249, 0.5)' : '1px solid transparent',
                  background: isActive ? 'rgba(103, 232, 249, 0.12)' : 'transparent',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                {c.canonical_thumb ? (
                  <img
                    src={c.canonical_thumb}
                    alt=""
                    loading="lazy"
                    style={{ width: 30, height: 22, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }}
                  />
                ) : (
                  <div
                    style={{
                      width: 30,
                      height: 22,
                      borderRadius: 4,
                      background: 'var(--bg)',
                      flexShrink: 0,
                    }}
                  />
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 11.5, fontWeight: isActive ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    <span className="mono" style={{ color: 'var(--accent)', marginRight: 4 }}>#{c.code}</span>
                    {c.name_zh}
                  </div>
                </div>
                <span className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', flexShrink: 0 }}>
                  {c.total_assets}
                </span>
              </button>
            );
          })}
        </div>
      </aside>
    );
  };

  const renderExpandBtn = () =>
    !sidebarOpen ? (
      <button
        className="btn btn-sm"
        title="展开左侧角色栏"
        onClick={() => toggleSidebar(true)}
      >
        <PanelLeftOpen size={14} /> 展开侧栏
      </button>
    ) : null;

  if (activeWorldId !== null && !selected) {
    return (
      <div style={{ display: 'flex', flex: 1, width: '100%', minWidth: 0, height: '100%', minHeight: 0, overflow: 'hidden' }}>
        {renderSidebar()}
        <div style={{ flex: 1, minWidth: 0, height: '100%', overflow: 'hidden' }}>
          <WorldDetailView
            worldId={activeWorldId}
            allCharacters={characters}
            onBack={() => setActiveWorldId(null)}
            onSelectCharacter={(cid) => {
              const found = characters.find((c) => c.id === cid);
              if (found) setSelected(found);
            }}
            onOpenLineage={(aid) => onOpenLineage(aid)}
            onNotify={onNotify}
            onWorldsChanged={loadWorlds}
          />
        </div>
      </div>
    );
  }

  const selectedCharIdx = selected ? characters.findIndex((c) => c.id === selected.id) : -1;
  const prevChar = selectedCharIdx > 0 ? characters[selectedCharIdx - 1] : null;
  const nextChar =
    selectedCharIdx >= 0 && selectedCharIdx < characters.length - 1
      ? characters[selectedCharIdx + 1]
      : null;

  const uniqueAssets = useMemo(
    () => Array.from(new Map(charAssets.map((a) => [a.id, a])).values()),
    [charAssets]
  );
  const sheets = useMemo(
    () => uniqueAssets.filter((a) => a.asset_type === 'sheet').sort((a, b) => a.version_num - b.version_num),
    [uniqueAssets]
  );
  const orderedGalleryAssets = uniqueAssets;
  const checkedIdSet = useMemo(() => new Set(checkedIds), [checkedIds]);

  const reloadSelectedAssets = () => {
    if (!selected) return;
    api
      .getAssets({ character_id: selected.id, limit: 200 })
      .then((res) => setCharAssets(res.items))
      .catch(() => {});
    notifyAssetsChanged();
  };

  /** 给一批图片打上目标标签；若 replaceGroupTags 传入同组标签列表，则自动互斥替换同组旧标签 */
  const handleApplyTag = async (
    targetIds: number[],
    tag: TagItem | null,
    replaceGroupTags?: TagItem[]
  ) => {
    if (targetIds.length === 0) return;
    const removeIds = (replaceGroupTags || [])
      .filter((t) => !tag || t.id !== tag.id)
      .map((t) => t.id);
    const addIds = tag ? [tag.id] : [];
    try {
      await api.batchUpdateAssets({
        asset_ids: targetIds,
        ...(addIds.length ? { add_tag_ids: addIds } : {}),
        ...(removeIds.length ? { remove_tag_ids: removeIds } : {}),
      });
      const idSet = new Set(targetIds);
      const rmSet = new Set(removeIds);
      setCharAssets((prev) =>
        prev.map((a) => {
          if (!idSet.has(a.id)) return a;
          const kept = (a.tags || []).filter((t) => !rmSet.has(t.id) && (!tag || t.id !== tag.id));
          return { ...a, tags: tag ? [...kept, tag] : kept };
        })
      );
      notifyAssetsChanged();
      onNotify(
        tag
          ? `已将 ${targetIds.length} 张图片打上「${tag.name}」`
          : `已移除 ${targetIds.length} 张图片的该组标签`
      );
    } catch (e: any) {
      onNotify(`打标签失败: ${e?.message || e}`);
    }
  };

  const handleMoveTagToGroup = async (tagId: number, targetGroup: string) => {
    const tag = tags.find((t) => t.id === tagId);
    if (!tag || (tag.group_name || '通用') === targetGroup) return;
    try {
      await api.updateTag(tagId, { group_name: targetGroup });
      onRefreshTags?.();
      onNotify(`已将标签「${tag.name}」移入标签组「${targetGroup}」`);
    } catch (e: any) {
      onNotify(`移动标签失败: ${e?.message || e}`);
    }
  };

  const handleCreateTagInline = async () => {
    const name = newTagName.trim();
    const grp = newTagGroup.trim() || '通用';
    if (!name) return;
    try {
      await api.createTag(name, newTagColor, grp);
      setNewTagName('');
      setCreatingTag(false);
      onRefreshTags?.();
      onNotify(`已新建标签「${name}」（分组：${grp}）`);
    } catch (e: any) {
      onNotify(`新建标签失败: ${e?.message || e}`);
    }
  };

  const handleRenameTag = async (tag: TagItem) => {
    const next = window.prompt(`重命名标签「${tag.name}」：`, tag.name);
    if (!next || !next.trim() || next.trim() === tag.name) return;
    try {
      await api.updateTag(tag.id, { name: next.trim() });
      setCharAssets((prev) =>
        prev.map((a) => ({
          ...a,
          tags: (a.tags || []).map((t) => (t.id === tag.id ? { ...t, name: next.trim() } : t)),
        }))
      );
      onRefreshTags?.();
      onNotify(`已将标签重命名为「${next.trim()}」`);
    } catch (err: any) {
      onNotify(`重命名标签失败: ${err?.message || err}`);
    }
  };

  const handleRenameTagGroup = async (groupName: string) => {
    const next = window.prompt(`重命名标签组「${groupName}」：`, groupName);
    if (!next || !next.trim() || next.trim() === groupName) return;
    try {
      await api.renameTagGroup(groupName, next.trim());
      if (groupBy === groupName) setGroupBy(next.trim());
      onRefreshTags?.();
      onNotify(`已将标签组重命名为「${next.trim()}」`);
    } catch (err: any) {
      onNotify(`重命名标签组失败: ${err?.message || err}`);
    }
  };

  const handleDeleteTagGroup = async (groupName: string) => {
    const cnt = (tagGroups.map.get(groupName) || []).length;
    if (!window.confirm(`确认删除标签组「${groupName}」及其下 ${cnt} 个标签？（仅移除标签，绝不删除任何图片）`)) {
      return;
    }
    try {
      await api.deleteTagGroup(groupName);
      if (groupBy === groupName) setGroupBy('none');
      reloadSelectedAssets();
      onRefreshTags?.();
      onNotify(`已删除标签组「${groupName}」`);
    } catch (err: any) {
      onNotify(`删除标签组失败: ${err?.message || err}`);
    }
  };

  const handleCreateTopic = async (initialAssetIds?: number[]) => {
    if (!selected) return;
    const name = window.prompt('请输入新题材名称（如：古廊斜阳剧场版 / 微笑定妆迭代）：');
    if (!name || !name.trim()) return;
    const desc = window.prompt('总体创作思路 / 目标方向（可选，直接回车跳过）：', '') ?? '';
    try {
      const res = await api.createCharacterTopic(selected.id, name.trim(), desc.trim());
      if (initialAssetIds && initialAssetIds.length > 0) {
        await api.addTopicAssets(res.id, initialAssetIds);
      }
      reloadTopics(selected.id);
      setRightPanelTab('topics');
      onNotify(
        initialAssetIds && initialAssetIds.length > 0
          ? `已新建题材「${name.trim()}」并归入 ${initialAssetIds.length} 张图片`
          : `已新建题材「${name.trim()}」`
      );
    } catch (err: any) {
      onNotify(`新建题材失败: ${err?.message || err}`);
    }
  };

  const handleEditTopic = async (topic: TopicItem) => {
    const nextName = window.prompt(`修改题材名称：`, topic.name);
    if (!nextName || !nextName.trim()) return;
    const nextDesc = window.prompt(`修改总体创作思路：`, topic.description || '');
    if (nextDesc === null) return;
    try {
      await api.updateTopic(topic.id, { name: nextName.trim(), description: nextDesc.trim() });
      reloadTopics();
      if (activeTopicId === topic.id) setTopicDescDraft(nextDesc.trim());
      onNotify(`已更新题材「${nextName.trim()}」`);
    } catch (err: any) {
      onNotify(`更新题材失败: ${err?.message || err}`);
    }
  };

  const handleDeleteTopic = async (topic: TopicItem) => {
    if (!window.confirm(`确认删除题材「${topic.name}」？（仅解除关联，绝不删除任何图片）`)) return;
    try {
      await api.deleteTopic(topic.id);
      if (activeTopicId === topic.id) setActiveTopicId(null);
      reloadTopics();
      onNotify(`已删除题材「${topic.name}」`);
    } catch (err: any) {
      onNotify(`删除题材失败: ${err?.message || err}`);
    }
  };

  const handleAddAssetsToTopic = async (topicId: number, ids: number[]) => {
    if (ids.length === 0) return;
    try {
      const res = await api.addTopicAssets(topicId, ids);
      const tName = topics.find((t) => t.id === topicId)?.name || '题材';
      reloadTopics();
      if (activeTopicId === topicId) reloadTopicEntries(topicId);
      onNotify(
        res.added > 0
          ? `已归入题材「${tName}」（新增 ${res.added} 版）`
          : `所选图片已在题材「${tName}」中`
      );
    } catch (err: any) {
      onNotify(`归入题材失败: ${err?.message || err}`);
    }
  };

  const handleDeleteTagInline = async (tag: TagItem) => {
    if (!window.confirm(`确认删除标签「${tag.name}」？（仅移除标签本身，绝不删图）`)) return;
    try {
      await api.deleteTag(tag.id);
      setCharAssets((prev) =>
        prev.map((a) => ({ ...a, tags: (a.tags || []).filter((t) => t.id !== tag.id) }))
      );
      onRefreshTags?.();
      onNotify(`已删除标签「${tag.name}」`);
    } catch (err: any) {
      onNotify(`删除标签失败: ${err?.message || err}`);
    }
  };

  const handleAutoClassify = async () => {
    if (!selected || classifying) return;
    setClassifying(true);
    try {
      const res = await api.autoClassifyCharacter(selected.id);
      reloadSelectedAssets();
      onRefreshTags?.();
      onNotify(
        res.updated > 0
          ? `自动打标完成：检查 ${res.checked} 张，已自动标记 ${res.updated} 张（已有同组标签的图保持不变）`
          : `自动打标完成：检查 ${res.checked} 张，均已有标签`
      );
    } catch (e: any) {
      onNotify(`自动打标失败: ${e?.message || e}`);
    } finally {
      setClassifying(false);
    }
  };

  const handleStageDeleteAssets = async (targetAssets: AssetItem[]) => {
    if (targetAssets.length === 0) return;
    const ids = targetAssets.map((a) => a.id);
    const label = targetAssets.length === 1 ? `「${targetAssets[0].filename}」` : `选中的 ${targetAssets.length} 张图片`;
    if (
      !window.confirm(
        `确认将${label}安全移入回收站（待删除区）？\n（不会直接真删除，可在素材库「待删除审阅」一键还原）`
      )
    ) {
      return;
    }
    try {
      await api.stagePendingDelete(ids, '角色图鉴移入待删除区', 'user');
      const removed = new Set(ids);
      setCharAssets((prev) => prev.filter((a) => !removed.has(a.id)));
      setCheckedIds((prev) => prev.filter((id) => !removed.has(id)));
      notifyAssetsChanged();
      onNotify(`已将 ${ids.length} 张图片安全移入待删除区`);
    } catch (e: any) {
      onNotify(`移入待删除区失败: ${e?.message || e}`);
    }
  };

  useEffect(() => {
    if (!isActive || !selected || showAttachModal || renameTarget || batchRenameAssets || transferModal || ctxMenu) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (orderedGalleryAssets.length > 0) {
          e.preventDefault();
          setCheckedIds(orderedGalleryAssets.map((a) => a.id));
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (panelCtxMenu) {
          setPanelCtxMenu(null);
        } else if (showGroupMenu || showTagFilterMenu) {
          setShowGroupMenu(false);
          setShowTagFilterMenu(false);
        } else if (checkedIds.length > 0) {
          setCheckedIds([]);
        } else {
          setSelected(null);
        }
        return;
      }

      if (
        checkedIds.length > 0 &&
        (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)))
      ) {
        e.preventDefault();
        const targets = orderedGalleryAssets.filter((a) => checkedIdSet.has(a.id));
        void handleStageDeleteAssets(targets);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'F2' && checkedIds.length > 0) {
        e.preventDefault();
        const targets = orderedGalleryAssets.filter((a) => checkedIdSet.has(a.id));
        if (targets.length === 1) setRenameTarget(targets[0]);
        else if (targets.length > 1) setBatchRenameAssets(targets);
        return;
      }

      if (e.key === 'ArrowLeft' && prevChar) {
        e.preventDefault();
        setSelected(prevChar);
      } else if (e.key === 'ArrowRight' && nextChar) {
        e.preventDefault();
        setSelected(nextChar);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    selected?.id,
    prevChar?.id,
    nextChar?.id,
    showAttachModal,
    renameTarget,
    batchRenameAssets,
    transferModal,
    ctxMenu,
    panelCtxMenu,
    showGroupMenu,
    showTagFilterMenu,
    checkedIds,
    orderedGalleryAssets,
    isActive,
  ]);

  if (selected) {
    const orderedAssetIds = Array.from(
      new Set([
        ...(selected.canonical_asset_id ? [selected.canonical_asset_id] : []),
        ...orderedGalleryAssets.map((a) => a.id),
      ])
    );
    const canonicalAsset = selected.canonical_asset_id
      ? uniqueAssets.find((a) => a.id === selected.canonical_asset_id) || null
      : null;

    const handleToggleCheck = (id: number, e: React.MouseEvent) => {
      e.stopPropagation();
      shiftAnchorIdRef.current = id;
      setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const handleGalleryCardClick = (a: AssetItem, e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey) {
        shiftAnchorIdRef.current = a.id;
        setCheckedIds((prev) => (prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id]));
        return;
      }
      if (e.shiftKey && shiftAnchorIdRef.current !== null) {
        const i1 = orderedGalleryAssets.findIndex((x) => x.id === shiftAnchorIdRef.current);
        const i2 = orderedGalleryAssets.findIndex((x) => x.id === a.id);
        if (i1 >= 0 && i2 >= 0) {
          const [s, en] = i1 < i2 ? [i1, i2] : [i2, i1];
          setCheckedIds(orderedGalleryAssets.slice(s, en + 1).map((x) => x.id));
          return;
        }
      }
      if (checkedIds.length > 0) {
        setCheckedIds([]);
      }
      onOpenLineage(a.id, undefined, orderedAssetIds);
    };

    const handleAssetContextMenu = (a: AssetItem, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ x: e.clientX, y: e.clientY, asset: a });
    };

    const buildContextMenu = (asset: AssetItem) => {
      const targetAssets =
        checkedIds.length > 1 && checkedIdSet.has(asset.id)
          ? orderedGalleryAssets.filter((it) => checkedIdSet.has(it.id))
          : [asset];
      const targetIds = targetAssets.map((x) => x.id);
      const isMulti = targetAssets.length > 1;
      const header = isMulti ? `已选中 ${targetAssets.length} 张图片` : asset.filename;

      const items: ContextMenuItem[] = [
        {
          id: 'preview',
          label: '查看大图与演进对比',
          icon: '🔍',
          disabled: isMulti,
          onClick: () => onOpenLineage(asset.id, undefined, orderedAssetIds),
        },
        {
          id: 'open-os',
          label: '用系统默认应用打开',
          icon: '↗',
          disabled: isMulti,
          onClick: async () => {
            try {
              await api.openFsFile(asset.primary_path);
            } catch (err: any) {
              onNotify(`打开失败: ${err?.message || err}`);
            }
          },
        },
        {
          id: 'reveal',
          label: '在访达中显示',
          icon: '📂',
          disabled: isMulti,
          onClick: async () => {
            try {
              await api.revealInFinder(asset.id);
            } catch (err: any) {
              onNotify(`定位失败: ${err?.message || err}`);
            }
          },
        },
        {
          id: 'copy-img',
          label: '复制图片',
          icon: '🖼️',
          disabled: isMulti,
          dividerBefore: true,
          onClick: async () => {
            try {
              await api.copyAssetImage(asset.id);
              onNotify('已复制图片到剪贴板');
            } catch (err: any) {
              onNotify(`复制图片失败: ${err?.message || err}`);
            }
          },
        },
        {
          id: 'copy-path',
          label: isMulti ? `复制 ${targetAssets.length} 个文件地址` : '复制地址',
          icon: '📋',
          onClick: () => {
            navigator.clipboard.writeText(targetAssets.map((x) => x.primary_path).join('\n'));
            onNotify(isMulti ? `已复制 ${targetAssets.length} 个文件地址` : '已复制文件地址');
          },
        },
        {
          id: 'set-cover',
          label: '设为角色首图（封面）',
          icon: '⭐',
          disabled: isMulti,
          dividerBefore: true,
          onClick: async () => {
            try {
              await api.setCharacterCover(selected.id, asset.id);
              onRefreshTags?.();
              onNotify(`已将「${asset.filename}」设为 #${selected.code} ${selected.name_zh} 的角色首图`);
            } catch (err: any) {
              onNotify(`设置首图失败: ${err?.message || err}`);
            }
          },
        },
        {
          id: 'add-topic',
          label: isMulti ? `将 ${targetAssets.length} 张归入题材` : '归入题材',
          icon: '📑',
          submenu: [
            ...topics.map((tp) => ({
              id: `topic-${tp.id}`,
              label: `${tp.name} (${tp.asset_count} 版)`,
              onClick: () => void handleAddAssetsToTopic(tp.id, targetIds),
            })),
            {
              id: 'topic-new',
              label: '➕ 新建题材并归入…',
              onClick: () => void handleCreateTopic(targetIds),
            },
          ],
        },
        {
          id: 'add-tag',
          label: isMulti ? `给 ${targetAssets.length} 张图打标签` : '打标签',
          icon: '🏷️',
          submenu: tags.map((tg) => ({
            id: `tag-${tg.id}`,
            label: `${tg.group_name || '通用'} · ${tg.name}`,
            color: tg.color,
            onClick: () => {
              const gName = tg.group_name || '通用';
              const replace = EXCLUSIVE_TAG_GROUPS.has(gName) ? tagGroups.map.get(gName) : undefined;
              void handleApplyTag(targetIds, tg, replace);
            },
          })),
        },
        {
          id: 'rename',
          label: isMulti ? `批量重命名 (${targetAssets.length} 项)…` : '重命名…',
          icon: '✏️',
          shortcut: isMulti ? '' : 'F2',
          dividerBefore: true,
          onClick: () => {
            if (isMulti) setBatchRenameAssets(targetAssets);
            else setRenameTarget(asset);
          },
        },
        {
          id: 'move-to',
          label: isMulti ? `移动 ${targetAssets.length} 张到文件夹…` : '移动到文件夹…',
          icon: '📦',
          onClick: () => setTransferModal({ mode: 'move', assets: targetAssets }),
        },
        {
          id: 'copy-to',
          label: isMulti ? `复制 ${targetAssets.length} 张到文件夹…` : '复制到文件夹…',
          icon: '📄',
          onClick: () => setTransferModal({ mode: 'copy', assets: targetAssets }),
        },
        {
          id: 'delete',
          label: isMulti ? `安全移入待删除区 (${targetAssets.length} 张)` : '安全移入待删除区',
          icon: '🗑️',
          shortcut: '⌘⌫',
          danger: true,
          dividerBefore: true,
          onClick: () => void handleStageDeleteAssets(targetAssets),
        },
      ];

      return {
        header,
        items,
        ratingBar: {
          current: asset.rating || 0,
          onRate: async (r: number) => {
            try {
              await Promise.all(targetIds.map((id) => api.updateAsset(id, { rating: r })));
              reloadSelectedAssets();
              onNotify(r > 0 ? `已评 ${r} ★` : '已清除星级');
            } catch (err: any) {
              onNotify(`打星失败: ${err?.message || err}`);
            }
          },
        },
        colorLabelBar: {
          current: asset.color_label || '',
          onSelect: async (label: string) => {
            try {
              await Promise.all(targetIds.map((id) => api.updateAsset(id, { color_label: label })));
              reloadSelectedAssets();
              onNotify(label ? '已设置颜色标签' : '已清除颜色标签');
            } catch (err: any) {
              onNotify(`标色失败: ${err?.message || err}`);
            }
          },
        },
      };
    };

    return (
      <div style={{ display: 'flex', flex: 1, width: '100%', minWidth: 0, height: '100%', minHeight: 0, overflow: 'hidden' }}>
        {renderSidebar()}
        <div
          style={{ flex: 1, minWidth: 0, height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          onClick={() => {
            if (showMoreMenu) setShowMoreMenu(false);
            if (showGroupMenu) setShowGroupMenu(false);
            if (showTagFilterMenu) setShowTagFilterMenu(false);
          }}
        >
          {/* Pinned Minimal Top Header (never scrolls away) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 16px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--surface)',
              flexShrink: 0,
              zIndex: 20,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              {renderExpandBtn()}
              <button className="btn btn-sm" onClick={() => setSelected(null)} title="返回全部主角">
                <ArrowLeft size={14} /> 返回
              </button>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <button
                  className="btn btn-sm"
                  disabled={!prevChar}
                  onClick={() => prevChar && setSelected(prevChar)}
                  title={prevChar ? `上一位：#${prevChar.code} ${prevChar.name_zh}（←）` : '已是第一位角色'}
                  aria-label="上一位角色"
                  style={{ padding: '4px 6px' }}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  className="btn btn-sm"
                  disabled={!nextChar}
                  onClick={() => nextChar && setSelected(nextChar)}
                  title={nextChar ? `下一位：#${nextChar.code} ${nextChar.name_zh}（→）` : '已是最后一位角色'}
                  aria-label="下一位角色"
                  style={{ padding: '4px 6px' }}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
              <span className="mono" style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
                #{selected.code}
              </span>
              <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {selected.name_zh}
                <span style={{ color: 'var(--text-dim)', fontWeight: 400, fontSize: 13, marginLeft: 6 }}>
                  {selected.name_en}
                </span>
              </h2>
            </div>

            {/* Actions: Layout Controls + Tag Panel Toggle + Folded More Menu */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
              {renderLayoutControls()}
              <button
                className={`icon-btn ${tagPanelOpen ? 'active' : ''}`}
                onClick={() => setTagPanelOpen(!tagPanelOpen)}
                title={tagPanelOpen ? '隐藏右侧标签栏' : '展开右侧标签栏（可拖拽标签到图片）'}
                aria-label={tagPanelOpen ? '隐藏右侧标签栏' : '展开右侧标签栏'}
              >
                {tagPanelOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
              </button>
              <div style={{ position: 'relative' }}>
              <button
                className="btn btn-sm"
                onClick={() => setShowMoreMenu((v) => !v)}
                title="更多操作"
              >
                <MoreHorizontal size={14} /> 更多
              </button>
              {showMoreMenu && (
                <div
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 'calc(100% + 6px)',
                    zIndex: 40,
                    minWidth: 175,
                    background: '#141926',
                    border: '1px solid var(--border)',
                    borderRadius: 10,
                    padding: 6,
                    boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  {selected.canonical_asset_id && (
                    <button
                      className="btn btn-sm"
                      style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                      onClick={() => {
                        setShowMoreMenu(false);
                        onOpenLineage(selected.canonical_asset_id!, undefined, orderedAssetIds);
                      }}
                    >
                      <ImageIcon size={13} /> 查看封面大图
                    </button>
                  )}
                  {selected.canonical_path && (
                    <button
                      className="btn btn-sm"
                      style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                      onClick={() => {
                        setShowMoreMenu(false);
                        copyText(selected.canonical_path!, '封面图地址');
                      }}
                    >
                      <Copy size={13} /> 复制封面图地址
                    </button>
                  )}
                  {selected.baseline_prompt && (
                    <button
                      className="btn btn-sm"
                      style={{ justifyContent: 'flex-start', border: 'none', background: 'transparent' }}
                      onClick={() => {
                        setShowMoreMenu(false);
                        copyText(selected.baseline_prompt, '角色提示词');
                      }}
                    >
                      <Sparkles size={13} /> 复制角色提示词
                    </button>
                  )}
                </div>
              )}
              </div>
            </div>
          </div>

          {/* Scrollable Detail Content */}
          <div
            ref={canvasRef}
            className="scroll-area"
            onScroll={handleCanvasScroll}
            style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
          {/* Hero Canonical Sheet (clean, full-bleed focus) */}
          <div
            className="card"
            style={{
              flexShrink: 0,
              overflow: 'hidden',
              cursor: selected.canonical_asset_id ? 'pointer' : 'default',
              borderRadius: 12,
            }}
            onClick={() => selected.canonical_asset_id && onOpenLineage(selected.canonical_asset_id, undefined, orderedAssetIds)}
            onContextMenu={(e) => {
              if (canonicalAsset) handleAssetContextMenu(canonicalAsset, e);
            }}
            title={selected.canonical_asset_id ? '点击查看大图预览 · 右键打开操作菜单' : undefined}
          >
            <div
              className="thumb-wrap"
              style={{
                aspectRatio: '16 / 9',
                maxHeight: 460,
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--canvas-tile-bg, #151821)',
              }}
            >
              {selected.canonical_asset_id ? (
                <img
                  src={`/media/raw/${selected.canonical_asset_id}`}
                  alt={selected.name_zh}
                  style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', margin: '0 auto' }}
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (!img.dataset.fallback && selected.canonical_thumb) {
                      img.dataset.fallback = '1';
                      img.src = selected.canonical_thumb;
                    }
                  }}
                />
              ) : (
                <div style={{ padding: 48, color: 'var(--text-dim)', textAlign: 'center' }}>暂无定妆设定表</div>
              )}
            </div>
          </div>

          {/* Collapsible Info Drawers (all collapsed by default) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                className={`btn btn-sm ${showProfilePanel ? 'btn-primary' : ''}`}
                onClick={() => setShowProfilePanel((v) => !v)}
              >
                {showProfilePanel ? <ChevronDown size={13} /> : <ChevronRight size={13} />} 设定档案与关系
              </button>
              {selected.palette.length > 0 && (
                <button
                  className={`btn btn-sm ${showPalettePanel ? 'btn-primary' : ''}`}
                  onClick={() => setShowPalettePanel((v) => !v)}
                >
                  {showPalettePanel ? <ChevronDown size={13} /> : <ChevronRight size={13} />} 色卡 ({selected.palette.length})
                </button>
              )}
              {selected.baseline_prompt && (
                <button
                  className={`btn btn-sm ${showPromptPanel ? 'btn-primary' : ''}`}
                  onClick={() => setShowPromptPanel((v) => !v)}
                >
                  {showPromptPanel ? <ChevronDown size={13} /> : <ChevronRight size={13} />} 基线 Prompt
                </button>
              )}
            </div>

            {showProfilePanel && (
              <div className="section-box" style={{ gap: 8, fontSize: 12.5, lineHeight: 1.6 }}>
                {selected.archetype && (
                  <div style={{ color: 'var(--text-muted)' }}>{selected.archetype}</div>
                )}
                {selected.visual_hooks && (
                  <div>
                    <b style={{ color: 'var(--accent)' }}>视觉：</b>
                    {cleanMd(selected.visual_hooks)}
                  </div>
                )}
                {selected.outfit && (
                  <div>
                    <b style={{ color: 'var(--accent-2)' }}>穿搭：</b>
                    {cleanMd(selected.outfit)}
                  </div>
                )}
                {selected.scene_fit && (
                  <div>
                    <b style={{ color: 'var(--final)' }}>场景：</b>
                    {cleanMd(selected.scene_fit)}
                  </div>
                )}
                {charWorldCtx && (charWorldCtx.worlds.length > 0 || charWorldCtx.relations.length > 0) && (
                  <div style={{ marginTop: 4, paddingTop: 8, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {charWorldCtx.worlds.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>作品：</span>
                        {charWorldCtx.worlds.map((w) => (
                          <button
                            key={w.id}
                            className="chip chip-accent"
                            style={{ cursor: 'pointer', border: '1px solid var(--accent)' }}
                            onClick={() => {
                              setSelected(null);
                              setViewMode('worlds');
                              setActiveWorldId(w.id);
                            }}
                          >
                            <Globe size={10} /> {w.name}
                          </button>
                        ))}
                      </div>
                    )}
                    {charWorldCtx.relations.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>关系：</span>
                        {charWorldCtx.relations.map((r) => {
                          const otherId = r.from_character_id === selected.id ? r.to_character_id : r.from_character_id;
                          const otherName = r.from_character_id === selected.id ? r.to_name : r.from_name;
                          return (
                            <button
                              key={r.id}
                              className="chip"
                              style={{ cursor: 'pointer', borderColor: r.color }}
                              onClick={() => {
                                const target = characters.find((c) => c.id === otherId);
                                if (target) setSelected(target);
                              }}
                            >
                              {otherName} · {r.relation_label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {showPalettePanel && selected.palette.length > 0 && (
              <div className="section-box" style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', padding: '10px 12px' }}>
                {selected.palette.map((hex) => (
                  <button
                    key={hex}
                    className="btn btn-sm mono"
                    onClick={() => copyText(hex, `色值 ${hex}`)}
                    style={{ gap: 6 }}
                  >
                    <span className="swatch" style={{ background: hex, width: 12, height: 12 }} />
                    {hex}
                  </button>
                ))}
              </div>
            )}

            {showPromptPanel && selected.baseline_prompt && (
              <div className="section-box" style={{ gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>基线 Prompt</span>
                  <button className="btn btn-sm" onClick={() => copyText(selected.baseline_prompt, '基线 Prompt')}>
                    <Copy size={12} /> 复制
                  </button>
                </div>
                <textarea className="textarea" rows={5} readOnly value={selected.baseline_prompt} />
              </div>
            )}
          </div>

          {/* Active Topic Creative Timeline View OR Unified Tag-Group Gallery */}
          {activeTopicId !== null ? (() => {
            const activeTopic = topics.find((t) => t.id === activeTopicId) || null;
            const topicAssetIds = topicEntries.map((e) => e.asset_id);
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 32 }}>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--surface)',
                    border: '1px solid rgba(103, 232, 249, 0.3)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button className="btn btn-sm" onClick={() => setActiveTopicId(null)}>
                        <ArrowLeft size={13} /> 返回全部图片
                      </button>
                      <BookOpen size={15} color="var(--accent)" />
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{activeTopic?.name || '题材演进'}</span>
                      <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
                        共 {topicEntries.length} 版
                      </span>
                    </div>
                    {activeTopic && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          className="btn btn-sm"
                          disabled={exportingPng || topicEntries.length === 0}
                          onClick={() => void handleExportTopicPng(activeTopic, topicEntries)}
                          title="将本题材的 V1→Vn 图片、修改思路与 SHA-256 拼成一张高清 PNG 长图下载"
                        >
                          <Download size={13} /> {exportingPng ? '合成中…' : '导出长图 (PNG)'}
                        </button>
                        <button
                          className="btn btn-primary btn-sm"
                          disabled={topicEntries.length === 0}
                          onClick={() => {
                            window.open(`/api/topics/${activeTopic.id}/export-report`, '_blank', 'noopener');
                          }}
                          title="生成含内嵌图片与 SHA-256 指纹的原创证明报告，可直接打印或保存为 PDF"
                        >
                          <FileText size={13} /> 导出原创证明 (PDF)
                        </button>
                        <button className="btn btn-sm" onClick={() => void handleEditTopic(activeTopic)}>
                          编辑名称
                        </button>
                      </div>
                    )}
                  </div>
                  <textarea
                    className="textarea"
                    rows={2}
                    placeholder="记录这个题材的总体创作方向、想要解决的问题或视觉目标（失焦自动保存）…"
                    value={topicDescDraft}
                    onChange={(e) => setTopicDescDraft(e.target.value)}
                    onBlur={async () => {
                      if (!activeTopic || topicDescDraft.trim() === (activeTopic.description || '').trim()) return;
                      try {
                        await api.updateTopic(activeTopic.id, { description: topicDescDraft.trim() });
                        reloadTopics();
                        onNotify('已保存题材总体思路');
                      } catch (err: any) {
                        onNotify(`保存失败: ${err?.message || err}`);
                      }
                    }}
                    style={{ fontSize: 12 }}
                  />
                </div>

                {loadingTopicEntries ? (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>加载题材版本中…</div>
                ) : topicEntries.length === 0 ? (
                  <div
                    style={{
                      padding: '32px 16px',
                      textAlign: 'center',
                      borderRadius: 10,
                      border: '1px dashed var(--border)',
                      color: 'var(--text-dim)',
                      fontSize: 12.5,
                    }}
                  >
                    该题材还没有图片。可返回全部图片，将图片拖到右侧「题材」卡片上，或右键图片 →「归入题材」。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {topicEntries.map((entry, idx) => {
                      const prevEntry = idx > 0 ? topicEntries[idx - 1] : null;
                      return (
                        <div
                          key={entry.asset_id}
                          style={{
                            display: 'flex',
                            gap: 14,
                            padding: 12,
                            borderRadius: 12,
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            alignItems: 'flex-start',
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: 220, flexShrink: 0 }}>
                            <div
                              onClick={() => onOpenLineage(entry.asset_id, undefined, topicAssetIds)}
                              style={{
                                width: 220,
                                borderRadius: 8,
                                overflow: 'hidden',
                                background: 'var(--canvas-tile-bg, #151821)',
                                border: '1px solid var(--border)',
                                cursor: 'pointer',
                                position: 'relative',
                              }}
                              title="点击查看大图预览"
                            >
                              <img
                                src={entry.thumb_url}
                                alt={entry.filename}
                                style={{ width: '100%', display: 'block', objectFit: 'cover' }}
                              />
                              <span
                                className="mono"
                                style={{
                                  position: 'absolute',
                                  top: 6,
                                  left: 6,
                                  padding: '2px 7px',
                                  borderRadius: 6,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  background: 'rgba(10,12,18,0.82)',
                                  color: 'var(--accent)',
                                  border: '1px solid rgba(103,232,249,0.4)',
                                }}
                              >
                                V{entry.version_num}
                              </span>
                            </div>
                            {prevEntry && (
                              <button
                                className="btn btn-sm"
                                style={{ justifyContent: 'center', fontSize: 11.5 }}
                                onClick={() => onOpenLineage(entry.asset_id, prevEntry.asset_id, topicAssetIds)}
                              >
                                <Columns size={12} /> 对比 V{prevEntry.version_num} vs V{entry.version_num}
                              </button>
                            )}
                          </div>

                          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>
                                  <span>版本 V</span>
                                  <input
                                    type="number"
                                    min={1}
                                    className="input mono"
                                    value={entry.version_num}
                                    onChange={(e) => {
                                      const v = Math.max(1, parseInt(e.target.value, 10) || 1);
                                      setTopicEntries((prev) =>
                                        prev.map((x) => (x.asset_id === entry.asset_id ? { ...x, version_num: v } : x))
                                      );
                                    }}
                                    onBlur={async () => {
                                      try {
                                        await api.updateTopicAsset(activeTopicId, entry.asset_id, {
                                          version_num: entry.version_num,
                                        });
                                        reloadTopicEntries(activeTopicId);
                                      } catch (err: any) {
                                        onNotify(`更新版本号失败: ${err?.message || err}`);
                                      }
                                    }}
                                    style={{ width: 52, padding: '2px 6px', fontSize: 12 }}
                                  />
                                </label>
                                <span
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--text-muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  title={entry.filename}
                                >
                                  {entry.filename}
                                </span>
                              </div>
                              <button
                                className="btn btn-sm"
                                style={{ fontSize: 11, color: 'var(--text-dim)' }}
                                onClick={async () => {
                                  try {
                                    await api.removeTopicAsset(activeTopicId, entry.asset_id);
                                    reloadTopicEntries(activeTopicId);
                                    reloadTopics();
                                    onNotify('已将该图移出题材（原文件保留）');
                                  } catch (err: any) {
                                    onNotify(`移出失败: ${err?.message || err}`);
                                  }
                                }}
                                title="仅移出此题材，不删除图片"
                              >
                                移出题材
                              </button>
                            </div>

                            <textarea
                              className="textarea"
                              rows={4}
                              placeholder={
                                idx === 0
                                  ? '记录第 1 版的构思、哪些地方不满意、下一版打算怎么改（失焦自动保存）…'
                                  : `记录相比 V${prevEntry?.version_num} 修改了哪些地方、改动思路与效果评估（失焦自动保存）…`
                              }
                              value={topicNoteDrafts[entry.asset_id] ?? entry.note ?? ''}
                              onChange={(e) =>
                                setTopicNoteDrafts((prev) => ({ ...prev, [entry.asset_id]: e.target.value }))
                              }
                              onBlur={async () => {
                                const draft = (topicNoteDrafts[entry.asset_id] ?? '').trim();
                                if (draft === (entry.note || '').trim()) return;
                                try {
                                  await api.updateTopicAsset(activeTopicId, entry.asset_id, { note: draft });
                                  setTopicEntries((prev) =>
                                    prev.map((x) => (x.asset_id === entry.asset_id ? { ...x, note: draft } : x))
                                  );
                                  onNotify(`已保存 V${entry.version_num} 修改记录`);
                                } catch (err: any) {
                                  onNotify(`保存记录失败: ${err?.message || err}`);
                                }
                              }}
                              style={{ fontSize: 12.5, lineHeight: 1.55 }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })() : (() => {
            const effectiveGroup =
              groupBy === 'none'
                ? 'none'
                : tagGroups.map.has(groupBy)
                  ? groupBy
                  : tagGroups.names[0] || 'none';
            const activeGroupTags = effectiveGroup === 'none' ? [] : tagGroups.map.get(effectiveGroup) || [];
            const activeGroupTagIds = new Set(activeGroupTags.map((t) => t.id));
            const untaggedCount = uniqueAssets.filter(
              (a) => !(a.tags || []).some((t) => activeGroupTagIds.has(t.id))
            ).length;

            const renderAssetCard = (a: AssetItem) => {
              const isChecked = checkedIdSet.has(a.id);
              const isDragTarget = dragOverAssetId === a.id;
              const assetTags = a.tags || [];
              return (
                <div
                  key={a.id}
                  data-asset-id={a.id}
                  draggable
                  onDragStart={(e) => {
                    const dragIds = isChecked ? checkedIds : [a.id];
                    e.dataTransfer.setData('text/roster-asset-ids', JSON.stringify(dragIds));
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('text/roster-tag-id')) {
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'copy';
                      if (dragOverAssetId !== a.id) setDragOverAssetId(a.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverAssetId === a.id) setDragOverAssetId(null);
                  }}
                  onDrop={(e) => {
                    const rawTagId = e.dataTransfer.getData('text/roster-tag-id');
                    if (!rawTagId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverAssetId(null);
                    const tag = tags.find((t) => t.id === Number(rawTagId));
                    if (!tag) return;
                    const targets = isChecked ? checkedIds : [a.id];
                    const gName = tag.group_name || '通用';
                    const replace = EXCLUSIVE_TAG_GROUPS.has(gName) ? tagGroups.map.get(gName) : undefined;
                    void handleApplyTag(targets, tag, replace);
                  }}
                  className={`dam-tile ${isChecked ? 'checked' : ''}`}
                  onClick={(e) => handleGalleryCardClick(a, e)}
                  onContextMenu={(e) => handleAssetContextMenu(a, e)}
                  style={{
                    cursor: 'pointer',
                    overflow: 'hidden',
                    outline: isDragTarget ? '2px dashed var(--accent)' : undefined,
                    outlineOffset: isDragTarget ? -2 : undefined,
                  }}
                >
                  <div className="dam-tile-media">
                    <img src={a.thumb_url} alt={a.filename} loading="lazy" draggable={false} />
                    <button
                      type="button"
                      className="dam-tile-check"
                      onClick={(e) => handleToggleCheck(a.id, e)}
                      title={isChecked ? '取消选择' : '多选此图'}
                      aria-label={isChecked ? '取消选择' : '多选此图'}
                    >
                      {isChecked && <Check size={12} />}
                    </button>
                    {assetTags.length > 0 && (
                      <div className="thumb-badges" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {assetTags.slice(0, 3).map((tg) => (
                          <span
                            key={tg.id}
                            className="chip"
                            style={{
                              background: 'rgba(10,12,18,0.78)',
                              borderColor: tg.color,
                              color: tg.color,
                              backdropFilter: 'blur(4px)',
                            }}
                          >
                            {tg.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            };

            const renderGalleryGrid = (list: AssetItem[]) => {
              if (layoutMode === 'masonry') {
                const cols: AssetItem[][] = Array.from({ length: colCount }, () => []);
                list.forEach((a, i) => cols[i % colCount].push(a));
                return (
                  <div className="dam-masonry">
                    {cols.map((col, ci) => (
                      <div key={ci} className="dam-masonry-col">
                        {col.map(renderAssetCard)}
                      </div>
                    ))}
                  </div>
                );
              }
              return (
                <div
                  className="dam-grid"
                  style={{
                    gridTemplateColumns:
                      colCount <= 1 ? '1fr' : `repeat(auto-fill, minmax(${tileSize}px, 1fr))`,
                  }}
                >
                  {list.map(renderAssetCard)}
                </div>
              );
            };

            const handleDropToSection = (sectionKey: string, targetTag: TagItem | null, e: React.DragEvent) => {
              const rawIds = e.dataTransfer.getData('text/roster-asset-ids');
              if (!rawIds) return;
              e.preventDefault();
              e.stopPropagation();
              setDragOverSection(null);
              try {
                const ids: number[] = JSON.parse(rawIds);
                if (!Array.isArray(ids) || ids.length === 0) return;
                void handleApplyTag(ids, targetTag, activeGroupTags);
              } catch {
                // ignore
              }
            };

            const renderSectionDropZone = (
              sectionKey: string,
              title: string,
              color: string | null,
              list: AssetItem[],
              targetTag: TagItem | null
            ) => {
              const isOver = dragOverSection === sectionKey;
              return (
                <div
                  key={sectionKey}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('text/roster-asset-ids')) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverSection !== sectionKey) setDragOverSection(sectionKey);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverSection === sectionKey) {
                      setDragOverSection(null);
                    }
                  }}
                  onDrop={(e) => handleDropToSection(sectionKey, targetTag, e)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: isOver ? '10px 12px' : '4px 0',
                    borderRadius: 10,
                    border: isOver ? '1.5px dashed var(--accent)' : '1.5px solid transparent',
                    background: isOver ? 'rgba(103, 232, 249, 0.08)' : 'transparent',
                    transition: 'background 0.12s, border-color 0.12s, padding 0.12s',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 600, color: 'var(--text-muted)' }}>
                      {color && (
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block' }} />
                      )}
                      <span>{title}（{list.length}）</span>
                    </div>
                    {isOver && (
                      <span style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 600 }}>
                        松手即可归入「{title}」
                      </span>
                    )}
                  </div>
                  {list.length > 0 ? (
                    renderGalleryGrid(list)
                  ) : (
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px dashed var(--border)',
                        fontSize: 11.5,
                        color: 'var(--text-dim)',
                        textAlign: 'center',
                      }}
                    >
                      拖动下方任意图片到这里，即可直接打上「{title}」标签
                    </div>
                  )}
                </div>
              );
            };

            return (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    padding: '6px 10px',
                    borderRadius: 10,
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {/* Compact Group-By Dropdown */}
                    <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                      <button
                        className={`btn btn-sm ${showGroupMenu ? 'btn-primary' : ''}`}
                        onClick={() => {
                          setShowGroupMenu((v) => !v);
                          setShowTagFilterMenu(false);
                        }}
                        title={effectiveGroup === 'none' ? '当前：不分组' : `当前：按「${effectiveGroup}」分组`}
                      >
                        分组方式 <ChevronDown size={12} />
                      </button>
                      {showGroupMenu && (
                        <div
                          style={{
                            position: 'absolute',
                            left: 0,
                            top: 'calc(100% + 6px)',
                            zIndex: 60,
                            minWidth: 170,
                            padding: 5,
                            borderRadius: 10,
                            background: 'rgba(18, 22, 34, 0.98)',
                            border: '1px solid var(--border)',
                            boxShadow: '0 14px 36px rgba(0,0,0,0.65)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                          }}
                        >
                          {tagGroups.names.map((g) => {
                            const active = effectiveGroup === g;
                            return (
                              <button
                                key={g}
                                className="btn btn-sm"
                                style={{
                                  justifyContent: 'space-between',
                                  border: 'none',
                                  background: active ? 'rgba(103, 232, 249, 0.14)' : 'transparent',
                                  color: active ? 'var(--accent)' : '#e2e8f0',
                                }}
                                onClick={() => setGroupBy(g)}
                              >
                                <span>按「{g}」分组</span>
                                {active && <Check size={12} />}
                              </button>
                            );
                          })}
                          <button
                            className="btn btn-sm"
                            style={{
                              justifyContent: 'space-between',
                              border: 'none',
                              background: effectiveGroup === 'none' ? 'rgba(103, 232, 249, 0.14)' : 'transparent',
                              color: effectiveGroup === 'none' ? 'var(--accent)' : '#e2e8f0',
                            }}
                            onClick={() => setGroupBy('none')}
                          >
                            <span>不分组（全部平铺）</span>
                            {effectiveGroup === 'none' && <Check size={12} />}
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Collapsible Multi-Select Tag Filter Dropdown */}
                    {effectiveGroup !== 'none' && (
                      <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                        <button
                          className={`btn btn-sm ${showTagFilterMenu || selectedFilterKeys.length > 0 ? 'btn-primary' : ''}`}
                          onClick={() => {
                            setShowTagFilterMenu((v) => !v);
                            setShowGroupMenu(false);
                          }}
                          title="勾选要展示的标签"
                        >
                          筛选标签{selectedFilterKeys.length > 0 ? ` (${selectedFilterKeys.length})` : ''} <ChevronDown size={12} />
                        </button>
                        {showTagFilterMenu && (
                          <div
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 'calc(100% + 6px)',
                              zIndex: 60,
                              minWidth: 196,
                              maxHeight: 280,
                              overflowY: 'auto',
                              padding: 8,
                              borderRadius: 10,
                              background: 'rgba(18, 22, 34, 0.98)',
                              border: '1px solid var(--border)',
                              boxShadow: '0 14px 36px rgba(0,0,0,0.65)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px 6px', borderBottom: '1px solid var(--border)', fontSize: 11, color: 'var(--text-dim)' }}>
                              <span>{effectiveGroup}（勾选显示）</span>
                              {selectedFilterKeys.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedFilterKeys([])}
                                  style={{ border: 'none', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontSize: 11, padding: 0 }}
                                >
                                  全部显示
                                </button>
                              )}
                            </div>
                            {activeGroupTags.map((tg) => {
                              const key = `tag:${tg.id}`;
                              const checked = selectedFilterKeys.includes(key);
                              const cnt = uniqueAssets.filter((a) => (a.tags || []).some((t) => t.id === tg.id)).length;
                              return (
                                <label
                                  key={tg.id}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    padding: '4px 6px',
                                    borderRadius: 6,
                                    cursor: 'pointer',
                                    fontSize: 12,
                                    background: checked ? 'rgba(103, 232, 249, 0.1)' : 'transparent',
                                  }}
                                >
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setSelectedFilterKeys((prev) =>
                                          prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
                                        )
                                      }
                                    />
                                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: tg.color, display: 'inline-block' }} />
                                    <span>{tg.name}</span>
                                  </span>
                                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>{cnt}</span>
                                </label>
                              );
                            })}
                            <label
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '4px 6px',
                                borderRadius: 6,
                                cursor: 'pointer',
                                fontSize: 12,
                                background: selectedFilterKeys.includes('untagged') ? 'rgba(103, 232, 249, 0.1)' : 'transparent',
                              }}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <input
                                  type="checkbox"
                                  checked={selectedFilterKeys.includes('untagged')}
                                  onChange={() =>
                                    setSelectedFilterKeys((prev) =>
                                      prev.includes('untagged') ? prev.filter((k) => k !== 'untagged') : [...prev, 'untagged']
                                    )
                                  }
                                />
                                <span>未分组</span>
                              </span>
                              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>{untaggedCount}</span>
                            </label>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    className="btn btn-sm"
                    disabled={classifying || uniqueAssets.length === 0}
                    onClick={() => void handleAutoClassify()}
                    title="按白底像素检测与文件名关键词自动补齐系统标签（不会覆盖已有同组标签）"
                  >
                    <Sparkles size={13} /> {classifying ? '识别中…' : '自动打标'}
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: checkedIds.length > 0 ? 64 : 16 }}>
                  {loadingAssets ? (
                    <div style={{ color: 'var(--text-dim)', fontSize: 12 }}>加载中…</div>
                  ) : uniqueAssets.length === 0 ? (
                    <div style={{ color: 'var(--text-dim)', fontSize: 12, padding: '16px 0' }}>暂无关联图片</div>
                  ) : effectiveGroup === 'none' ? (
                    renderGalleryGrid(uniqueAssets)
                  ) : (() => {
                    const hasFilter = selectedFilterKeys.length > 0;
                    const untaggedList = uniqueAssets.filter(
                      (a) => !(a.tags || []).some((t) => activeGroupTagIds.has(t.id))
                    );
                    const sectionsToRender: React.ReactNode[] = [];
                    for (const tg of activeGroupTags) {
                      const key = `tag:${tg.id}`;
                      const list = uniqueAssets.filter((a) => (a.tags || []).some((t) => t.id === tg.id));
                      // 未勾选筛选时：只展示有图片的标签分组（空分组不占屏）；显式勾选筛选时展示所选分组
                      if (hasFilter ? selectedFilterKeys.includes(key) : list.length > 0) {
                        sectionsToRender.push(renderSectionDropZone(key, tg.name, tg.color, list, tg));
                      }
                    }
                    if (hasFilter ? selectedFilterKeys.includes('untagged') : untaggedList.length > 0) {
                      sectionsToRender.push(renderSectionDropZone('untagged', '未分组', null, untaggedList, null));
                    }
                    return sectionsToRender.length > 0 ? (
                      sectionsToRender
                    ) : (
                      <div style={{ color: 'var(--text-dim)', fontSize: 12, padding: '16px 0', textAlign: 'center' }}>
                        当前筛选条件下暂无图片
                      </div>
                    );
                  })()}
                </div>
              </>
            );
          })()}
          </div>
        </div>

        {/* Collapsible Right Panel: Tags & Topics */}
        {tagPanelOpen && (
          <aside
            onContextMenu={(e) => {
              e.preventDefault();
              setPanelCtxMenu({
                kind: rightPanelTab === 'topics' ? 'topic-bg' : 'bg',
                x: e.clientX,
                y: e.clientY,
              });
            }}
            style={{
              width: 244,
              flexShrink: 0,
              borderLeft: '1px solid var(--border)',
              background: 'var(--sidebar-bg, #101218)',
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              minHeight: 0,
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            <div
              style={{
                padding: '8px 10px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <div className="segmented" style={{ flex: 1 }}>
                <button
                  className={rightPanelTab === 'tags' ? 'active' : ''}
                  onClick={() => setRightPanelTab('tags')}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 12 }}
                >
                  <Tag size={12} /> 标签
                </button>
                <button
                  className={rightPanelTab === 'topics' ? 'active' : ''}
                  onClick={() => setRightPanelTab('topics')}
                  style={{ flex: 1, justifyContent: 'center', fontSize: 12 }}
                >
                  <BookOpen size={12} /> 题材{topics.length > 0 ? ` (${topics.length})` : ''}
                </button>
              </div>
              <span
                title={
                  rightPanelTab === 'topics'
                    ? '右键空白处可新建题材 · 拖图片到题材卡片可归入该题材 · 点击题材查看 V1→V5 演变记录 · 右键题材可编辑或删除'
                    : '拖标签到图片即可打标 · 拖标签到同组其他标签可调顺序 · 拖到其他组可换组 · 右键标签/标签组/空白处可新建、重命名或删除'
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-dim)',
                  cursor: 'help',
                  padding: 2,
                  flexShrink: 0,
                }}
              >
                <HelpCircle size={14} />
              </span>
            </div>

            {rightPanelTab === 'topics' ? (
              <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                {topics.length === 0 ? (
                  <div
                    style={{
                      padding: '24px 12px',
                      borderRadius: 9,
                      border: '1px dashed var(--border)',
                      color: 'var(--text-dim)',
                      fontSize: 11.5,
                      textAlign: 'center',
                      lineHeight: 1.6,
                    }}
                  >
                    暂无题材。<br />右键此处新建题材，或右键图片「归入题材」。
                  </div>
                ) : (
                  topics.map((tp) => {
                    const isActive = activeTopicId === tp.id;
                    const isOver = dragOverTopicId === tp.id;
                    return (
                      <div
                        key={tp.id}
                        onClick={() => setActiveTopicId(isActive ? null : tp.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setPanelCtxMenu({ kind: 'topic', x: e.clientX, y: e.clientY, topic: tp });
                        }}
                        onDragOver={(e) => {
                          if (e.dataTransfer.types.includes('text/roster-asset-ids')) {
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = 'copy';
                            if (dragOverTopicId !== tp.id) setDragOverTopicId(tp.id);
                          }
                        }}
                        onDragLeave={() => {
                          if (dragOverTopicId === tp.id) setDragOverTopicId(null);
                        }}
                        onDrop={(e) => {
                          const rawIds = e.dataTransfer.getData('text/roster-asset-ids');
                          if (!rawIds) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverTopicId(null);
                          try {
                            const ids: number[] = JSON.parse(rawIds);
                            void handleAddAssetsToTopic(tp.id, ids);
                          } catch {
                            // ignore
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: 8,
                          borderRadius: 9,
                          cursor: 'pointer',
                          background: isOver
                            ? 'rgba(103, 232, 249, 0.16)'
                            : isActive
                              ? 'rgba(103, 232, 249, 0.12)'
                              : 'var(--surface)',
                          border: isOver
                            ? '1.5px dashed var(--accent)'
                            : isActive
                              ? '1px solid var(--accent)'
                              : '1px solid var(--border)',
                        }}
                      >
                        {tp.cover_thumb ? (
                          <img
                            src={tp.cover_thumb}
                            alt={tp.name}
                            draggable={false}
                            style={{ width: 42, height: 32, borderRadius: 5, objectFit: 'cover', flexShrink: 0 }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 42,
                              height: 32,
                              borderRadius: 5,
                              background: 'var(--bg)',
                              border: '1px solid var(--border)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--text-dim)',
                              flexShrink: 0,
                            }}
                          >
                            <BookOpen size={14} />
                          </div>
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: isActive ? 'var(--accent)' : '#eef1f8',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {tp.name}
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-dim)', marginTop: 2 }}>
                            {tp.asset_count} 版{tp.description ? ` · ${tp.description.slice(0, 14)}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
            <>
            {creatingTag && (
              <div
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => e.stopPropagation()}
                style={{
                  padding: 10,
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  background: 'var(--surface)',
                }}
              >
                <input
                  className="input"
                  list="roster-tag-group-options"
                  placeholder="标签组（选已有或输入新组名）"
                  value={newTagGroup}
                  onChange={(e) => setNewTagGroup(e.target.value)}
                  style={{ fontSize: 11.5, padding: '4px 8px' }}
                />
                <datalist id="roster-tag-group-options">
                  {tagGroups.names.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
                <input
                  className="input"
                  placeholder="新标签名（如：泳装 / V6）"
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateTagInline();
                    if (e.key === 'Escape') setCreatingTag(false);
                  }}
                  autoFocus
                  style={{ fontSize: 11.5, padding: '4px 8px' }}
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  {TAG_COLOR_SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewTagColor(c)}
                      style={{
                        width: 16,
                        height: 16,
                        borderRadius: '50%',
                        background: c,
                        border: newTagColor === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    />
                  ))}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button className="btn btn-sm" onClick={() => setCreatingTag(false)}>取消</button>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!newTagName.trim()}
                    onClick={() => void handleCreateTagInline()}
                  >
                    创建
                  </button>
                </div>
              </div>
            )}

            <div style={{ flex: 1, overflowY: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {tagGroups.names.map((gName) => {
                const list = tagGroups.map.get(gName) || [];
                const isGroupOver = dragOverGroup === gName;
                return (
                  <div
                    key={gName}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setPanelCtxMenu({ kind: 'group', x: e.clientX, y: e.clientY, groupName: gName });
                    }}
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('text/roster-tag-id')) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverGroup !== gName) setDragOverGroup(gName);
                      }
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverGroup === gName) {
                        setDragOverGroup(null);
                      }
                    }}
                    onDrop={(e) => {
                      const rawTagId = e.dataTransfer.getData('text/roster-tag-id');
                      if (!rawTagId) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverGroup(null);
                      void handleMoveTagToGroup(Number(rawTagId), gName);
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      padding: 8,
                      borderRadius: 9,
                      background: isGroupOver ? 'rgba(103, 232, 249, 0.1)' : 'var(--surface)',
                      border: isGroupOver ? '1.5px dashed var(--accent)' : '1px solid var(--border)',
                    }}
                  >
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-muted)' }}>
                      {gName}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {list.map((tg) => {
                        const isTagDropOver = dragOverTagId === tg.id;
                        return (
                          <div
                            key={tg.id}
                            draggable
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setPanelCtxMenu({ kind: 'tag', x: e.clientX, y: e.clientY, tag: tg });
                            }}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/roster-tag-id', String(tg.id));
                              e.dataTransfer.effectAllowed = 'copyMove';
                            }}
                            onDragOver={(e) => {
                              if (
                                e.dataTransfer.types.includes('text/roster-asset-ids') ||
                                e.dataTransfer.types.includes('text/roster-tag-id')
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = 'move';
                                if (dragOverTagId !== tg.id) setDragOverTagId(tg.id);
                              }
                            }}
                            onDragLeave={() => {
                              if (dragOverTagId === tg.id) setDragOverTagId(null);
                            }}
                            onDrop={(e) => {
                              const rawDragTagId = e.dataTransfer.getData('text/roster-tag-id');
                              if (rawDragTagId) {
                                e.preventDefault();
                                e.stopPropagation();
                                setDragOverTagId(null);
                                setDragOverGroup(null);
                                const dragId = Number(rawDragTagId);
                                const dragTag = tags.find((x) => x.id === dragId);
                                if (dragTag) {
                                  if ((dragTag.group_name || '通用') === gName) {
                                    reorderTagInGroup(gName, dragId, tg.id);
                                    onNotify(`已调整「${dragTag.name}」的分组顺序`);
                                  } else {
                                    void handleMoveTagToGroup(dragId, gName);
                                  }
                                }
                                return;
                              }
                              const rawIds = e.dataTransfer.getData('text/roster-asset-ids');
                              if (!rawIds) return;
                              e.preventDefault();
                              e.stopPropagation();
                              setDragOverTagId(null);
                              try {
                                const ids: number[] = JSON.parse(rawIds);
                                const replace = EXCLUSIVE_TAG_GROUPS.has(gName) ? list : undefined;
                                void handleApplyTag(ids, tg, replace);
                              } catch {
                                // ignore
                              }
                            }}
                            onClick={() => {
                              if (checkedIds.length > 0) {
                                const replace = EXCLUSIVE_TAG_GROUPS.has(gName) ? list : undefined;
                                void handleApplyTag(checkedIds, tg, replace);
                              } else {
                                setGroupBy(gName);
                                setSelectedFilterKeys([`tag:${tg.id}`]);
                              }
                            }}
                            title="拖到图片打标 · 拖到其他标签组换组 · 右键重命名/删除"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 5,
                              padding: '3px 9px',
                              borderRadius: 999,
                              fontSize: 11.5,
                              cursor: 'grab',
                              userSelect: 'none',
                              WebkitUserSelect: 'none',
                              background: isTagDropOver ? 'rgba(103, 232, 249, 0.22)' : 'var(--bg)',
                              border: `1px solid ${isTagDropOver ? 'var(--accent)' : 'var(--border)'}`,
                              color: '#e2e8f0',
                            }}
                          >
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: tg.color, flexShrink: 0 }} />
                            <span>{tg.name}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            </>
            )}
          </aside>
        )}

        {/* Right-Click Context Menu for Tag / Topic Panel */}
        {panelCtxMenu && (() => {
          let header = '标签面板';
          let items: ContextMenuItem[] = [];
          if (panelCtxMenu.kind === 'topic') {
            const tp = panelCtxMenu.topic;
            header = `题材：${tp.name}`;
            items = [
              {
                id: 'open-topic',
                label: '查看 V1→Vn 演进记录',
                icon: '📖',
                onClick: () => setActiveTopicId(tp.id),
              },
              {
                id: 'edit-topic',
                label: '编辑题材名称与思路…',
                icon: '✏️',
                onClick: () => void handleEditTopic(tp),
              },
              {
                id: 'delete-topic',
                label: '删除题材（不删图）',
                icon: '🗑️',
                danger: true,
                dividerBefore: true,
                onClick: () => void handleDeleteTopic(tp),
              },
            ];
          } else if (panelCtxMenu.kind === 'topic-bg') {
            header = '题材面板';
            items = [
              {
                id: 'new-topic-bg',
                label: '新建题材…',
                icon: '➕',
                onClick: () => void handleCreateTopic(),
              },
            ];
          } else if (panelCtxMenu.kind === 'tag') {
            const tg = panelCtxMenu.tag;
            const gName = tg.group_name || '通用';
            header = `标签：${tg.name}`;
            items = [
              {
                id: 'rename-tag',
                label: '重命名标签…',
                icon: '✏️',
                onClick: () => void handleRenameTag(tg),
              },
              {
                id: 'order-top',
                label: '移到本组最前',
                icon: '⏫',
                dividerBefore: true,
                onClick: () => moveTagOrderStep(gName, tg.id, 'top'),
              },
              {
                id: 'order-up',
                label: '前移一位',
                icon: '⬆️',
                onClick: () => moveTagOrderStep(gName, tg.id, -1),
              },
              {
                id: 'order-down',
                label: '后移一位',
                icon: '⬇️',
                onClick: () => moveTagOrderStep(gName, tg.id, 1),
              },
              {
                id: 'move-tag-group',
                label: '移动到标签组',
                icon: '📦',
                dividerBefore: true,
                submenu: tagGroups.names
                  .filter((g) => g !== gName)
                  .map((g) => ({
                    id: `mv-grp-${g}`,
                    label: g,
                    onClick: () => void handleMoveTagToGroup(tg.id, g),
                  })),
              },
              {
                id: 'delete-tag',
                label: '删除标签',
                icon: '🗑️',
                danger: true,
                dividerBefore: true,
                onClick: () => void handleDeleteTagInline(tg),
              },
            ];
          } else if (panelCtxMenu.kind === 'group') {
            const gName = panelCtxMenu.groupName;
            header = `标签组：${gName}`;
            items = [
              {
                id: 'new-tag-in-group',
                label: '在此组新建标签…',
                icon: '➕',
                onClick: () => {
                  setNewTagGroup(gName);
                  setCreatingTag(true);
                },
              },
              {
                id: 'rename-group',
                label: '重命名标签组…',
                icon: '✏️',
                onClick: () => void handleRenameTagGroup(gName),
              },
              {
                id: 'delete-group',
                label: '删除标签组',
                icon: '🗑️',
                danger: true,
                dividerBefore: true,
                onClick: () => void handleDeleteTagGroup(gName),
              },
            ];
          } else {
            header = '标签面板';
            items = [
              {
                id: 'new-tag-bg',
                label: '新建标签…',
                icon: '➕',
                onClick: () => {
                  setNewTagGroup(tagGroups.names[0] || '角色设定');
                  setCreatingTag(true);
                },
              },
              {
                id: 'new-group-bg',
                label: '新建标签组…',
                icon: '📁',
                onClick: () => {
                  setNewTagGroup('');
                  setCreatingTag(true);
                },
              },
            ];
          }
          return (
            <ContextMenu
              x={panelCtxMenu.x}
              y={panelCtxMenu.y}
              header={header}
              items={items}
              onClose={() => setPanelCtxMenu(null)}
            />
          );
        })()}

        {/* Floating Batch Action Bar */}
        {checkedIds.length > 0 && (() => {
          const selectedAssets = orderedGalleryAssets.filter((a) => checkedIdSet.has(a.id));
          return (
            <div
              style={{
                position: 'fixed',
                bottom: 18,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 420,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 14px',
                borderRadius: 12,
                background: 'rgba(18, 22, 34, 0.96)',
                border: '1px solid rgba(103, 232, 249, 0.38)',
                backdropFilter: 'blur(16px)',
                boxShadow: '0 16px 40px rgba(0, 0, 0, 0.65)',
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--accent)' }}>
                已选 {selectedAssets.length} 张
              </span>
              <button
                className="btn btn-sm"
                onClick={() => setCheckedIds(orderedGalleryAssets.map((a) => a.id))}
                title="全选当前角色所有图片（⌘A）"
              >
                全选 ({orderedGalleryAssets.length})
              </button>
              <select
                className="select"
                value=""
                onChange={(e) => {
                  const val = Number(e.target.value);
                  const tg = tags.find((t) => t.id === val);
                  if (tg) {
                    const gName = tg.group_name || '通用';
                    const replace = EXCLUSIVE_TAG_GROUPS.has(gName) ? tagGroups.map.get(gName) : undefined;
                    void handleApplyTag(selectedAssets.map((a) => a.id), tg, replace);
                  }
                }}
                style={{ fontSize: 11.5, padding: '4px 8px' }}
                title="批量给已选图片打标签"
              >
                <option value="">批量打标签…</option>
                {tagGroups.names.map((gName) => (
                  <optgroup key={gName} label={gName}>
                    {(tagGroups.map.get(gName) || []).map((tg) => (
                      <option key={tg.id} value={tg.id}>
                        {tg.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                className="btn btn-sm"
                onClick={() => setTransferModal({ mode: 'move', assets: selectedAssets })}
              >
                <FolderInput size={13} /> 移动到…
              </button>
              <button
                className="btn btn-sm"
                onClick={() => setTransferModal({ mode: 'copy', assets: selectedAssets })}
              >
                <Copy size={13} /> 复制到…
              </button>
              <button
                className="btn btn-sm"
                onClick={() => {
                  if (selectedAssets.length === 1) setRenameTarget(selectedAssets[0]);
                  else if (selectedAssets.length > 1) setBatchRenameAssets(selectedAssets);
                }}
              >
                {selectedAssets.length > 1 ? '批量重命名' : '重命名'}
              </button>
              <button
                className="btn btn-sm"
                style={{ color: 'var(--danger)', borderColor: 'rgba(251, 113, 133, 0.35)' }}
                onClick={() => void handleStageDeleteAssets(selectedAssets)}
              >
                <Trash2 size={13} /> 移入待删除区
              </button>
              <button
                className="icon-btn"
                style={{ width: 24, height: 24 }}
                onClick={() => setCheckedIds([])}
                title="取消多选（Esc）"
                aria-label="取消多选"
              >
                <X size={13} />
              </button>
            </div>
          );
        })()}

        {ctxMenu && (() => {
          const cfg = buildContextMenu(ctxMenu.asset);
          return (
            <ContextMenu
              x={ctxMenu.x}
              y={ctxMenu.y}
              header={cfg.header}
              items={cfg.items}
              ratingBar={cfg.ratingBar}
              colorLabelBar={cfg.colorLabelBar}
              onClose={() => setCtxMenu(null)}
            />
          );
        })()}

        {renameTarget && (
          <RenameModal
            currentName={renameTarget.filename}
            onConfirm={async (newName) => {
              await api.renameFs(renameTarget.primary_path, newName);
              onNotify(`已重命名为：${newName}`);
              reloadSelectedAssets();
            }}
            onClose={() => setRenameTarget(null)}
          />
        )}

        {batchRenameAssets && (
          <BatchRenameModal
            items={batchRenameAssets.map((a) => ({ path: a.primary_path, filename: a.filename }))}
            onConfirm={async (pairs) => {
              const res = await api.batchRenameFs(pairs);
              onNotify(`批量重命名完成：成功 ${res.renamed_count} 项${res.errors.length ? `，失败 ${res.errors.length} 项` : ''}`);
              setCheckedIds([]);
              reloadSelectedAssets();
            }}
            onClose={() => setBatchRenameAssets(null)}
          />
        )}

        {transferModal && (
          <FolderTransferModal
            mode={transferModal.mode}
            itemCount={transferModal.assets.length}
            defaultDir={transferModal.assets[0]?.primary_path.split('/').slice(0, -1).join('/') || ''}
            quickDirs={quickDirs}
            onConfirm={async (destDir) => {
              const paths = transferModal.assets.map((a) => a.primary_path);
              if (transferModal.mode === 'move') {
                const res = await api.moveFs(paths, destDir);
                onNotify(`已移动 ${res.moved_count} 个文件${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
              } else {
                const res = await api.copyFs(paths, destDir);
                onNotify(`已复制 ${res.copied_count} 个文件${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
              }
              setCheckedIds([]);
              reloadSelectedAssets();
            }}
            onClose={() => setTransferModal(null)}
          />
        )}

        {showAttachModal && (
          <ProcessAttachModal
            characterId={selected.id}
            characterLabel={`#${selected.code} ${selected.name_zh}`}
            canonicalAssetId={selected.canonical_asset_id}
            onClose={() => setShowAttachModal(false)}
            onAttached={() => {
              api
                .getAssets({ character_id: selected.id, limit: 200 })
                .then((res) => setCharAssets(res.items))
                .catch(() => {});
            }}
            onNotify={onNotify}
          />
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flex: 1, width: '100%', minWidth: 0, height: '100%', minHeight: 0, overflow: 'hidden' }}>
      {renderSidebar()}
      <div style={{ flex: 1, minWidth: 0, height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            padding: '10px 16px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--surface)',
            flexShrink: 0,
            zIndex: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {renderExpandBtn()}
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
              {viewMode === 'worlds'
                ? `作品与世界观（${worlds.length}）`
                : `角色图鉴（${characters.length}）`}
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {viewMode === 'characters' && renderLayoutControls()}
            {!sidebarOpen && (
              <div className="segmented">
                <button className={viewMode === 'characters' ? 'active' : ''} onClick={() => setViewMode('characters')}>
                  <Users size={13} /> 角色
                </button>
                <button className={viewMode === 'worlds' ? 'active' : ''} onClick={() => setViewMode('worlds')}>
                  <Globe size={13} /> 世界观
                </button>
              </div>
            )}
            {viewMode === 'worlds' && (
              <button className="btn btn-primary btn-sm" onClick={() => setShowNewWorld((v) => !v)}>
                <Plus size={13} /> 新建
              </button>
            )}
          </div>
        </div>

      <div
        ref={canvasRef}
        className="scroll-area"
        onScroll={handleCanvasScroll}
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 14 }}
      >
      {viewMode === 'worlds' ? (
        <>
          {showNewWorld && (
            <div className="section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="section-label"><span>新建作品 / 世界观设定集</span></div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <input className="input" placeholder="作品名称（如：海滨胶片物语）" value={wName} onChange={(e) => setWName(e.target.value)} />
                <input className="input" placeholder="时代背景（如：1998年 · 镰仓夏末 / 2087近未来）" value={wEra} onChange={(e) => setWEra(e.target.value)} />
                <input className="input" placeholder="生活环境风貌（如：海滨电车老街、雨后咖啡馆、天台）" value={wEnv} onChange={(e) => setWEnv(e.target.value)} />
                <input className="input" placeholder="统一美术基调（如：清新低饱和青蓝 + 胶片暖高光）" value={wArt} onChange={(e) => setWArt(e.target.value)} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn btn-sm" onClick={() => setShowNewWorld(false)}>取消</button>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={!wName.trim()}
                  onClick={async () => {
                    try {
                      const res = await api.saveWorld({
                        name: wName.trim(),
                        era: wEra.trim(),
                        environment_desc: wEnv.trim(),
                        art_direction: wArt.trim(),
                      });
                      setWName('');
                      setWEra('');
                      setWEnv('');
                      setWArt('');
                      setShowNewWorld(false);
                      loadWorlds();
                      setActiveWorldId(res.id);
                      onNotify('已创建作品世界观');
                    } catch (e: any) {
                      onNotify(`创建失败: ${e.message}`);
                    }
                  }}
                >
                  创建并进入编辑
                </button>
              </div>
            </div>
          )}

          {worlds.length === 0 ? (
            <div className="section-box" style={{ textAlign: 'center', padding: 40, color: 'var(--text-dim)' }}>
              暂未创建作品世界观。点击右上角「新建作品世界观」，即可把同一部作品的角色、时代背景、生活环境与人物关系网组织在一起。
            </div>
          ) : (
            <div className="grid-cards">
              {worlds.map((w) => (
                <div key={w.id} className="card" onClick={() => setActiveWorldId(w.id)} style={{ cursor: 'pointer' }}>
                  <div className="card-body" style={{ gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div className="card-title" style={{ fontSize: 15 }}>{w.name}</div>
                      <button
                        className="icon-btn"
                        style={{ width: 22, height: 22 }}
                        title="删除作品（不删角色与图片）"
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (!window.confirm(`确认删除作品「${w.name}」？（仅移除作品分组与关系，不会删除任何角色或图片）`)) return;
                          await api.deleteWorld(w.id);
                          loadWorlds();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    {w.era && <span className="chip chip-violet" style={{ alignSelf: 'flex-start' }}>{w.era}</span>}
                    {w.environment_desc && (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{w.environment_desc}</div>
                    )}
                    {w.member_previews.length > 0 && (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                        {w.member_previews.map((m) => (
                          <span key={m.character_id} className="chip">#{m.code} {m.name_zh}</span>
                        ))}
                      </div>
                    )}
                    <div className="card-meta" style={{ marginTop: 4 }}>
                      <span>{w.member_count} 位角色 · {w.relation_count} 条关系</span>
                      <span>{w.location_count} 处环境地标</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (() => {
        if (characters.length === 0) {
          return (
            <div className="empty-onboarding">
              <div className="empty-onboarding-icon"><Users size={28} /></div>
              <div className="empty-onboarding-title">还没有角色数据</div>
              <div className="empty-onboarding-desc">
                角色图鉴会自动同步数据目录下 <code>prompts/anime-protagonist-roster.md</code> 与{' '}
                <code>final-protagonist-prompts.md</code> 中的角色设定表。
                你也可以先在素材库整理角色图，或扫描包含角色表的目录。
              </div>
              <div className="empty-onboarding-actions">
                {onGoLibrary && (
                  <button className="btn btn-primary btn-sm" onClick={onGoLibrary}>
                    <ImageIcon size={13} /> 去素材库整理素材
                  </button>
                )}
                {onGoIngest && (
                  <button className="btn btn-sm" onClick={onGoIngest}>
                    <FolderPlus size={13} /> 去扫描 / 添加目录
                  </button>
                )}
              </div>
              <div className="empty-onboarding-hint">
                同步源文件就绪后，点击顶栏刷新按钮即可重新同步角色图鉴。
              </div>
            </div>
          );
        }
        const renderCharCard = (c: CharacterItem) => (
          <div
            key={c.id}
            className="dam-tile"
            role="button"
            tabIndex={0}
            aria-label={`角色 ${c.name_zh}`}
            onClick={() => setSelected(c)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelected(c);
              }
            }}
            style={{ cursor: 'pointer', overflow: 'hidden' }}
          >
            <div className="dam-tile-media">
              {c.canonical_thumb ? (
                <img src={c.canonical_thumb} alt={c.name_zh} loading="lazy" />
              ) : (
                <div style={{ padding: 36, textAlign: 'center', color: 'var(--text-dim)', fontSize: 12 }}>待绑定</div>
              )}
              <div className="thumb-badges">
                <span
                  className="mono"
                  style={{
                    padding: '2px 6px',
                    borderRadius: 6,
                    fontSize: 10.5,
                    fontWeight: 600,
                    background: 'rgba(10,12,18,0.72)',
                    color: '#67e8f9',
                    backdropFilter: 'blur(4px)',
                  }}
                >
                  #{c.code}
                </span>
              </div>
            </div>
            <div
              style={{
                padding: '8px 10px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {c.name_zh}
              </span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-dim)', flexShrink: 0 }}>
                {c.total_assets} 图
              </span>
            </div>
          </div>
        );

        if (layoutMode === 'masonry') {
          const cols: CharacterItem[][] = Array.from({ length: colCount }, () => []);
          characters.forEach((c, i) => cols[i % colCount].push(c));
          return (
            <div className="dam-masonry">
              {cols.map((col, ci) => (
                <div key={ci} className="dam-masonry-col">
                  {col.map(renderCharCard)}
                </div>
              ))}
            </div>
          );
        }

        return (
          <div
            className="dam-grid"
            style={{
              gridTemplateColumns:
                colCount <= 1 ? '1fr' : `repeat(auto-fill, minmax(${tileSize}px, 1fr))`,
            }}
          >
            {characters.map(renderCharCard)}
          </div>
        );
      })()}
      </div>
      </div>
    </div>
  );
};
