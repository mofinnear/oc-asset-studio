import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Ban,
  Box,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileAudio,
  FileCode,
  FileText,
  FileVideo,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Grid,
  HardDrive,
  Images,
  Inbox,
  Layers,
  LayoutGrid,
  List,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tag,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { api } from '../api';
import { DocumentPreview, isDocumentTextExt } from './DocumentPreview';
import { ExportHandle } from '../dragdrop';
import { ASSET_STATUS_ORDER, statusColor, statusLabel } from '../statusMeta';
import type {
  AiTagSummary,
  AssetDetail,
  AssetItem,
  CharacterItem,
  CollectionItem,
  ExtensionCount,
  PendingDeleteItem,
  SummaryStats,
  TagItem,
  TemplateEntityItem,
  WorkspaceTemplate,
} from '../types';
import {
  BatchRenameModal,
  BRIDGE_COLOR_LABELS,
  colorLabelHex,
  CompareReviewModal,
  ContextMenu,
  ContextMenuItem,
  FolderTransferModal,
  RenameModal,
} from './ContextMenu';
import { ReviewSession } from './ReviewSession';
import { PathSettingsPanel } from './PathSettingsPanel';

interface Props {
  summary: SummaryStats | null;
  characters: CharacterItem[];
  tags: TagItem[];
  aiTags: AiTagSummary[];
  collections: CollectionItem[];
  lang: string;
  isActive?: boolean;
  activeTemplate: WorkspaceTemplate | null;
  templateEntities: TemplateEntityItem[];
  onRefreshEntities: () => void;
  onOpenLineage: (assetId: number, compareId?: number) => void;
  onRefreshAll: () => void;
  onNotify: (msg: string) => void;
  /** 空库引导：跳到扫描打包页添加目录/扫描 */
  onOpenIngest?: () => void;
}

/** 文档等非图片资产没有像素尺寸，改用文件体积展示。 */
function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 非图片资产（文档等）的尺寸列改显示体积。 */
function assetSizeLabel(a: { media_kind: string; width: number; height: number; file_size: number }): string {
  if (a.media_kind === 'image') return `${a.width}×${a.height}`;
  return formatBytes(a.file_size);
}

/** 资产是否能在界面里直接预览正文（docx / rtf / md 等）。 */
function isPreviewableDocument(a: { media_kind: string; filename: string }): boolean {
  if (a.media_kind !== 'document') return false;
  const ext = (a.filename.split('.').pop() || '').toLowerCase();
  return isDocumentTextExt(ext);
}

const PRESET_COLORS = [
  { name: '樱花粉', hex: '#EEA8C5' },
  { name: '海洋蓝', hex: '#38BDF8' },
  { name: '午夜靛', hex: '#312E81' },
  { name: '薄荷青', hex: '#34D399' },
  { name: '日落橘', hex: '#FB923C' },
  { name: '丁香紫', hex: '#A78BFA' },
  { name: '奶油白', hex: '#F4F4F5' },
  { name: '暖琥珀', hex: '#FBBF24' },
  { name: '绯红', hex: '#F43F5E' },
  { name: '深墨黑', hex: '#1E293B' },
];

const TAG_PALETTE = ['#67E8F9', '#A78BFA', '#34D399', '#F472B6', '#FBBF24', '#FB923C', '#38BDF8', '#F87171'];

export const LibraryView: React.FC<Props> = ({
  summary,
  characters,
  tags,
  aiTags,
  collections,
  lang,
  isActive = true,
  activeTemplate,
  templateEntities,
  onRefreshEntities,
  onOpenLineage,
  onRefreshAll,
  onNotify,
  onOpenIngest,
}) => {
  const isAnimeMode = !activeTemplate || activeTemplate.slug === 'anime_oc';
  const workspacePreset = activeTemplate?.slug || 'anime_oc';
  // Collapsible Left & Right Sidebars + Accordion sections
  const [showLeftSidebar, setShowLeftSidebar] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [openSec, setOpenSec] = useState({
    smart: true,
    collections: true,
    colors: false,
    tags: true,
    aiTags: true,
    chars: false,
  });

  // Left sidebar filter state
  const [smartView, setSmartView] = useState<string>('all');
  const [activeCollectionId, setActiveCollectionId] = useState<number | null>(null);
  const [activeCharacterId, setActiveCharacterId] = useState<number | null>(null);
  const [activeEntityId, setActiveEntityId] = useState<number | null>(null);
  const [activeTagId, setActiveTagId] = useState<number | null>(null);
  const [activeAiTag, setActiveAiTag] = useState<string>('');
  const [activeColor, setActiveColor] = useState<string>('');
  const [customFields, setCustomFields] = useState<Record<string, string>>({});
  const [assetEntityIds, setAssetEntityIds] = useState<number[]>([]);
  const [aiTagging, setAiTagging] = useState(false);
  const [editingAiTagId, setEditingAiTagId] = useState<number | null>(null);
  const [editingAiTagName, setEditingAiTagName] = useState('');

  // Pending deletes review state
  const [pendingDeletes, setPendingDeletes] = useState<PendingDeleteItem[]>([]);

  // v1.8 逐张审阅面板（业主自己一张张看、一张张标记，程序不替它做取舍）
  const [reviewOpen, setReviewOpen] = useState(false);

  // 支持 URL 深链：?shot_id=S01-03 或 ?project=Moonlit_Cloud_Agency 直接跳入素材库定位
  const [shotFilter, setShotFilter] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('shot_id')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [projectFilter, setProjectFilter] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('project')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [facets, setFacets] = useState<{
    projects: { name: string; count: number }[];
    shots: { shot_id: string; project_name: string; count: number }[];
    canonical_count: number;
    missing_count: number;
  }>({ projects: [], shots: [], canonical_count: 0, missing_count: 0 });

  const refreshFacets = () => {
    api.getAssetFacets().then(setFacets).catch(() => {});
  };
  useEffect(() => {
    refreshFacets();
  }, []);

  // Toolbar & Filter Popover state（同时支持 ?q= 深链，与 director-stage-3d 顶栏直达对齐）
  const [q, setQ] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('q')?.trim() || '';
    } catch {
      return '';
    }
  });
  const [showFilterPopover, setShowFilterPopover] = useState(false);
  const [mediaKind, setMediaKind] = useState('all');
  const [assetType, setAssetType] = useState('all');
  const [engine, setEngine] = useState('all');
  const [aspectRatio, setAspectRatio] = useState('all');
  const [sort, setSort] = useState('default');
  const [collapseStacks, setCollapseStacks] = useState(true);
  // v1.10：扩展名手动勾选 —— 不勾的扩展名隐藏掉（黑名单语义）。
  // 勾选状态记在本机：新冒出来的扩展名默认可见，不会被误伤。
  const [extOptions, setExtOptions] = useState<ExtensionCount[]>([]);
  const [hiddenExts, setHiddenExts] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('studio_hidden_exts');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  // v1.10：路径设置面板
  const [showPathSettings, setShowPathSettings] = useState(false);
  // v1.14：正在按磁盘真实情况对账（隐藏已经被删掉的素材）
  const [reconciling, setReconciling] = useState(false);
  const [layoutMode, setLayoutMode] = useState<'masonry' | 'grid' | 'filmstrip' | 'list'>('masonry');
  const [tileSize, setTileSize] = useState(230);
  // v1.13：缩放滑块只在瀑布流 / 规整网格下有意义；胶片条与详细列表模式下隐藏但保留占位，
  // 让工具栏右组宽度与视图模式解耦（见下方 T 按钮 / 滑块的常驻占位说明）
  const zoomApplicable = layoutMode === 'masonry' || layoutMode === 'grid';
  // 瀑布流 / 网格的卡片文字（文件名 + 比例 + 尺寸）：默认隐藏，工具栏可一键切换，选择记在本机
  const [showTileCaption, setShowTileCaption] = useState<boolean>(
    () => localStorage.getItem('studio_tile_caption') === '1'
  );
  useEffect(() => {
    localStorage.setItem('studio_tile_caption', showTileCaption ? '1' : '0');
  }, [showTileCaption]);
  useEffect(() => {
    localStorage.setItem('studio_hidden_exts', JSON.stringify(hiddenExts));
  }, [hiddenExts]);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);

  // Create tag / collection inline state
  const [creatingCol, setCreatingCol] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(TAG_PALETTE[0]);

  // Assets & selection state (paged infinite scroll for huge libraries)
  const [items, setItems] = useState<AssetItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [checkedIds, setCheckedIds] = useState<number[]>([]);
  const [detail, setDetail] = useState<AssetDetail | null>(null);

  // ---- 删除后不整表重排：本地移除 + 稳定瀑布流列分配 ----
  // 每个素材 id 固定分配到某一列（masonryAssignRef），删除时只有该列向上补位，其余列一格不动。
  const masonryAssignRef = useRef<Map<number, number>>(new Map());
  const masonryColsRef = useRef(0);
  const canvasRef = useRef<HTMLDivElement>(null);
  const savedScrollTopRef = useRef(0);
  const [canvasWidth, setCanvasWidth] = useState(0);

  useEffect(() => {
    if (!isActive) return;
    const saved = savedScrollTopRef.current;
    if (saved <= 0) return;
    const raf = requestAnimationFrame(() => {
      if (canvasRef.current) canvasRef.current.scrollTop = saved;
    });
    return () => cancelAnimationFrame(raf);
  }, [isActive]);
  // 本地列表的同步镜像：删除后要按原顺序重建列表，不能依赖异步的 setState updater
  const itemsRef = useRef<AssetItem[]>([]);
  const setItemsSafe = (next: AssetItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };
  // 待对账的删除现场：删除前的列表快照 + 被删项的原始位置/堆叠键/原列
  const pendingRemovalRef = useRef<{
    ids: number[];
    preList: AssetItem[];
    info: Map<number, { index: number; stackKey: string; col?: number }>;
  } | null>(null);
  // 服务端已消费的行数（折叠后的行），作为无限滚动的追加游标
  const loadedServerCountRef = useRef(0);
  // 服务端最新总数（镜像），尾部锚定时用来算探测窗口
  const totalRef = useRef(0);
  // 是否已经取到服务端尾部：没有更多行时立刻停止请求，避免原地空转
  const [exhausted, setExhausted] = useState(false);

  // Inspector editing state
  const [tagInput, setTagInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [newPrompt, setNewPrompt] = useState('');

  // Quick Look Lightbox + Loupe Zoom
  const [lightboxId, setLightboxId] = useState<number | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState<number>(1);
  const searchRef = useRef<HTMLInputElement>(null);

  // Adobe Bridge-style Color Label filter, Context Menu & File Action Modals
  const [activeColorLabel, setActiveColorLabel] = useState<string>('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; asset: AssetItem } | null>(null);
  const [renameTarget, setRenameTarget] = useState<AssetItem | null>(null);
  const [batchRenameAssets, setBatchRenameAssets] = useState<AssetItem[] | null>(null);
  const [compareAssets, setCompareAssets] = useState<AssetItem[] | null>(null);
  const [transferModal, setTransferModal] = useState<{ mode: 'move' | 'copy'; assets: AssetItem[] } | null>(null);
  const [quickDirs, setQuickDirs] = useState<{ label: string; path: string }[]>([]);

  useEffect(() => {
    Promise.all([api.getFsRoots().catch(() => []), api.getScanRoots().catch(() => [])]).then(
      ([roots, scans]) => {
        const seen = new Set<string>();
        const merged: { label: string; path: string }[] = [];
        for (const s of scans) {
          if (!seen.has(s.path)) {
            seen.add(s.path);
            merged.push({ label: s.label || s.path.split('/').pop() || s.path, path: s.path });
          }
        }
        for (const r of roots) {
          if (!seen.has(r.path)) {
            seen.add(r.path);
            merged.push({ label: r.name, path: r.path });
          }
        }
        setQuickDirs(merged);
      }
    );
  }, []);

  const activeFilterCount =
    (mediaKind !== 'all' ? 1 : 0) +
    (assetType !== 'all' ? 1 : 0) +
    (engine !== 'all' ? 1 : 0) +
    (aspectRatio !== 'all' ? 1 : 0) +
    (shotFilter.trim() !== '' ? 1 : 0) +
    (projectFilter.trim() !== '' ? 1 : 0) +
    (sort !== 'default' ? 1 : 0) +
    (hiddenExts.length > 0 ? 1 : 0);

  // v1.10：拉扩展名清单（带各扩展名的素材条数），供筛选弹层里的勾选行显示
  const loadExtOptions = useCallback(async () => {
    try {
      const res = await api.getAssetExtensions();
      setExtOptions(res.items || []);
    } catch {
      // 后端还没升级到这个接口时静默跳过，不打断浏览
    }
  }, []);

  useEffect(() => {
    loadExtOptions();
  }, [loadExtOptions]);

  // 切换某个扩展名的显示/隐藏（黑名单：不勾 = 隐藏）
  const toggleExt = (ext: string) => {
    setHiddenExts((prev) => (prev.includes(ext) ? prev.filter((x) => x !== ext) : [...prev, ext]));
  };

  const selectSmartView = (sv: string) => {
    setSmartView(sv);
    setActiveCollectionId(null);
    setActiveCharacterId(null);
    setActiveEntityId(null);
    setActiveTagId(null);
    setActiveAiTag('');
    if (sv === 'pending_deletes' || sv === 'rejected') {
      // 「已标废弃」视图需要待删除清单来去重、并标出哪些已经移入待删除区
      loadPendingDeletes();
    }
  };

  useEffect(() => {
    setActiveEntityId(null);
    setActiveCharacterId(null);
    if (activeTemplate?.default_view && ['masonry', 'grid', 'filmstrip', 'list'].includes(activeTemplate.default_view)) {
      setLayoutMode(activeTemplate.default_view as 'masonry' | 'grid' | 'filmstrip' | 'list');
    }
  }, [activeTemplate?.slug]);

  useEffect(() => {
    if (!activeId || !activeTemplate) {
      setCustomFields({});
      setAssetEntityIds([]);
      return;
    }
    api
      .getAssetCustomFields(activeId, activeTemplate.slug)
      .then((res) => {
        setCustomFields(res.fields || {});
        setAssetEntityIds(res.entity_ids || []);
      })
      .catch(() => {});
  }, [activeId, activeTemplate?.slug]);

  const loadPendingDeletes = async () => {
    try {
      const list = await api.getPendingDeletes();
      setPendingDeletes(list);
    } catch (e: any) {
      onNotify(`读取待删除列表失败: ${e.message}`);
    }
  };

  // 统一的素材查询参数（列表加载与删除后对账共用，保证口径一致）
  const buildAssetQuery = (limit: number, offset: number) => ({
    q,
    smart_view: smartView !== 'all' ? smartView : undefined,
    collection_id: activeCollectionId ?? undefined,
    character_id: activeCharacterId ?? undefined,
    entity_id: activeEntityId ?? undefined,
    tag_id: activeTagId ?? undefined,
    ai_tag: activeAiTag || undefined,
    color: activeColor || undefined,
    color_label: activeColorLabel || undefined,
    media_kind: mediaKind,
    asset_type: assetType,
    engine,
    aspect_ratio: aspectRatio,
    shot_id: shotFilter || undefined,
    project_name: projectFilter || undefined,
    missing_only: smartView === 'missing' ? true : undefined,
    sort,
    collapse_stacks: collapseStacks,
    // v1.10：把「不勾选」的扩展名黑名单交给服务端过滤（分页与总数一起算）
    ext_exclude: hiddenExts.length > 0 ? hiddenExts.join(',') : undefined,
    limit,
    offset,
  });

  const assetsSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const loadAssets = async (append = false) => {
    if (smartView === 'pending_deletes') return;
    const seq = ++assetsSeqRef.current;
    if (append) setLoadingMore(true);
    else setLoading(true);
    // 追加游标用「服务端已消费的行数」，而不是本地 items.length：
    // 删除后本地可能少了一行（或多了一个顶替版本），两者会错位导致重复或漏项。
    const nextOffset = append ? loadedServerCountRef.current : 0;
    try {
      const res = await api.getAssets(buildAssetQuery(100, nextOffset));
      if (seq !== assetsSeqRef.current) return;
      if (append) {
        // 删除会让服务端行序整体位移，去重避免同一张图出现两次
        const seen = new Set(itemsRef.current.map((i) => i.id));
        const fresh = res.items.filter((i) => !seen.has(i.id));
        if (fresh.length > 0) {
          setItemsSafe([...itemsRef.current, ...fresh]);
          loadedServerCountRef.current = nextOffset + res.items.length;
          setExhausted(false);
        } else if (res.items.length > 0) {
          // 这一页全是已加载过的行（行序漂移导致游标偏到已加载区），
          // 游标照旧前进，下一页才会命中真正没加载过的行
          loadedServerCountRef.current = nextOffset + res.items.length;
        } else {
          // 服务端已经没有更多行：标记到底，停止继续请求，避免无限空转
          setExhausted(true);
        }
      } else {
        setItemsSafe(res.items);
        loadedServerCountRef.current = res.items.length;
        setExhausted(res.items.length >= res.total);
      }
      totalRef.current = res.total;
      setTotal(res.total);
    } catch (e: any) {
      if (seq === assetsSeqRef.current) onNotify(`加载素材失败: ${e.message}`);
    } finally {
      if (seq === assetsSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  // v1.6：从访达拖入导入后，广播事件让本视图重新拉取列表
  const loadAssetsRef = useRef(loadAssets);
  loadAssetsRef.current = loadAssets;
  useEffect(() => {
    const onAssetsChanged = () => {
      loadAssetsRef.current();
    };
    window.addEventListener('studio:assets-changed', onAssetsChanged);
    return () => window.removeEventListener('studio:assets-changed', onAssetsChanged);
  }, []);

  // v1.14：按磁盘上的真实情况对账 —— 磁盘上已经删掉的素材，从库里隐藏掉。
  // 不会删除任何文件：只是不再显示；文件放回并重新扫描后会自动回来。
  const handleReconcile = useCallback(async () => {
    if (reconciling) return;
    setReconciling(true);
    try {
      const report = await api.reconcileAssets();
      onNotify(report.message);
      onRefreshAll();
      await loadAssetsRef.current?.();
    } catch (e: any) {
      // 对账读的是外接盘上的真实文件：如果 macOS 还没给这个 app「可移动卷」权限，
      // 读盘会被系统挡住，表现为超时或无法访问 —— 直接把该怎么点告诉业主。
      onNotify(
        `核对磁盘失败：${e?.message || String(e)}。若提示超时或无法访问磁盘，` +
          `请到「系统设置 → 隐私与安全性 → 可移动卷」里允许 OC Asset Studio 后重试`,
      );
    } finally {
      setReconciling(false);
    }
  }, [reconciling, onNotify, onRefreshAll]);

  // 删除后：立刻把已删项从本地列表移除（不整表重取、不清空已加载分页、不重置滚动位置）
  const applyLocalRemoval = (ids: number[]) => {
    const idSet = new Set(ids);
    const preList = itemsRef.current;
    const info = new Map<number, { index: number; stackKey: string; col?: number }>();
    preList.forEach((it, index) => {
      if (!idSet.has(it.id)) return;
      info.set(it.id, {
        index,
        stackKey: it.stack_key || '',
        col: masonryAssignRef.current.get(it.id),
      });
    });
    // 服务端折叠后的行数变化：整个堆叠被删光才会少一行；只删一个版本则该堆叠仍在（由顶替版本补位）
    const affectedStacks = new Map<string, { total: number; removed: number }>();
    let rowsRemoved = 0;
    preList.forEach((it) => {
      if (!idSet.has(it.id)) return;
      if (!collapseStacks) {
        rowsRemoved += 1;
        return;
      }
      const key = it.stack_key || `__solo_${it.id}`;
      const rec = affectedStacks.get(key) ?? { total: it.stack_count || 1, removed: 0 };
      rec.removed += 1;
      affectedStacks.set(key, rec);
    });
    affectedStacks.forEach((rec) => {
      if (rec.removed >= rec.total) rowsRemoved += 1;
    });
    loadedServerCountRef.current = Math.max(0, loadedServerCountRef.current - rowsRemoved);
    setItemsSafe(preList.filter((i) => !idSet.has(i.id)));
    setCheckedIds((prev) => prev.filter((id) => !idSet.has(id)));
    if (activeId !== null && idSet.has(activeId)) {
      setActiveId(null);
      setDetail(null);
    }
    if (lightboxId !== null && idSet.has(lightboxId)) {
      setLightboxId(null);
    }
    idSet.forEach((id) => masonryAssignRef.current.delete(id));
    pendingRemovalRef.current = { ids, preList, info };
  };

  // 尾部锚定：服务端行序会被新入库素材顶动（offset 分页的固有漂移），
  // 只按计数扣减游标会错位，越界后一直取不到新行。这里直接向服务端尾部要一段数据，
  // 找到「本地最后一项」在服务端当前行序里的真实位置，把追加游标校准到它的下一行。
  const reanchorCursor = async (list: AssetItem[], totalNow: number) => {
    const last = list[list.length - 1];
    if (!last) {
      loadedServerCountRef.current = 0;
      return;
    }
    const probeLimit = Math.min(500, Math.max(1, totalNow));
    const probeOffset = Math.max(0, totalNow - probeLimit);
    try {
      const res = await api.getAssets(buildAssetQuery(probeLimit, probeOffset));
      const j = res.items.findIndex((i) => i.id === last.id);
      if (j >= 0) {
        loadedServerCountRef.current = probeOffset + j + 1;
        setExhausted(loadedServerCountRef.current >= res.total);
        return;
      }
      // 尾部窗口里没有它（本地只加载了很短一段）：退回在原游标附近再找一次
      const nearOffset = Math.max(0, loadedServerCountRef.current - 40);
      const res2 = await api.getAssets(buildAssetQuery(80, nearOffset));
      const k = res2.items.findIndex((i) => i.id === last.id);
      if (k >= 0) loadedServerCountRef.current = nearOffset + k + 1;
    } catch {
      // 锚定失败则保留原计数（applyLocalRemoval 已按删除行数扣减过）
    }
  };

  // 删除后静默对账：只补 total 与「同一堆叠被顶替上来的版本」，
  // 不整表替换 items（否则会把已加载的分页砍回第一页并让整屏重新排布）。
  const reconcileAfterDelete = async () => {
    const ctx = pendingRemovalRef.current;
    if (!ctx) return;
    pendingRemovalRef.current = null;
    const { ids, preList, info } = ctx;
    const idSet = new Set(ids);
    const indices = [...info.values()].map((v) => v.index);
    const minIdx = indices.length ? Math.min(...indices) : 0;
    const offset = Math.max(0, minIdx - 10);
    try {
      const res = await api.getAssets(buildAssetQuery(60, offset));
      totalRef.current = res.total;
      setTotal(res.total);
      // 「同一堆叠被顶替上来的新版本」：本地没有、服务端有、堆叠键一致
      const preIds = new Set(preList.map((i) => i.id));
      const repByStack = new Map<string, AssetItem>();
      for (const s of res.items) {
        if (!preIds.has(s.id) && s.stack_key && !repByStack.has(s.stack_key)) {
          repByStack.set(s.stack_key, s);
        }
      }
      // 按删除前的列表顺序重建：被删项的位置由顶替版本占据（沿用原列），
      // 整堆删光则该行直接消失；其余卡片顺序与所在列都不变。
      const usedStacks = new Set<string>();
      const nextList: AssetItem[] = [];
      preList.forEach((it) => {
        if (!idSet.has(it.id)) {
          nextList.push(it);
          return;
        }
        const meta = info.get(it.id);
        if (!meta) return;
        const rep =
          meta.stackKey && !usedStacks.has(meta.stackKey)
            ? repByStack.get(meta.stackKey)
            : undefined;
        if (!rep) return;
        usedStacks.add(meta.stackKey);
        nextList.push(rep);
        if (meta.col !== undefined) masonryAssignRef.current.set(rep.id, meta.col);
      });
      setItemsSafe(nextList);
      await reanchorCursor(nextList, res.total);
    } catch {
      // 对账失败不影响已经完成的本地移除
    }
  };

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || items.length >= total || loading || loadingMore) return;
    // 已经取到服务端尾部就不再请求，否则会反复取空页
    if (exhausted) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadAssets(true);
        }
      },
      { rootMargin: '320px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [items.length, total, loading, loadingMore, exhausted]);

  useEffect(() => {
    if (smartView === 'pending_deletes') {
      loadPendingDeletes();
      return;
    }
    if (smartView === 'rejected') {
      // 「已标废弃」视图仍要正常出图，但额外需要待删除清单做去重与状态标记
      loadPendingDeletes();
    }
    // 过滤/排序条件变化后，旧的列分配不再适用，清空后按新结果重新分配
    masonryAssignRef.current.clear();
    pendingRemovalRef.current = null;
    setExhausted(false);
    const t = setTimeout(loadAssets, 120);
    return () => clearTimeout(t);
  }, [
    q,
    smartView,
    activeCollectionId,
    activeCharacterId,
    activeEntityId,
    activeTagId,
    activeAiTag,
    activeColor,
    activeColorLabel,
    mediaKind,
    assetType,
    engine,
    aspectRatio,
    shotFilter,
    projectFilter,
    sort,
    collapseStacks,
    hiddenExts.join(','),
  ]);

  const loadDetail = async (id: number) => {
    const seq = ++detailSeqRef.current;
    setActiveId(id);
    try {
      const d = await api.getAssetDetail(id);
      if (seq !== detailSeqRef.current) return;
      setDetail(d);
      setNoteInput(d.asset.iteration_note || '');
    } catch (e: any) {
      if (seq === detailSeqRef.current) onNotify(`读取详情失败: ${e.message}`);
    }
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 非当前活跃页签，或任意全屏/操作弹窗或右键菜单打开时，素材库全局快捷键整体让位
      if (!isActive || reviewOpen || showPathSettings || compareAssets || renameTarget || batchRenameAssets || transferModal || ctxMenu) {
        return;
      }
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el?.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (inInput) return;

      if (e.key === 'Escape') {
        if (lightboxId !== null) setLightboxId(null);
        else if (showFilterPopover) setShowFilterPopover(false);
        else if (checkedIds.length > 0) setCheckedIds([]);
        return;
      }

      if ((activeId || checkedIds.length > 0) && (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)))) {
        e.preventDefault();
        const ids = checkedIds.length > 0 ? checkedIds : activeId ? [activeId] : [];
        if (ids.length > 0 && window.confirm(`确认将选中的 ${ids.length} 个文件安全移入回收站（待删除区）？\n（不会直接真删除，可在待删区一键还原）`)) {
          api
            .stagePendingDelete(ids, '快捷键移入待删除区', 'user')
            .then(() => {
              setCheckedIds([]);
              applyLocalRemoval(ids);
              void reconcileAfterDelete();
              onRefreshAll();
              onNotify(`已将 ${ids.length} 个文件安全移入待删除区`);
            })
            .catch((err: any) => onNotify(`移入待删除区失败: ${err?.message || err}`));
        }
        return;
      }

      // 以下均为无修饰键单键快捷键，若按下 Cmd/Ctrl/Alt 则不拦截（避免 Cmd+F / Cmd+1 / Cmd+0 误改资产）
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.code === 'Space' && activeId) {
        e.preventDefault();
        setLightboxId((cur) => (cur === activeId ? null : activeId));
        return;
      }

      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && items.length > 0) {
        const curId = lightboxId ?? activeId;
        const idx = items.findIndex((x) => x.id === curId);
        if (idx >= 0) {
          e.preventDefault();
          const nextIdx =
            e.key === 'ArrowRight'
              ? Math.min(items.length - 1, idx + 1)
              : Math.max(0, idx - 1);
          const nextId = items[nextIdx].id;
          loadDetail(nextId);
          if (lightboxId !== null) setLightboxId(nextId);
        }
        return;
      }

      if (activeId && ['1', '2', '3', '4', '5'].includes(e.key)) {
        const rating = Number(e.key);
        api
          .updateAsset(activeId, { rating })
          .then((d) => {
            setDetail(d);
            loadAssets();
            onNotify(`已评 ${rating} ★`);
          })
          .catch((err: any) => onNotify(`打星失败: ${err?.message || err}`));
        return;
      }

      if (activeId && ['6', '7', '8', '9', '0'].includes(e.key)) {
        const map: Record<string, { key: string; label: string }> = {
          '6': { key: 'red', label: '红色 · 需修改' },
          '7': { key: 'yellow', label: '黄色 · 待定' },
          '8': { key: 'green', label: '绿色 · 已通过' },
          '9': { key: 'blue', label: '蓝色 · 复核' },
          '0': { key: '', label: '已清除颜色标签' },
        };
        const chosen = map[e.key];
        api
          .updateAsset(activeId, { color_label: chosen.key })
          .then((d) => {
            setDetail(d);
            loadAssets();
            onNotify(chosen.key ? `已标色：${chosen.label}` : chosen.label);
          })
          .catch((err: any) => onNotify(`标色失败: ${err?.message || err}`));
        return;
      }

      if (activeId && e.key.toLowerCase() === 'f') {
        const nextStatus = detail?.asset.status === 'final' ? 'draft' : 'final';
        api
          .updateAsset(activeId, { status: nextStatus })
          .then((d) => {
            setDetail(d);
            loadAssets();
            onRefreshAll();
            onNotify(nextStatus === 'final' ? '已标记为精选定稿 ★' : '已取消定稿标记');
          })
          .catch((err: any) => onNotify(`切换定稿失败: ${err?.message || err}`));
        return;
      }

      if (lightboxId !== null && e.key.toLowerCase() === 'x') {
        const target = items.find((i) => i.id === lightboxId) || detail?.asset;
        if (!target) return;
        e.preventDefault();
        api
          .updateAsset(target.id, { status: 'rejected', reviewed: 1 })
          .then((d) => {
            setDetail(d);
            loadAssets();
            onRefreshAll();
            onNotify('已标为废弃（文件未删除）');
          })
          .catch((err: any) => onNotify(`标记废弃失败: ${err?.message || err}`));
        return;
      }

      if (activeId && e.key === 'F2') {
        e.preventDefault();
        const target = items.find((i) => i.id === activeId) || detail?.asset;
        if (target) setRenameTarget(target);
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, activeId, lightboxId, items, checkedIds, detail, showFilterPopover, reviewOpen, showPathSettings, compareAssets, renameTarget, batchRenameAssets, transferModal, ctxMenu]);

  const handleAssetContextMenu = (a: AssetItem, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!checkedIds.includes(a.id)) {
      loadDetail(a.id);
    }
    setCtxMenu({ x: e.clientX, y: e.clientY, asset: a });
  };

  const buildLibraryContextMenu = (
    asset: AssetItem
  ): {
    header: string;
    items: ContextMenuItem[];
    ratingBar: { current: number; onRate: (r: number) => void };
    colorLabelBar: { current: string; onSelect: (label: string) => void };
  } => {
    const targetAssets =
      checkedIds.length > 1 && checkedIds.includes(asset.id)
        ? items.filter((it) => checkedIds.includes(it.id))
        : [asset];
    const targetIds = targetAssets.map((x) => x.id);
    const isMulti = targetAssets.length > 1;
    const header = isMulti ? `已选中 ${targetAssets.length} 个文件` : asset.filename;

    const menuItems: ContextMenuItem[] = [
      {
        id: 'preview',
        label: '快速预览大图',
        icon: '🔍',
        shortcut: 'Space',
        disabled: isMulti,
        onClick: () => {
          loadDetail(asset.id);
          setLightboxId(asset.id);
        },
      },
      {
        id: 'open-os',
        label: '用系统默认应用打开',
        icon: '↗',
        disabled: isMulti,
        onClick: async () => {
          try {
            await api.openFsFile(asset.primary_path);
          } catch (err) {
            onNotify(`打开失败: ${err}`);
          }
        },
      },
      {
        id: 'reveal',
        label: '在访达 / 资源管理器中显示',
        icon: '📂',
        disabled: isMulti,
        onClick: async () => {
          try {
            await api.revealInFinder(asset.id);
          } catch (err) {
            onNotify(`定位失败: ${err}`);
          }
        },
      },
      {
        id: 'rename',
        label: isMulti ? `批量重命名 (${targetAssets.length} 项)…` : '重命名…',
        icon: '✏️',
        shortcut: isMulti ? '' : 'F2',
        dividerBefore: true,
        onClick: () => (isMulti ? setBatchRenameAssets(targetAssets) : setRenameTarget(asset)),
      },
      ...(targetAssets.length >= 2 && targetAssets.length <= 4
        ? [
            {
              id: 'compare-review',
              label: `审片并排对比 (${targetAssets.length} 张)`,
              icon: '⚖️',
              onClick: () => setCompareAssets(targetAssets),
            },
          ]
        : []),
      {
        id: 'duplicate',
        label: '创建副本',
        icon: '📄',
        disabled: isMulti,
        onClick: async () => {
          try {
            const res = await api.duplicateFs(asset.primary_path);
            loadAssets();
            onRefreshAll();
            onNotify(`已创建副本：${res.new_name}`);
          } catch (err) {
            onNotify(`创建副本失败: ${err}`);
          }
        },
      },
      {
        id: 'move',
        label: isMulti ? `移动 ${targetAssets.length} 项到文件夹…` : '移动到文件夹…',
        icon: '📦',
        onClick: () => setTransferModal({ mode: 'move', assets: targetAssets }),
      },
      {
        id: 'copy',
        label: isMulti ? `复制 ${targetAssets.length} 项到文件夹…` : '复制到文件夹…',
        icon: '📋',
        onClick: () => setTransferModal({ mode: 'copy', assets: targetAssets }),
      },
      {
        id: 'copy-path',
        label: '复制文件路径',
        icon: '🔗',
        onClick: () => {
          const text = targetAssets.map((x) => x.primary_path).join('\n');
          navigator.clipboard?.writeText(text);
          onNotify(isMulti ? `已复制 ${targetAssets.length} 条路径` : '已复制文件绝对路径');
        },
      },
      {
        id: 'toggle-final',
        label: asset.status === 'final' ? '取消精选定稿标记' : '标记为精选定稿 ★',
        icon: '⭐',
        shortcut: 'F',
        dividerBefore: true,
        onClick: async () => {
          const nextStatus = asset.status === 'final' ? 'draft' : 'final';
          try {
            if (isMulti) {
              await api.batchUpdateAssets({ asset_ids: targetIds, status: nextStatus });
            } else {
              const d = await api.updateAsset(asset.id, { status: nextStatus });
              setDetail(d);
            }
            loadAssets();
            onRefreshAll();
            onNotify(nextStatus === 'final' ? '已标记为精选定稿' : '已取消定稿标记');
          } catch (err) {
            onNotify(`操作失败: ${err}`);
          }
        },
      },
      {
        id: 'ai-tag',
        label: isMulti ? `AI 识图打标 (${targetIds.length} 项)` : 'AI 识图自动打标',
        icon: '✨',
        onClick: async () => {
          try {
            onNotify(`正在调用多模态 AI 识图（${targetIds.length} 项）…`);
            if (isMulti) {
              const res = await api.batchAiTag(targetIds, lang, activeTemplate?.slug);
              onNotify(`批量 AI 识图完成：成功 ${res.tagged}/${targetIds.length}`);
            } else {
              const res = await api.triggerAiTag(asset.id, { lang, workspace_preset: activeTemplate?.slug });
              onNotify(`AI 识别出 ${res.tags.length} 个画面元素标签`);
              if (activeId === asset.id) loadDetail(asset.id);
            }
            loadAssets();
            onRefreshAll();
          } catch (err) {
            onNotify(`AI 识图失败: ${err}`);
          }
        },
      },
      {
        id: 'add-collection',
        label: '加入收藏夹',
        icon: '🗂️',
        submenu: collections.map((c) => ({
          id: `col-${c.id}`,
          label: c.name,
          color: c.color,
          onClick: async () => {
            try {
              await api.updateCollectionAssets(c.id, targetIds, 'add');
              onRefreshAll();
              onNotify(`已加入收藏夹「${c.name}」`);
            } catch (err) {
              onNotify(`加入收藏夹失败: ${err}`);
            }
          },
        })),
      },
      {
        id: 'safe-delete',
        label: isMulti ? `移入待删除区 (${targetIds.length} 项)` : '移入待删除区（安全删除）',
        icon: '🗑️',
        shortcut: '⌘⌫',
        danger: true,
        dividerBefore: true,
        onClick: async () => {
          if (
            !window.confirm(
              `确认将 ${isMulti ? `选中的 ${targetIds.length} 个文件` : `「${asset.filename}」`} 安全移入待删除区（99_待删除）？\n（不会真删除，随时可一键还原）`
            )
          ) {
            return;
          }
          try {
            await api.stagePendingDelete(targetIds, '右键菜单移入待删除区', 'user');
            setCheckedIds((prev) => prev.filter((id) => !targetIds.includes(id)));
            if (activeId && targetIds.includes(activeId)) {
              setActiveId(null);
              setDetail(null);
            }
            applyLocalRemoval(targetIds);
            void reconcileAfterDelete();
            onRefreshAll();
            onNotify(`已安全移入待删除区（${targetIds.length} 项）`);
          } catch (err) {
            onNotify(`移入待删除区失败: ${err}`);
          }
        },
      },
    ];

    return {
      header,
      items: menuItems,
      ratingBar: {
        current: asset.rating,
        onRate: async (rating) => {
          try {
            if (isMulti) {
              await api.batchUpdateAssets({ asset_ids: targetIds, rating });
            } else {
              const d = await api.updateAsset(asset.id, { rating });
              if (activeId === asset.id) setDetail(d);
            }
            loadAssets();
            onNotify(rating === 0 ? '已清除评分' : `已评 ${rating} ★`);
          } catch (err) {
            onNotify(`评分失败: ${err}`);
          }
        },
      },
      colorLabelBar: {
        current: asset.color_label || '',
        onSelect: async (color_label) => {
          try {
            if (isMulti) {
              await api.batchUpdateAssets({ asset_ids: targetIds, color_label });
            } else {
              const d = await api.updateAsset(asset.id, { color_label });
              if (activeId === asset.id) setDetail(d);
            }
            loadAssets();
            onNotify(color_label ? '已更新颜色标签' : '已清除颜色标签');
          } catch (err) {
            onNotify(`标色失败: ${err}`);
          }
        },
      },
    };
  };

  const toggleCheck = (id: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleTileClick = (item: AssetItem, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      setCheckedIds((prev) => {
        // Finder/Bridge/Eagle muscle memory: if user focused item A then ⌘+clicks item B, include A automatically
        const seed = prev.length === 0 && activeId && activeId !== item.id ? [activeId] : prev;
        return seed.includes(item.id) ? seed.filter((x) => x !== item.id) : [...seed, item.id];
      });
      return;
    }
    if (e.shiftKey && activeId) {
      const i1 = items.findIndex((x) => x.id === activeId);
      const i2 = items.findIndex((x) => x.id === item.id);
      if (i1 >= 0 && i2 >= 0) {
        const [s, en] = i1 < i2 ? [i1, i2] : [i2, i1];
        setCheckedIds(items.slice(s, en + 1).map((x) => x.id));
        return;
      }
    }
    if (checkedIds.length > 0) {
      setCheckedIds([]);
    }
    loadDetail(item.id);
  };

  const handleCreateCollection = async () => {
    if (!newColName.trim()) return;
    try {
      await api.createCollection(newColName.trim(), '', TAG_PALETTE[collections.length % TAG_PALETTE.length]);
      setNewColName('');
      setCreatingCol(false);
      onRefreshAll();
      onNotify('已新建合集');
    } catch (e: any) {
      onNotify(`创建合集失败: ${e.message}`);
    }
  };

  const handleDeleteCollection = async (c: CollectionItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`仅移除虚拟合集「${c.name}」（不会影响原图文件），确认？`)) return;
    await api.deleteCollection(c.id);
    if (activeCollectionId === c.id) setActiveCollectionId(null);
    onRefreshAll();
    onNotify(`已删除合集「${c.name}」`);
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;
    try {
      await api.createTag(newTagName.trim(), newTagColor, '自定义');
      setNewTagName('');
      setCreatingTag(false);
      onRefreshAll();
      onNotify('已新建标签');
    } catch (e: any) {
      onNotify(`创建标签失败: ${e.message}`);
    }
  };

  const handleDeleteTag = async (t: TagItem, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`移除标签「${t.name}」？`)) return;
    await api.deleteTag(t.id);
    if (activeTagId === t.id) setActiveTagId(null);
    onRefreshAll();
    loadAssets();
    onNotify(`已删除标签「${t.name}」`);
  };

  const handleAttachTagByName = async (name: string) => {
    if (!detail || !name.trim()) return;
    const clean = name.trim();
    let target = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (!target) {
      const created = await api.createTag(clean, TAG_PALETTE[tags.length % TAG_PALETTE.length], '自定义');
      target = { id: created.id, name: created.name, color: TAG_PALETTE[tags.length % TAG_PALETTE.length], group_name: '自定义', asset_count: 0 };
    }
    const curIds = detail.asset.tags.map((t) => t.id);
    if (!curIds.includes(target.id)) {
      const d = await api.updateAsset(detail.asset.id, { tag_ids: [...curIds, target.id] });
      setDetail(d);
      loadAssets();
      onRefreshAll();
    }
    setTagInput('');
  };

  const handleRemoveTagFromDetail = async (tagId: number) => {
    if (!detail) return;
    const nextIds = detail.asset.tags.map((t) => t.id).filter((id) => id !== tagId);
    const d = await api.updateAsset(detail.asset.id, { tag_ids: nextIds });
    setDetail(d);
    loadAssets();
    onRefreshAll();
  };

  const handleAddCollectionOnDetail = async (colId: number) => {
    if (!detail || detail.asset.collection_ids.includes(colId)) return;
    const d = await api.updateAsset(detail.asset.id, {
      collection_ids: [...detail.asset.collection_ids, colId],
    });
    setDetail(d);
    loadAssets();
    onRefreshAll();
  };

  const handleRemoveCollectionOnDetail = async (colId: number) => {
    if (!detail) return;
    const d = await api.updateAsset(detail.asset.id, {
      collection_ids: detail.asset.collection_ids.filter((id) => id !== colId),
    });
    setDetail(d);
    loadAssets();
    onRefreshAll();
  };

  const handleAddCharOnDetail = async (charId: number) => {
    if (!detail) return;
    const cur = detail.asset.characters.map((c) => c.id);
    if (cur.includes(charId)) return;
    const d = await api.updateAsset(detail.asset.id, { character_ids: [...cur, charId] });
    setDetail(d);
    loadAssets();
    onRefreshAll();
  };

  const handleRemoveCharOnDetail = async (charId: number) => {
    if (!detail) return;
    const next = detail.asset.characters.map((c) => c.id).filter((id) => id !== charId);
    const d = await api.updateAsset(detail.asset.id, { character_ids: next });
    setDetail(d);
    loadAssets();
    onRefreshAll();
  };

  const handleBatchAction = async (payload: Record<string, unknown>, msg: string) => {
    if (checkedIds.length === 0) return;
    try {
      await api.batchUpdateAssets({ asset_ids: checkedIds, ...payload });
      onNotify(`${msg}（${checkedIds.length} 张）`);
      loadAssets();
      onRefreshAll();
      if (activeId && checkedIds.includes(activeId)) loadDetail(activeId);
    } catch (e: any) {
      onNotify(`批量操作失败: ${e.message}`);
    }
  };

  const handleStageDelete = async (ids: number[], label: string) => {
    const reason = window.prompt(
      `将把 ${label} 通过 safe-rm 安全移入 99_待删除/（绝不真删，随时可在左侧「待删除审阅」一键还原）。请输入原因：`,
      '素材库筛选淘汰'
    );
    if (!reason) return;
    try {
      const res = await api.stagePendingDelete(ids, reason, '用户手动');
      setCheckedIds((prev) => prev.filter((x) => !ids.includes(x)));
      if (activeId && ids.includes(activeId)) {
        setDetail(null);
        setActiveId(null);
      }
      applyLocalRemoval(ids);
      void reconcileAfterDelete();
      onRefreshAll();
      onNotify(`已安全移入待删除区（${res.staged_count} 项），可随时一键还原`);
    } catch (e: any) {
      onNotify(`移入待删失败: ${e.message}`);
    }
  };

  // v1.8：把「已标废弃」的素材批量移入 99_待删除区。
  // 复用既有 POST /api/pending-deletes/stage 链路（safe-rm → 99_待删除，可一键还原），不新造删除通道。
  const handleStageRejected = async () => {
    try {
      // 逐张审阅是按版本逐条标记的，所以这里 collapse_stacks=false，把每个版本都取出来；
      // stage 只搬动 primary_path，多副本素材的其余副本仍留在素材库里，需要业主单独处理。
      const ids: number[] = [];
      const PAGE_SIZE = 500;
      let offset = 0;
      for (let guard = 0; guard < 40; guard++) {
        const res = await api.getAssets({
          smart_view: 'rejected',
          collapse_stacks: false,
          limit: PAGE_SIZE,
          offset,
        });
        ids.push(...res.items.map((i) => i.id));
        offset += res.items.length;
        if (res.items.length === 0 || ids.length >= res.total) break;
      }
      // 已经在待删除区（restored=0）的不再重复搬动
      const pendingIds = new Set(pendingDeletes.map((p) => p.asset_id));
      const todo = ids.filter((id) => !pendingIds.has(id));
      const already = ids.length - todo.length;
      if (todo.length === 0) {
        onNotify(
          already > 0
            ? `已标废弃的 ${already} 项都已在待删除区，无需重复操作`
            : '当前没有已标废弃、且尚未移入待删除区的素材'
        );
        return;
      }
      const ok = window.confirm(
        `将把 ${todo.length} 个「已标废弃」的素材通过 safe-rm 安全移入 99_待删除/（绝不真删，可在「待删除审阅」一键还原）。\n` +
          (already > 0 ? `另有 ${already} 项已在待删除区，将自动跳过。\n` : '') +
          '确认继续？'
      );
      if (!ok) return;
      let staged = 0;
      const errors: string[] = [];
      for (let i = 0; i < todo.length; i += 50) {
        const batch = todo.slice(i, i + 50);
        try {
          const res = await api.stagePendingDelete(batch, '素材库批量移入待删除区（已标废弃）', '用户手动');
          staged += res.staged_count || 0;
          if (res.errors?.length) errors.push(...res.errors);
        } catch (e: any) {
          errors.push(e.message);
        }
      }
      await loadPendingDeletes();
      loadAssets();
      onRefreshAll();
      onNotify(
        `已移入待删除区 ${staged} 项${already > 0 ? `（跳过已在待删区的 ${already} 项）` : ''}` +
          (errors.length > 0 ? `；${errors.length} 项失败，首条原因：${errors[0]}` : '')
      );
    } catch (e: any) {
      onNotify(`批量移入待删失败: ${e.message}`);
    }
  };

  const handleRestorePending = async (item: PendingDeleteItem) => {
    try {
      await api.restorePendingDelete(item.id);
      onNotify(`已一键还原：${item.filename}`);
      loadPendingDeletes();
      onRefreshAll();
    } catch (e: any) {
      onNotify(`还原失败: ${e.message}`);
    }
  };

  const handleExportActiveCollection = async () => {
    if (!activeCollectionId) return;
    const col = collections.find((c) => c.id === activeCollectionId);
    const prefix = window.prompt(
      `将合集「${col?.name}」规整导出至 输出/YYYY-MM-DD-合集-.../ 并生成 README 清单（原图保留不动）。\n可选统一命名前缀（留空保留原文件名）：`,
      ''
    );
    if (prefix === null) return;
    try {
      const res = await api.exportCollection(activeCollectionId, col?.name, prefix);
      onNotify(`规整导出完成：${res.exported} 张 → ${res.output_dir}`);
    } catch (e: any) {
      onNotify(`导出失败: ${e.message}`);
    }
  };

  const masonryCols = useMemo(() => {
    const bonus = (!showLeftSidebar ? 1 : 0) + (!showInspector ? 1 : 0);
    if (tileSize >= 310) return Math.min(6, 3 + bonus);
    if (tileSize >= 230) return Math.min(7, 4 + bonus);
    if (tileSize >= 180) return Math.min(8, 5 + bonus);
    return Math.min(9, 6 + bonus);
  }, [tileSize, showLeftSidebar, showInspector]);

  // 画布可用宽度（用于估算卡片高度，让各列高度接近）
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => setCanvasWidth(el.clientWidth);
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layoutMode]);

  // 单列宽度估算：缩略图由后端等比生成（不裁剪），故可用素材元数据宽高比估算卡片高度
  const masonryColWidth = useMemo(() => {
    const gap = 12;
    const avail = canvasWidth > 0 ? canvasWidth - 32 - gap * (masonryCols - 1) : 230 * masonryCols;
    return Math.max(120, avail / masonryCols);
  }, [canvasWidth, masonryCols]);

  // 稳定瀑布流：id → 列号 固定分配。删除一张只会让该列向上补位，其余列一格不动。
  const buildMasonryColumns = (list: AssetItem[], cols: number): AssetItem[][] => {
    const assign = masonryAssignRef.current;
    if (masonryColsRef.current !== cols) {
      assign.clear();
      masonryColsRef.current = cols;
    }
    const columns: AssetItem[][] = Array.from({ length: cols }, () => []);
    const heights: number[] = new Array(cols).fill(0);
    const live = new Set<number>();
    for (const a of list) {
      live.add(a.id);
      let col = assign.get(a.id);
      if (col === undefined || col < 0 || col >= cols) {
        col = 0;
        for (let i = 1; i < cols; i += 1) if (heights[i] < heights[col]) col = i;
        assign.set(a.id, col);
      }
      columns[col].push(a);
      const ratio = a.width > 0 && a.height > 0 ? a.height / a.width : 0.75;
      const mediaH = a.media_kind === 'image' ? masonryColWidth * ratio : 120;
      heights[col] += mediaH + 46;
    }
    assign.forEach((_v, k) => {
      if (!live.has(k)) assign.delete(k);
    });
    return columns;
  };

  const masonryColumns = useMemo(
    () => (layoutMode === 'masonry' ? buildMasonryColumns(items, masonryCols) : []),
    [items, masonryCols, layoutMode, masonryColWidth]
  );

  // v1.6：导出把手的目标路径。语义与瓦片自身的 onDragStart 保持一致：
  // 该资产在当前勾选集合内 → 导出整组勾选；否则只导出它自己。
  const exportPathsFor = (a: AssetItem): string[] => {
    const ids = checkedIds.includes(a.id) ? checkedIds : [a.id];
    const paths: string[] = [];
    for (const id of ids) {
      const item = id === a.id ? a : items.find((i) => i.id === id);
      const p = item?.primary_path;
      if (p && !paths.includes(p)) paths.push(p);
    }
    return paths;
  };

  const exportHandleTitle = (a: AssetItem): string => {
    const n = exportPathsFor(a).length;
    if (n <= 1) return '按住拖到访达，即可把这个文件导出到访达';
    return `按住拖到访达，即可把 ${n} 个已选文件导出到访达`;
  };

  const renderTile = (a: AssetItem) => {
    const isChecked = checkedIds.includes(a.id);
    const isActive = activeId === a.id;
    return (
      <div
        key={a.id}
        draggable
        onDragStart={(e) => {
          const ids = checkedIds.includes(a.id) ? checkedIds : [a.id];
          e.dataTransfer.setData('text/asset-ids', JSON.stringify(ids));
        }}
        className={`dam-tile ${isActive ? 'active' : ''} ${isChecked ? 'checked' : ''}`}
        title={showTileCaption ? undefined : a.filename}
        role="button"
        tabIndex={0}
        aria-label={`素材 ${a.filename}`}
        aria-pressed={isChecked || isActive}
        onClick={(e) => handleTileClick(a, e)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleTileClick(a, e as unknown as React.MouseEvent);
          }
        }}
        onContextMenu={(e) => handleAssetContextMenu(a, e)}
        onDoubleClick={() => {
          loadDetail(a.id);
          setLightboxId(a.id);
        }}
      >
        <div
          className="dam-tile-media"
          style={
            a.media_kind !== 'image' && (!a.thumb_url || a.thumb_url.endsWith('/'))
              ? { height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center' }
              : undefined
          }
        >
          {a.media_kind === 'image' || (a.media_kind !== 'document' && a.thumb_url && !a.thumb_url.endsWith('/')) ? (
            <img src={a.thumb_url} alt={a.filename} loading="lazy" draggable={false} />
          ) : a.media_kind === 'video' ? (
            <FileVideo size={36} color="#a78bfa" />
          ) : a.media_kind === 'audio' ? (
            <div
              style={{
                width: '100%',
                height: '100%',
                padding: '10px 8px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                background: 'linear-gradient(145deg, rgba(16,185,129,0.12), rgba(15,23,42,0.85))',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#34d399', fontSize: 11.5, fontWeight: 600 }}>
                <FileAudio size={20} color="#34d399" />
                <span>
                  {a.asset_type === 'voice'
                    ? '配音 / 声线'
                    : a.asset_type === 'sfx'
                      ? '音效 SFX'
                      : a.asset_type === 'bgm'
                        ? '背景音乐 BGM'
                        : '音频'}
                </span>
              </div>
              <audio
                src={a.raw_url}
                controls
                preload="none"
                style={{ width: '94%', height: 28 }}
              />
            </div>
          ) : a.media_kind === 'vector' ? (
            <FileCode size={36} color="#38bdf8" />
          ) : a.media_kind === 'model3d' ? (
            <Box size={36} color="#f472b6" />
          ) : (
            <FileText size={36} color="#fbbf24" />
          )}
          <div className="dam-tile-check" onClick={(e) => toggleCheck(a.id, e)}>
            {isChecked && <Check size={13} strokeWidth={3} />}
          </div>
          {(a.is_canonical || a.status === 'final' || a.status === 'rejected' || a.stack_count > 1 || a.on_disk === false) && (
            <div className="dam-tile-top-right">
              {a.on_disk === false && (
                <span className="dam-pill rejected" title="文件已缺失或被移动">⚠ 缺失</span>
              )}
              {a.is_canonical ? (
                <span className="dam-pill final" title="唯一真源定稿">★ 真源 V{a.version_num}</span>
              ) : (
                a.status === 'final' && <span className="dam-pill final">定稿</span>
              )}
              {a.status === 'rejected' && <span className="dam-pill rejected">废弃</span>}
              {a.stack_count > 1 && <span className="dam-pill stack">共{a.stack_count}版</span>}
            </div>
          )}
          <ExportHandle paths={exportPathsFor(a)} title={exportHandleTitle(a)} />
        </div>
        {showTileCaption && (
          <div className="dam-tile-footer">
            <div className="dam-tile-name" title={a.filename} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              {colorLabelHex(a.color_label) && (
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: colorLabelHex(a.color_label)!,
                    flexShrink: 0,
                  }}
                />
              )}
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.filename}</span>
            </div>
            <div className="dam-tile-sub">
              <span>
                {[a.characters[0]?.name_zh, a.shot_id, a.project_name].filter(Boolean).join(' · ') || a.aspect_ratio}
              </span>
              <span>{a.rating > 0 ? '★'.repeat(a.rating) : a.width > 0 ? `${a.width}×${a.height}` : a.asset_type}</span>
            </div>
          </div>
        )}
      </div>
    );
  };

  const activeCollection = collections.find((c) => c.id === activeCollectionId) || null;
  const lightboxAsset = lightboxId ? items.find((i) => i.id === lightboxId) || detail?.asset || null : null;

  // v1.8：已经在待删除区里的素材 id（restored=0），用来在「已标废弃」视图里标出「已移入待删除」
  const pendingAssetIds = useMemo(
    () => new Set(pendingDeletes.map((p) => p.asset_id)),
    [pendingDeletes]
  );

  return (
    <div className="dam-layout">
      {/* COLLAPSIBLE LEFT SIDEBAR */}
      {showLeftSidebar && (
        <aside className="dam-sidebar">
          {/* Smart Views */}
          <div className="sidebar-section">
            <button
              className="sidebar-heading-btn"
              onClick={() => setOpenSec((s) => ({ ...s, smart: !s.smart }))}
            >
              <span>智能视图</span>
              {openSec.smart ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {openSec.smart && (
              <>
                <button
                  className={`sidebar-item ${smartView === 'all' && !activeCollectionId && !activeCharacterId && !activeTagId ? 'active' : ''}`}
                  onClick={() => selectSmartView('all')}
                >
                  <span className="sidebar-item-left"><Images size={13} /><span className="sidebar-item-label">全部素材</span></span>
                  <span className="sidebar-count">{summary?.total_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'canonical' ? 'active' : ''}`}
                  onClick={() => selectSmartView('canonical')}
                  title="每个版本组/镜号设正后的唯一真源定稿"
                >
                  <span className="sidebar-item-left"><Star size={13} color="#fbbf24" /><span className="sidebar-item-label">唯一真源定稿</span></span>
                  <span className="sidebar-count">{facets.canonical_count}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'missing' ? 'active' : ''}`}
                  onClick={() => selectSmartView('missing')}
                  title="磁盘上已缺失或被移动的素材（标红预警）"
                >
                  <span className="sidebar-item-left"><span style={{ color: '#f87171', fontSize: 12 }}>⚠</span><span className="sidebar-item-label">缺失 / 已移动</span></span>
                  <span className="sidebar-count" style={facets.missing_count > 0 ? { color: '#f87171' } : undefined}>{facets.missing_count}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'finals' ? 'active' : ''}`}
                  onClick={() => selectSmartView('finals')}
                >
                  <span className="sidebar-item-left"><Sparkles size={13} color="#34d399" /><span className="sidebar-item-label">精选定稿</span></span>
                  <span className="sidebar-count">{summary?.final_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'untagged' ? 'active' : ''}`}
                  onClick={() => selectSmartView('untagged')}
                >
                  <span className="sidebar-item-left"><Tag size={13} color="#fbbf24" /><span className="sidebar-item-label">未打标签</span></span>
                  <span className="sidebar-count">{summary?.untagged_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'top_rated' ? 'active' : ''}`}
                  onClick={() => selectSmartView('top_rated')}
                >
                  <span className="sidebar-item-left"><Star size={13} color="#facc15" /><span className="sidebar-item-label">高分收藏</span></span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'duplicates' ? 'active' : ''}`}
                  onClick={() => selectSmartView('duplicates')}
                >
                  <span className="sidebar-item-left"><Layers size={13} color="#a78bfa" /><span className="sidebar-item-label">重复副本</span></span>
                  <span className="sidebar-count">{summary?.duplicate_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'unreviewed' ? 'active' : ''}`}
                  onClick={() => selectSmartView('unreviewed')}
                  title="尚未做过取舍的素材（业主逐张审阅的对象）"
                >
                  <span className="sidebar-item-left"><Eye size={13} color="#38bdf8" /><span className="sidebar-item-label">未审阅</span></span>
                  <span className="sidebar-count">{summary?.unreviewed_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'reviewed' ? 'active' : ''}`}
                  onClick={() => selectSmartView('reviewed')}
                  title="业主已经判定过取舍的素材"
                >
                  <span className="sidebar-item-left"><Check size={13} color="#34d399" /><span className="sidebar-item-label">已审阅</span></span>
                  <span className="sidebar-count">{summary?.reviewed_assets ?? 0}</span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'rejected' ? 'active' : ''}`}
                  onClick={() => selectSmartView('rejected')}
                  title="已标记为废弃、等待移入待删除区的素材"
                >
                  <span className="sidebar-item-left"><Ban size={13} color="#fb7185" /><span className="sidebar-item-label">已标废弃</span></span>
                  <span className="sidebar-count" style={{ color: (summary?.rejected_assets ?? 0) > 0 ? 'var(--danger)' : undefined }}>
                    {summary?.rejected_assets ?? 0}
                  </span>
                </button>
                <button
                  className={`sidebar-item ${smartView === 'pending_deletes' ? 'active' : ''}`}
                  onClick={() => selectSmartView('pending_deletes')}
                >
                  <span className="sidebar-item-left"><Trash2 size={13} color="#fb7185" /><span className="sidebar-item-label">待删除审阅</span></span>
                  <span className="sidebar-count" style={{ color: (summary?.pending_delete_assets ?? 0) > 0 ? 'var(--danger)' : undefined }}>
                    {summary?.pending_delete_assets ?? 0}
                  </span>
                </button>
              </>
            )}
          </div>

          {/* Virtual Collections */}
          <div className="sidebar-section">
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="sidebar-heading-btn"
                onClick={() => setOpenSec((s) => ({ ...s, collections: !s.collections }))}
              >
                <span>合集 ({collections.length})</span>
                {openSec.collections ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setCreatingCol((v) => !v)} title="新建合集">
                <FolderPlus size={12} />
              </button>
            </div>
            {creatingCol && (
              <div style={{ display: 'flex', gap: 4, padding: '2px 6px 6px' }}>
                <input
                  className="input"
                  style={{ flex: 1, padding: '4px 7px', fontSize: 12 }}
                  placeholder="合集名..."
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleCreateCollection()}
                  autoFocus
                />
                <button className="btn btn-primary btn-sm" onClick={handleCreateCollection}>建</button>
              </div>
            )}
            {openSec.collections &&
              collections.map((c) => (
                <div
                  key={c.id}
                  className={`sidebar-item ${activeCollectionId === c.id ? 'active' : ''}`}
                  onClick={() => {
                    setActiveCollectionId(activeCollectionId === c.id ? null : c.id);
                    setSmartView('all');
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverTarget(`col:${c.id}`);
                  }}
                  onDragLeave={() => setDragOverTarget(null)}
                  onDrop={async (e) => {
                    e.preventDefault();
                    setDragOverTarget(null);
                    const raw = e.dataTransfer.getData('text/asset-ids');
                    if (!raw) return;
                    const ids: number[] = JSON.parse(raw);
                    if (ids.length === 0) return;
                    await api.batchUpdateAssets({ asset_ids: ids, add_collection_id: c.id });
                    onNotify(`已拖入合集「${c.name}」（${ids.length} 项）`);
                    loadAssets();
                    onRefreshAll();
                  }}
                  style={{
                    cursor: 'pointer',
                    outline: dragOverTarget === `col:${c.id}` ? '1px dashed var(--accent)' : 'none',
                  }}
                >
                  <span className="sidebar-item-left">
                    <Folder size={13} color={c.color} />
                    <span className="sidebar-item-label">{c.name}</span>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span className="sidebar-count">{c.asset_count}</span>
                    <button className="sidebar-item-del" onClick={(e) => handleDeleteCollection(c, e)} title="删除合集">
                      <X size={11} />
                    </button>
                  </div>
                </div>
              ))}
          </div>

          {/* Tags */}
          <div className="sidebar-section">
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <button
                className="sidebar-heading-btn"
                onClick={() => setOpenSec((s) => ({ ...s, tags: !s.tags }))}
              >
                <span>标签 ({tags.length})</span>
                {openSec.tags ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {!isAnimeMode && (
                <button
                  className="icon-btn"
                  style={{ width: 22, height: 22 }}
                  onClick={async () => {
                    const r = await api.applyPresetTags(workspacePreset);
                    onNotify(`已载入行业标签组（新增 ${r.inserted} 个）`);
                    onRefreshAll();
                  }}
                  title="一键载入当前行业推荐标签组"
                >
                  <Sparkles size={11} />
                </button>
              )}
              <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setCreatingTag((v) => !v)} title="新建标签">
                <Plus size={12} />
              </button>
            </div>
            {creatingTag && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 6px 6px' }}>
                <div style={{ display: 'flex', gap: 4 }}>
                  <input
                    className="input"
                    style={{ flex: 1, padding: '4px 7px', fontSize: 12 }}
                    placeholder="新标签名..."
                    value={newTagName}
                    onChange={(e) => setNewTagName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleCreateTag()}
                    autoFocus
                  />
                  <button className="btn btn-primary btn-sm" onClick={handleCreateTag}>建</button>
                </div>
                <div style={{ display: 'flex', gap: 4 }}>
                  {TAG_PALETTE.map((hex) => (
                    <span
                      key={hex}
                      className="swatch"
                      style={{ background: hex, width: 13, height: 13, boxShadow: newTagColor === hex ? '0 0 0 2px #fff' : 'none' }}
                      onClick={() => setNewTagColor(hex)}
                    />
                  ))}
                </div>
              </div>
            )}
            {openSec.tags &&
              tags.map((t) => (
                <div
                  key={t.id}
                  className={`sidebar-item ${activeTagId === t.id ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTagId(activeTagId === t.id ? null : t.id);
                    setSmartView('all');
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverTarget(`tag:${t.id}`);
                  }}
                  onDragLeave={() => setDragOverTarget(null)}
                  onDrop={async (e) => {
                    e.preventDefault();
                    setDragOverTarget(null);
                    const raw = e.dataTransfer.getData('text/asset-ids');
                    if (!raw) return;
                    const ids: number[] = JSON.parse(raw);
                    if (ids.length === 0) return;
                    await api.batchUpdateAssets({ asset_ids: ids, add_tag_ids: [t.id] });
                    onNotify(`已贴上标签「#${t.name}」（${ids.length} 项）`);
                    loadAssets();
                    onRefreshAll();
                  }}
                  style={{
                    cursor: 'pointer',
                    outline: dragOverTarget === `tag:${t.id}` ? '1px dashed var(--accent)' : 'none',
                  }}
                >
                  <span className="sidebar-item-left">
                    <span className="color-dot" style={{ background: t.color }} />
                    <span className="sidebar-item-label">{t.name}</span>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span className="sidebar-count">{t.asset_count}</span>
                    <button className="sidebar-item-del" onClick={(e) => handleDeleteTag(t, e)} title="删除标签">
                      <X size={11} />
                    </button>
                  </div>
                </div>
              ))}
          </div>

          {/* Separated AI Tags Section (NEVER mixed with Manual Tags) */}
          <div className="sidebar-section">
            <button
              className="sidebar-heading-btn"
              onClick={() => setOpenSec((s) => ({ ...s, aiTags: !s.aiTags }))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <Sparkles size={11} color="var(--accent-2)" /> AI 标签 ({aiTags.length})
              </span>
              {openSec.aiTags ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {openSec.aiTags && (
              aiTags.length === 0 ? (
                <div style={{ padding: '4px 10px', fontSize: 11, color: 'var(--text-dim)' }}>
                  选中图片点「AI 识图」自动生成
                </div>
              ) : (
                aiTags.map((at) => (
                  <button
                    key={at.name}
                    className={`sidebar-item ${activeAiTag === at.name ? 'active' : ''}`}
                    onClick={() => {
                      setActiveAiTag(activeAiTag === at.name ? '' : at.name);
                      setSmartView('all');
                    }}
                  >
                    <span className="sidebar-item-left">
                      <Sparkles size={11} color="var(--accent-2)" />
                      <span className="sidebar-item-label">{at.name}</span>
                    </span>
                    <span className="sidebar-count">{at.asset_count}</span>
                  </button>
                ))
              )
            )}
          </div>

          {/* Color Filter */}
          <div className="sidebar-section">
            <button
              className="sidebar-heading-btn"
              onClick={() => setOpenSec((s) => ({ ...s, colors: !s.colors }))}
            >
              <span>色系检索 {activeColor ? `· ${activeColor}` : ''}</span>
              {openSec.colors ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {openSec.colors && (
              <div className="color-filter-grid">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    className={`color-filter-btn ${activeColor === c.hex ? 'active' : ''}`}
                    style={{ background: c.hex }}
                    title={`${c.name} (${c.hex})`}
                    onClick={() => setActiveColor(activeColor === c.hex ? '' : c.hex)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Dynamic Template Entity Section (Characters for Anime, or Custom Entities for Fashion/Arch/Product/Custom) */}
          {isAnimeMode ? (
            <div className="sidebar-section">
              <button
                className="sidebar-heading-btn"
                onClick={() => setOpenSec((s) => ({ ...s, chars: !s.chars }))}
              >
                <span>原创主角 ({characters.length})</span>
                {openSec.chars ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {openSec.chars &&
                characters.map((c) => (
                  <button
                    key={c.id}
                    className={`sidebar-item ${activeCharacterId === c.id ? 'active' : ''}`}
                    onClick={() => {
                      setActiveCharacterId(activeCharacterId === c.id ? null : c.id);
                      setSmartView('all');
                    }}
                  >
                    <span className="sidebar-item-left">
                      {c.canonical_thumb ? (
                        <img className="char-avatar" src={c.canonical_thumb} alt={c.name_zh} />
                      ) : (
                        <span className="color-dot" style={{ background: 'var(--accent)' }} />
                      )}
                      <span className="sidebar-item-label">{c.code} {c.name_zh}</span>
                    </span>
                    <span className="sidebar-count">{c.total_assets}</span>
                  </button>
                ))}
            </div>
          ) : (
            <div className="sidebar-section">
              <button
                className="sidebar-heading-btn"
                onClick={() => setOpenSec((s) => ({ ...s, chars: !s.chars }))}
              >
                <span>{activeTemplate?.entity_label || '分类'} ({templateEntities.length})</span>
                {openSec.chars ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {openSec.chars &&
                templateEntities.map((ent) => (
                  <div
                    key={ent.id}
                    className={`sidebar-item ${activeEntityId === ent.id ? 'active' : ''}`}
                    onClick={() => {
                      setActiveEntityId(activeEntityId === ent.id ? null : ent.id);
                      setSmartView('all');
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverTarget(`ent:${ent.id}`);
                    }}
                    onDragLeave={() => setDragOverTarget(null)}
                    onDrop={async (e) => {
                      e.preventDefault();
                      setDragOverTarget(null);
                      const raw = e.dataTransfer.getData('text/asset-ids');
                      if (!raw) return;
                      const ids: number[] = JSON.parse(raw);
                      if (ids.length === 0) return;
                      await api.updateEntityAssets(ent.id, ids, 'add');
                      onNotify(`已拖入${activeTemplate?.entity_label}「${ent.name}」（${ids.length} 项）`);
                      onRefreshEntities();
                      loadAssets();
                    }}
                    style={{
                      cursor: 'pointer',
                      outline: dragOverTarget === `ent:${ent.id}` ? '1px dashed var(--accent)' : 'none',
                    }}
                  >
                    <span className="sidebar-item-left">
                      <span className="color-dot" style={{ background: 'var(--accent-2)' }} />
                      <span className="sidebar-item-label">{ent.code ? `${ent.code} ` : ''}{ent.name}</span>
                    </span>
                    <span className="sidebar-count">{ent.asset_count}</span>
                  </div>
                ))}
            </div>
          )}

          {/* Adobe Bridge Color Labels Filter */}
          <div className="sidebar-section">
            <div className="sidebar-heading-btn" style={{ cursor: 'default' }}>
              <span>颜色标签 (6-9)</span>
              {activeColorLabel && (
                <button
                  onClick={() => setActiveColorLabel('')}
                  style={{ fontSize: 10, color: 'var(--accent)', background: 'none', border: 'none', cursor: 'pointer' }}
                >
                  清除
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 7, padding: '4px 10px 8px', alignItems: 'center' }}>
              {BRIDGE_COLOR_LABELS.map((c) => (
                <button
                  key={c.key}
                  title={c.shortcut ? `${c.name} (快捷键 ${c.shortcut})` : c.name}
                  onClick={() => setActiveColorLabel(activeColorLabel === c.key ? '' : c.key)}
                  style={{
                    width: 18,
                    height: 18,
                    borderRadius: '50%',
                    background: c.hex,
                    border: activeColorLabel === c.key ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                    boxShadow: activeColorLabel === c.key ? `0 0 0 2px ${c.hex}55` : 'none',
                    cursor: 'pointer',
                    opacity: !activeColorLabel || activeColorLabel === c.key ? 1 : 0.35,
                  }}
                />
              ))}
            </div>
          </div>
        </aside>
      )}

      {/* CENTER STAGE */}
      <section className="dam-center">
        {/* Clean Unified 2-Row Toolbar (matches BridgeExplorerView geometry) */}
        <div
          className="dam-toolbar"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6, padding: '7px 12px', height: 'auto' }}
        >
          {/* Row 1: Left sidebar toggle + Search/Filters + Right sidebar toggle pinned far-right */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 0 }}>
            <button
              className="icon-btn"
              style={{ flexShrink: 0 }}
              onClick={() => setShowLeftSidebar((v) => !v)}
              title={showLeftSidebar ? '收起左侧栏' : '展开左侧栏'}
            >
              {showLeftSidebar ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, flexWrap: 'wrap' }}>

            <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: 320, minWidth: 180 }}>
              <Search size={13} style={{ position: 'absolute', left: 10, top: 8, color: 'var(--text-dim)' }} />
              <input
                ref={searchRef}
                className="input"
                style={{ width: '100%', padding: '5px 10px 5px 28px', borderRadius: 999, fontSize: 12.5 }}
                placeholder="搜索素材、标签、Prompt (⌘K)"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>

            <select
              className="select"
              style={{ padding: '4px 8px', fontSize: 12, flexShrink: 0 }}
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              title="排序方式"
            >
              <option value="default">推荐排序</option>
              <option value="newest">最新优先</option>
              <option value="rating">高星优先</option>
              <option value="name">名称 A→Z</option>
              <option value="size">大尺寸优先</option>
            </select>

            {/* Single Clean Filter Popover */}
            <div className="popover-anchor" style={{ flexShrink: 0 }}>
              <button
                className={`btn btn-sm ${showFilterPopover || activeFilterCount > 0 ? 'active' : ''}`}
                style={{
                  borderColor: activeFilterCount > 0 ? 'var(--accent)' : undefined,
                  color: activeFilterCount > 0 ? 'var(--accent)' : undefined,
                }}
                onClick={() => {
                  setShowFilterPopover((v) => !v);
                  loadExtOptions();
                }}
              >
                <SlidersHorizontal size={13} /> 筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </button>

              {showFilterPopover && (
                <div className="filter-popover">
                  <div className="popover-row">
                    <span>媒体格式</span>
                    <select className="select" value={mediaKind} onChange={(e) => setMediaKind(e.target.value)}>
                      <option value="all">全部媒体</option>
                      <option value="image">图片 (PNG/JPG/WebP)</option>
                      <option value="video">视频 (MP4/MOV/WebM)</option>
                      <option value="audio">音频 (MP3/WAV/FLAC)</option>
                      <option value="document">文档 (PDF/MD/TXT/DOC/DOCX/RTF/ODT)</option>
                      <option value="vector">矢量 / PSD</option>
                      <option value="model3d">3D 模型 (GLB/OBJ)</option>
                      <option value="cad">CAD 图纸 (DWG/DXF)</option>
                    </select>
                  </div>
                  <div className="popover-row">
                    <span>资产类型</span>
                    <select className="select" value={assetType} onChange={(e) => setAssetType(e.target.value)}>
                      <option value="all">全部</option>
                      <option value="sheet">定妆设定表 / 立绘</option>
                      <option value="expression">表情设定</option>
                      <option value="outfit">服装设计</option>
                      <option value="pose">动作姿态</option>
                      <option value="concept">概念设定</option>
                      <option value="wallpaper">角色场景图</option>
                      <option value="blocking">3D 导演台控图</option>
                      <option value="pilot">画风实验</option>
                      <option value="voice">配音 / 声线</option>
                      <option value="sfx">音效 (SFX)</option>
                      <option value="bgm">背景音乐 (BGM)</option>
                      <option value="script">剧本 / 台本</option>
                      <option value="document">通用文档</option>
                    </select>
                  </div>
                  {facets.projects.length > 0 && (
                    <div className="popover-row">
                      <span>所属项目</span>
                      <select className="select" value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
                        <option value="">全部项目</option>
                        {facets.projects.map((p) => (
                          <option key={p.name} value={p.name}>
                            {p.name} ({p.count})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="popover-row">
                    <span>场次镜号</span>
                    <input
                      className="input"
                      list="studio-shot-options"
                      placeholder="如 S01-03（留空全部）"
                      value={shotFilter}
                      onChange={(e) => setShotFilter(e.target.value)}
                    />
                    <datalist id="studio-shot-options">
                      {facets.shots.map((s) => (
                        <option key={s.shot_id} value={s.shot_id}>
                          {s.project_name ? `${s.shot_id} (${s.project_name} · ${s.count})` : `${s.shot_id} (${s.count})`}
                        </option>
                      ))}
                    </datalist>
                  </div>
                  <div className="popover-row">
                    <span>生图引擎</span>
                    <select className="select" value={engine} onChange={(e) => setEngine(e.target.value)}>
                      <option value="all">全部</option>
                      <option value="codex">Codex</option>
                      <option value="krea2">Krea2</option>
                      <option value="mflux">mflux</option>
                      <option value="sdxl">SDXL</option>
                    </select>
                  </div>
                  <div className="popover-row">
                    <span>画幅比例</span>
                    <select className="select" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value)}>
                      <option value="all">全部</option>
                      <option value="16:9">16:9 桌面</option>
                      <option value="9:16">9:16 锁屏</option>
                      <option value="21:9">21:9 带鱼屏</option>
                      <option value="1:1">1:1</option>
                    </select>
                  </div>
                  <label className="popover-row" style={{ cursor: 'pointer' }}>
                    <span>折叠同组版本（V1→V5）</span>
                    <input
                      type="checkbox"
                      checked={collapseStacks}
                      onChange={(e) => setCollapseStacks(e.target.checked)}
                    />
                  </label>

                  {/* v1.10：扩展名手动勾选 —— 不勾的扩展名直接隐藏掉 */}
                  <div className="ext-filter-block">
                    <div className="ext-filter-head">
                      <span>
                        文件扩展名
                        {hiddenExts.length > 0 && <em className="ext-filter-hint">已隐藏 {hiddenExts.length} 个</em>}
                      </span>
                      <span className="ext-filter-actions">
                        <button className="btn btn-sm" onClick={() => setHiddenExts([])} disabled={hiddenExts.length === 0}>
                          全选
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => setHiddenExts(extOptions.map((o) => o.ext).filter(Boolean))}
                          disabled={extOptions.length === 0}
                        >
                          全不选
                        </button>
                      </span>
                    </div>
                    {extOptions.length === 0 ? (
                      <div className="ext-filter-empty">正在读取扩展名清单…</div>
                    ) : (
                      <div className="ext-filter-list">
                        {extOptions.map((o) => {
                          // 没有扩展名的文件（后端 ext 为空串）暂时不支持单独隐藏：
                          // 给的是一行说明，不是能勾但勾了不生效的假复选框。
                          if (!o.ext) {
                            return (
                              <div
                                key="__noext__"
                                className="ext-filter-item ext-filter-item-locked"
                                title="没有扩展名的文件暂时不支持单独隐藏"
                              >
                                <span className="ext-filter-name ext-filter-name-locked">（无扩展名）</span>
                                <span className="ext-filter-count">{o.count}</span>
                                <span className="ext-filter-locked-tip">不能单独隐藏</span>
                              </div>
                            );
                          }
                          const hidden = hiddenExts.includes(o.ext);
                          return (
                            <label key={o.ext} className="ext-filter-item" title={hidden ? '已隐藏，点一下显示' : '显示中，点一下隐藏'}>
                              <input type="checkbox" checked={!hidden} onChange={() => toggleExt(o.ext)} />
                              <span className="ext-filter-name">{o.ext}</span>
                              <span className="ext-filter-count">{o.count}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 4, borderTop: '1px solid var(--border)' }}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        setMediaKind('all');
                        setAssetType('all');
                        setEngine('all');
                        setAspectRatio('all');
                        setSort('default');
                        setActiveColor('');
                        setHiddenExts([]);
                      }}
                    >
                      重置筛选
                    </button>
                    <button className="btn btn-primary btn-sm" onClick={() => setShowFilterPopover(false)}>
                      完成
                    </button>
                  </div>
                </div>
              )}
            </div>

            {activeCollection && (
              <button className="btn btn-sm" onClick={handleExportActiveCollection}>
                <Download size={12} /> 规整导出
              </button>
            )}

            {/* v1.8：逐张审阅入口 —— 业主自己一张一张看、一张一张标记，程序不替它做取舍 */}
            <button
              className="btn btn-sm"
              onClick={() => setReviewOpen(true)}
              title="逐张审阅：一张一张看，自己决定「保留」还是「标为废弃」"
            >
              <Eye size={12} /> 逐张审阅
            </button>

            {/* v1.10：路径设置 —— 选路径、选要不要穿透子文件夹 */}
            <button
              className="btn btn-sm"
              onClick={() => setShowPathSettings(true)}
              title="路径设置：选择要识别的路径，可选是否穿透子文件夹"
              style={{ flexShrink: 0 }}
            >
              <FolderOpen size={12} /> 路径设置
            </button>

            {/* v1.14：核对磁盘 —— 按磁盘上的真实情况，隐藏已经被删掉的素材。
                用固定宽的图标按钮（30px），不占文字按钮的宽度，避免把工具栏挤到换行。
                高度特意压到 27px（与同行的 .btn-sm 按钮等高）：默认 .icon-btn 是 30px 高，
                放在 27px 高的文字按钮旁边会把那一行撑高 3px，工具栏变高后右侧
                「视图切换」组会整体下移 3px —— 保持等高是为了不动业主已经看惯的位置。 */}
            <button
              className="icon-btn"
              onClick={() => void handleReconcile()}
              title="核对磁盘：按磁盘上的真实情况，隐藏已经被你删掉的素材（不会删除任何文件）"
              aria-label="核对磁盘"
              style={{ flexShrink: 0, height: 27 }}
              disabled={reconciling}
            >
              {reconciling ? <RefreshCw size={13} /> : <HardDrive size={13} />}
            </button>

            {smartView === 'rejected' && (
              <button
                className="btn btn-sm"
                onClick={() => void handleStageRejected()}
                title="把「已标废弃」的素材通过 safe-rm 移入 99_待删除区（可一键还原，绝不真删）"
              >
                <Trash2 size={12} /> 移入待删除区
              </button>
            )}
            </div>

            <button
              className="icon-btn"
              style={{ flexShrink: 0 }}
              onClick={() => setShowInspector((v) => !v)}
              title={showInspector ? '收起右侧栏' : '展开右侧栏'}
            >
              {showInspector ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
            </button>
          </div>

          {/* Row 2: Count left + View switcher & zoom slider pinned far-right (matches BridgeExplorerView) */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontSize: 11.5, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                {smartView === 'pending_deletes'
                  ? `${pendingDeletes.length} 项待审`
                  : loading
                    ? '加载中...'
                    : `${total} 项`}
              </span>

              {smartView === 'rejected' && (
                <span
                  style={{
                    fontSize: 11,
                    color: 'var(--text-dim)',
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: 280,
                  }}
                >
                  标「废弃」只打标记、不删文件；要清掉请点上方「移入待删除区」
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {smartView !== 'pending_deletes' && (
              <>
                <button
                  className={`icon-btn ${showTileCaption ? 'active' : ''}`}
                  onClick={() => setShowTileCaption((v) => !v)}
                  title={
                    layoutMode === 'list'
                      ? '卡片文字开关在详细列表模式下不适用'
                      : showTileCaption
                        ? '隐藏卡片文字（文件名 / 比例 / 尺寸）'
                        : '显示卡片文字（文件名 / 比例 / 尺寸）'
                  }
                  aria-label={layoutMode === 'list' ? '卡片文字开关（详细列表模式下不适用）' : showTileCaption ? '隐藏卡片文字' : '显示卡片文字'}
                  aria-hidden={layoutMode === 'list' ? 'true' : undefined}
                  tabIndex={layoutMode === 'list' ? -1 : undefined}
                  style={layoutMode === 'list' ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}
                >
                  <Type size={14} />
                </button>

                <div className="segmented">
                  <button
                    className={layoutMode === 'masonry' ? 'active' : ''}
                    onClick={() => setLayoutMode('masonry')}
                    title="瀑布流（保持原比例）"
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
                  <button
                    className={layoutMode === 'filmstrip' ? 'active' : ''}
                    onClick={() => setLayoutMode('filmstrip')}
                    title="Bridge 胶片条模式"
                  >
                    <Film size={13} />
                  </button>
                  <button
                    className={layoutMode === 'list' ? 'active' : ''}
                    onClick={() => setLayoutMode('list')}
                    title="详细列表模式"
                  >
                    <List size={13} />
                  </button>
                </div>

                <input
                  type="range"
                  min={150}
                  max={340}
                  value={tileSize}
                  onChange={(e) => setTileSize(Number(e.target.value))}
                  style={{
                    width: 68,
                    accentColor: 'var(--accent)',
                    ...(zoomApplicable ? {} : { visibility: 'hidden', pointerEvents: 'none' }),
                  }}
                  title={zoomApplicable ? '缩放缩略图' : '缩放在当前视图模式下不适用'}
                  aria-hidden={zoomApplicable ? undefined : 'true'}
                  tabIndex={zoomApplicable ? undefined : -1}
                />
              </>
            )}
            </div>
          </div>
        </div>

        {/* Active filter pills */}
        {(activeColor || activeCollection || activeCharacterId || activeTagId || activeAiTag) && smartView !== 'pending_deletes' && (
          <div style={{ display: 'flex', gap: 6, padding: '5px 14px', background: '#0e1017', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', alignItems: 'center' }}>
            {activeCollection && (
              <span className="tag-pill">
                合集: {activeCollection.name}
                <button onClick={() => setActiveCollectionId(null)}><X size={11} /></button>
              </span>
            )}
            {activeCharacterId && (
              <span className="tag-pill">
                主角: {characters.find((c) => c.id === activeCharacterId)?.name_zh}
                <button onClick={() => setActiveCharacterId(null)}><X size={11} /></button>
              </span>
            )}
            {activeTagId && (
              <span className="tag-pill">
                标签: {tags.find((t) => t.id === activeTagId)?.name}
                <button onClick={() => setActiveTagId(null)}><X size={11} /></button>
              </span>
            )}
            {activeAiTag && (
              <span className="tag-pill" style={{ borderStyle: 'dashed', borderColor: 'var(--accent-2)' }}>
                <Sparkles size={10} color="var(--accent-2)" /> AI标签: {activeAiTag}
                <button onClick={() => setActiveAiTag('')}><X size={11} /></button>
              </span>
            )}
            {activeColor && (
              <span className="tag-pill">
                <span className="color-dot" style={{ background: activeColor }} />
                {activeColor}
                <button onClick={() => setActiveColor('')}><X size={11} /></button>
              </span>
            )}
          </div>
        )}

        {/* PENDING DELETE REVIEW CANVAS */}
        {smartView === 'pending_deletes' ? (
          <div className="dam-canvas">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>待删除审阅区（99_待删除）</h3>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                  所有 AI Agent 与手动清理移出的文件均集中于此，绝不自动真删。误删可一键还原，确认不要请打开文件夹亲自清空。
                </div>
              </div>
              <button
                className="btn btn-sm"
                onClick={() => api.openTrashFolder().then(() => onNotify('已打开 /Volumes/JD_SSD/99_待删除'))}
              >
                <FolderOpen size={13} /> 打开 99_待删除 文件夹
              </button>
            </div>

            {pendingDeletes.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-dim)' }}>
                待删除审阅区为空，非常干净。
              </div>
            ) : (
              <div className="grid-cards">
                {pendingDeletes.map((pd) => (
                  <div key={pd.id} className="card">
                    <div className="thumb-wrap">
                      <img src={pd.thumb_url} alt={pd.filename} />
                      <div className="thumb-badges">
                        <span className="chip chip-warn">{pd.requested_by}</span>
                      </div>
                    </div>
                    <div className="card-body">
                      <div className="card-title">{pd.filename}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>理由：{pd.reason || '无'}</div>
                      <div className="mono" style={{ fontSize: 10, color: 'var(--text-dim)', wordBreak: 'break-all' }}>
                        原路径：{pd.original_path}
                      </div>
                      <button className="btn btn-primary btn-sm" onClick={() => handleRestorePending(pd)} style={{ marginTop: 4 }}>
                        <RotateCcw size={12} /> 一键还原到原目录
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : layoutMode === 'filmstrip' ? (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ flex: 1, background: '#07080b', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, overflow: 'hidden' }}>
              {detail ? (
                isPreviewableDocument(detail.asset) ? (
                  <div style={{ width: '100%', height: '100%', display: 'flex' }}>
                    <DocumentPreview path={detail.asset.primary_path} filename={detail.asset.filename} />
                  </div>
                ) : (
                  <img src={detail.asset.raw_url} alt={detail.asset.filename} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }} />
                )
              ) : items[0] ? (
                isPreviewableDocument(items[0]) ? (
                  <div style={{ width: '100%', height: '100%', display: 'flex' }}>
                    <DocumentPreview path={items[0].primary_path} filename={items[0].filename} />
                  </div>
                ) : (
                  <img src={items[0].raw_url} alt={items[0].filename} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }} />
                )
              ) : (
                <div style={{ color: 'var(--text-dim)' }}>没有匹配的素材</div>
              )}
            </div>
            <div style={{ height: 132, borderTop: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', gap: 8, padding: 10, overflowX: 'auto', alignItems: 'center' }}>
              {items.map((a) => (
                <div
                  key={a.id}
                  draggable
                  onDragStart={(e) => {
                    const ids = checkedIds.includes(a.id) ? checkedIds : [a.id];
                    e.dataTransfer.setData('text/asset-ids', JSON.stringify(ids));
                  }}
                  onClick={() => loadDetail(a.id)}
                  onContextMenu={(e) => handleAssetContextMenu(a, e)}
                  style={{
                    width: 140,
                    height: 104,
                    flexShrink: 0,
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: '#08090d',
                    border: activeId === a.id ? '2px solid var(--accent)' : '1px solid var(--border)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    position: 'relative',
                  }}
                >
                  <img src={a.thumb_url} alt={a.filename} style={{ flex: 1, width: '100%', objectFit: 'cover' }} loading="lazy" draggable={false} />
                  <div className="dam-tile-name" style={{ padding: '2px 5px', fontSize: 10, background: 'var(--surface-2)' }}>{a.filename}</div>
                  <ExportHandle paths={exportPathsFor(a)} title={exportHandleTitle(a)} />
                </div>
              ))}
            </div>
          </div>
        ) : layoutMode === 'list' ? (
          <div className="dam-canvas" style={{ padding: 0 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-dim)' }}>
                  <th style={{ padding: '8px 14px' }}>名称</th>
                  <th style={{ padding: '8px 10px', width: 95 }}>尺寸</th>
                  <th style={{ padding: '8px 10px', width: 75, whiteSpace: 'nowrap' }}>格式</th>
                  <th style={{ padding: '8px 10px', width: 118, whiteSpace: 'nowrap' }}>状态</th>
                  <th style={{ padding: '8px 10px', width: 84, whiteSpace: 'nowrap' }}>星级</th>
                  <th style={{ padding: '8px 10px', minWidth: 110, whiteSpace: 'nowrap' }}>标签</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr
                    key={a.id}
                    draggable
                    onDragStart={(e) => {
                      const ids = checkedIds.includes(a.id) ? checkedIds : [a.id];
                      e.dataTransfer.setData('text/asset-ids', JSON.stringify(ids));
                    }}
                    onClick={(e) => handleTileClick(a, e)}
                    onContextMenu={(e) => handleAssetContextMenu(a, e)}
                    onDoubleClick={() => {
                      loadDetail(a.id);
                      setLightboxId(a.id);
                    }}
                    style={{
                      borderBottom: '1px solid rgba(255,255,255,0.04)',
                      background: activeId === a.id ? 'rgba(103,232,249,0.09)' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <td style={{ padding: '6px 14px', display: 'flex', alignItems: 'center', gap: 8 }}>
                      {a.media_kind === 'image' || (a.thumb_url && !a.thumb_url.endsWith('/')) ? (
                        <img src={a.thumb_url} style={{ width: 32, height: 20, objectFit: 'cover', borderRadius: 3 }} loading="lazy" draggable={false} />
                      ) : (
                        <span
                          style={{
                            width: 32,
                            height: 20,
                            borderRadius: 3,
                            background: 'var(--surface-2)',
                            border: '1px solid var(--border)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <FileText size={12} color="var(--warn)" />
                        </span>
                      )}
                      <span>{a.filename}</span>
                      <ExportHandle
                        className="studio-export-handle-inline"
                        paths={exportPathsFor(a)}
                        title={exportHandleTitle(a)}
                      />
                    </td>
                    <td className="mono" style={{ padding: '6px 10px', color: 'var(--text-muted)' }}>{assetSizeLabel(a)}</td>
                    <td style={{ padding: '6px 10px', color: 'var(--text-dim)' }}>
                      {({ image: '图片', video: '视频', audio: '音频', document: '文档', vector: '矢量', model3d: '3D', cad: 'CAD' } as Record<string, string>)[a.media_kind] || a.media_kind}
                    </td>
                    <td style={{ padding: '6px 10px', color: statusColor(a.status), whiteSpace: 'nowrap' }}>
                      {statusLabel(a.status)}
                      {a.reviewed ? (
                        <span style={{ marginLeft: 6, color: 'var(--text-dim)' }}>· 已审阅</span>
                      ) : null}
                      {pendingAssetIds.has(a.id) ? (
                        <span style={{ marginLeft: 6, color: 'var(--warn)' }}>· 待删除</span>
                      ) : null}
                    </td>
                    <td style={{ padding: '6px 10px', color: 'var(--warn)' }}>{a.rating > 0 ? '★'.repeat(a.rating) : '-'}</td>
                    <td style={{ padding: '6px 10px', color: 'var(--accent)' }}>{a.tags.map((t) => `#${t.name}`).join(' ') || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          /* MAIN ARTWORK CANVAS */
          <div
            className="dam-canvas"
            ref={canvasRef}
            onScroll={(e) => {
              if (isActive) savedScrollTopRef.current = e.currentTarget.scrollTop;
            }}
          >
            {items.length === 0 && !loading ? (
              (summary?.total_assets ?? 0) === 0 ? (
                <div className="empty-onboarding">
                  <div className="empty-onboarding-icon"><Images size={28} /></div>
                  <div className="empty-onboarding-title">素材库还是空的</div>
                  <div className="empty-onboarding-desc">
                    添加一个本地素材目录并扫描入库，或者直接把图片 / 文件夹拖进窗口。
                  </div>
                  <div className="empty-onboarding-actions">
                    <button className="btn btn-primary btn-sm" onClick={() => setShowPathSettings(true)}>
                      <FolderPlus size={13} /> 添加素材目录
                    </button>
                    {onOpenIngest && (
                      <button className="btn btn-sm" onClick={onOpenIngest}>
                        <Inbox size={13} /> 去扫描入库
                      </button>
                    )}
                  </div>
                  <div className="empty-onboarding-hint">
                    添加目录后可扫描图片与文档，并在这里打标签、评分、定稿。
                  </div>
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-dim)' }}>
                  没有匹配的素材，请尝试调整筛选条件或清除搜索。
                </div>
              )
            ) : layoutMode === 'masonry' ? (
              <div className="dam-masonry">
                {masonryColumns.map((colItems, ci) => (
                  <div className="dam-masonry-col" key={ci}>
                    {colItems.map(renderTile)}
                  </div>
                ))}
              </div>
            ) : (
              <div
                className="dam-grid"
                style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${tileSize}px, 1fr))` }}
              >
                {items.map(renderTile)}
              </div>
            )}
            {items.length < total && (
              <div ref={loadMoreRef} style={{ textAlign: 'center', padding: '18px 0', color: 'var(--text-dim)', fontSize: 12 }}>
                {loadingMore
                  ? '正在加载更多...'
                  : exhausted
                    ? `已显示 ${items.length} / ${total}，已加载到当前末尾`
                    : `已显示 ${items.length} / ${total}，向下滚动自动加载`}
              </div>
            )}
          </div>
        )}

        {/* FLOATING BATCH BAR (Only when >=1 selected) */}
        {checkedIds.length > 0 && (
          <div className="batch-bar">
            <span className="chip chip-violet">已选 {checkedIds.length}</span>

            <select
              className="select"
              style={{ padding: '4px 8px', fontSize: 12 }}
              value=""
              onChange={(e) => {
                if (e.target.value) handleBatchAction({ add_tag_ids: [Number(e.target.value)] }, '已打标签');
              }}
            >
              <option value="">+ 标签</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>#{t.name}</option>
              ))}
            </select>

            <select
              className="select"
              style={{ padding: '4px 8px', fontSize: 12 }}
              value=""
              onChange={(e) => {
                if (e.target.value) handleBatchAction({ add_collection_id: Number(e.target.value) }, '已加入合集');
              }}
            >
              <option value="">+ 合集</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>

            <select
              className="select"
              style={{ padding: '4px 8px', fontSize: 12 }}
              value=""
              onChange={(e) => {
                if (e.target.value) handleBatchAction({ add_character_ids: [Number(e.target.value)] }, '已关联主角');
              }}
            >
              <option value="">+ 主角</option>
              {characters.map((c) => (
                <option key={c.id} value={c.id}>{c.code} {c.name_zh}</option>
              ))}
            </select>

            <button className="btn btn-sm" onClick={() => handleBatchAction({ status: 'final' }, '已设为定稿')}>
              定稿
            </button>

            <button
              className="btn btn-sm"
              disabled={aiTagging}
              onClick={async () => {
                setAiTagging(true);
                try {
                  const r = await api.batchAiTag(checkedIds, lang, workspacePreset);
                  onNotify(`AI 批量识图完成：成功 ${r.tagged} 张${r.errors.length ? `，失败 ${r.errors.length} 张` : ''}`);
                  loadAssets();
                  onRefreshAll();
                } catch (e: any) {
                  onNotify(`AI 批量识图失败: ${e.message}`);
                } finally {
                  setAiTagging(false);
                }
              }}
            >
              <Sparkles size={12} /> {aiTagging ? '识图中...' : 'AI 识图'}
            </button>

            <button
              className="btn btn-sm"
              onClick={() => {
                const selected = items.filter((it) => checkedIds.includes(it.id));
                if (selected.length > 0) setBatchRenameAssets(selected);
              }}
            >
              批量重命名
            </button>

            {checkedIds.length >= 2 && checkedIds.length <= 4 && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const selected = items.filter((it) => checkedIds.includes(it.id));
                  if (selected.length >= 2) setCompareAssets(selected);
                }}
              >
                <GitBranch size={12} /> 审片对比 ({checkedIds.length})
              </button>
            )}

            <button
              className="btn btn-danger btn-sm"
              onClick={() => handleStageDelete(checkedIds, `已选中的 ${checkedIds.length} 张图`)}
            >
              <Trash2 size={12} /> 移入待删
            </button>

            <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setCheckedIds([])}>
              <X size={13} />
            </button>
          </div>
        )}
      </section>

      {/* COLLAPSIBLE FLAT RIGHT INSPECTOR */}
      {showInspector && smartView !== 'pending_deletes' && (
        <aside className="flat-inspector">
          {!detail ? (
            <div style={{ color: 'var(--text-dim)', padding: '48px 12px', textAlign: 'center', lineHeight: 1.9, fontSize: 12 }}>
              点击图片查看信息<br />
              <span className="mono">Space</span> 预览 · <span className="mono">←/→</span> 切图<br />
              <span className="mono">1-5</span> 打星 · <span className="mono">F</span> 定稿<br />
              <span className="mono">⌘+点击</span> 多选整理
            </div>
          ) : (
            <>
              <div className="thumb-wrap" style={{ borderRadius: 8, cursor: 'pointer', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setLightboxId(detail.asset.id)}>
                {detail.asset.media_kind === 'video' ? (
                  <video src={detail.asset.raw_url} controls style={{ width: '100%', height: '100%' }} onClick={(e) => e.stopPropagation()} />
                ) : detail.asset.media_kind === 'audio' ? (
                  <audio src={detail.asset.raw_url} controls style={{ width: '92%' }} onClick={(e) => e.stopPropagation()} />
                ) : detail.asset.media_kind === 'document' ? (
                  isPreviewableDocument(detail.asset) ? (
                    <div
                      style={{ width: '100%', height: '100%', display: 'flex' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <DocumentPreview
                        path={detail.asset.primary_path}
                        filename={detail.asset.filename}
                        compact
                      />
                    </div>
                  ) : (
                    <iframe src={detail.asset.raw_url} title={detail.asset.filename} style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }} />
                  )
                ) : (
                  <img src={detail.asset.raw_url} alt={detail.asset.filename} />
                )}
              </div>

              {/* 唯一真源定稿 + 场次镜号 + 缺失预警栏 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                {detail.asset.on_disk === false && (
                  <div style={{ fontSize: 11.5, color: '#fca5a5', background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: 6, padding: '5px 8px' }}>
                    ⚠ 源文件在磁盘上已缺失或被移动：{detail.asset.primary_path}
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {detail.asset.is_canonical ? (
                    <span className="chip chip-accent">★ 当前唯一真源定稿 (V{detail.asset.version_num})</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={async () => {
                        try {
                          const r = await api.setAssetCanonical(detail.asset.id);
                          onNotify(`已设为唯一真源定稿（同步清理 ${r.cleared_siblings} 个同组旧标）`);
                          await loadDetail(detail.asset.id);
                          await loadAssets(false);
                          refreshFacets();
                        } catch (e: any) {
                          onNotify(`设正失败: ${e.message}`);
                        }
                      }}
                    >
                      ★ 设为唯一真源定稿
                    </button>
                  )}
                  {detail.asset.is_canonical && detail.asset.prev_canonical_asset_id && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        try {
                          const r = await api.rollbackAssetCanonical(detail.asset.id);
                          onNotify(`已回滚真源至资产 #${r.restored_canonical_asset_id}`);
                          await loadDetail(detail.asset.id);
                          await loadAssets(false);
                          refreshFacets();
                        } catch (e: any) {
                          onNotify(`回滚失败: ${e.message}`);
                        }
                      }}
                    >
                      ↩ 回滚上一真源 (#{detail.asset.prev_canonical_asset_id})
                    </button>
                  )}
                </div>
                {(detail.asset.project_name || detail.asset.shot_id) && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-muted)' }}>
                    {detail.asset.project_name && <span className="chip">项目: {detail.asset.project_name}</span>}
                    {detail.asset.shot_id && <span className="chip">镜号: {detail.asset.shot_id}</span>}
                  </div>
                )}
              </div>

              {/* Minimal Icon Action Row */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0 6px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ display: 'flex', gap: 2 }}>
                  <button className="icon-btn" onClick={() => onOpenLineage(detail.asset.id)} title="在演进对比台打开">
                    <GitBranch size={15} />
                  </button>
                  <button className="icon-btn" onClick={() => setLightboxId(detail.asset.id)} title="全屏预览 (Space)">
                    <Maximize2 size={15} />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => api.revealInFinder(detail.asset.id).then(() => onNotify('已在 Finder 中定位'))}
                    title="在 Finder 中显示"
                  >
                    <FolderOpen size={15} />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => {
                      navigator.clipboard.writeText(detail.asset.primary_path);
                      onNotify('已复制文件路径');
                    }}
                    title="复制路径"
                  >
                    <Copy size={15} />
                  </button>
                </div>
                <button
                  className="icon-btn"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => handleStageDelete([detail.asset.id], detail.asset.filename)}
                  title="移入 99_待删除（绝不真删）"
                >
                  <Trash2 size={15} />
                </button>
              </div>

              {/* Basic Info & Colors */}
              <div className="flat-section">
                <div style={{ fontWeight: 600, fontSize: 12.5, wordBreak: 'break-all' }}>{detail.asset.filename}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-dim)' }}>
                  <span>{detail.asset.width}×{detail.asset.height} · {detail.asset.aspect_ratio}</span>
                  <span>{detail.asset.engine} · V{detail.asset.version_num}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                  {detail.asset.dominant_colors.map((hex) => (
                    <span
                      key={hex}
                      className="swatch"
                      style={{ background: hex, width: 20, height: 20, borderRadius: '50%' }}
                      title={`点击按 ${hex} 搜同色系`}
                      onClick={() => {
                        setActiveColor(hex);
                        onNotify(`按相近色 ${hex} 检索`);
                      }}
                    />
                  ))}
                </div>
              </div>

              {/* Status & Stars */}
              <div className="flat-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <div className="segmented segmented-status">
                    {ASSET_STATUS_ORDER.map((st) => (
                      <button
                        key={st}
                        className={detail.asset.status === st ? 'active' : ''}
                        style={detail.asset.status === st ? { color: statusColor(st) } : undefined}
                        title={st === 'rejected' ? '标为废弃（只打标记，不删文件）' : undefined}
                        onClick={async () => {
                          const d = await api.updateAsset(detail.asset.id, {
                            status: st,
                            // 标为废弃＝已经做过取舍，顺手把「已判定」置上
                            ...(st === 'rejected' ? { reviewed: 1 } : {}),
                          });
                          setDetail(d);
                          loadAssets();
                          onRefreshAll();
                        }}
                      >
                        {statusLabel(st)}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        className="icon-btn"
                        style={{ width: 22, height: 22, color: n <= detail.asset.rating ? 'var(--warn)' : 'var(--text-dim)' }}
                        onClick={async () => {
                          const d = await api.updateAsset(detail.asset.id, { rating: n });
                          setDetail(d);
                          loadAssets();
                        }}
                      >
                        <Star size={12} fill={n <= detail.asset.rating ? 'currentColor' : 'none'} />
                      </button>
                    ))}
                  </div>
                </div>

                {/* v1.8 审阅判定标记：与「定稿/候选/草稿/废弃」互不影响，只是记录「这张你已经做过取舍」 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 9, flexWrap: 'wrap' }}>
                  <span
                    className="chip"
                    style={{ color: detail.asset.reviewed ? 'var(--accent)' : 'var(--text-dim)' }}
                  >
                    {detail.asset.reviewed ? '已判定' : '未判定'}
                  </span>
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      const d = await api.updateAsset(detail.asset.id, {
                        reviewed: detail.asset.reviewed ? 0 : 1,
                      });
                      setDetail(d);
                      loadAssets();
                      onRefreshAll();
                    }}
                    title="「已判定」只记录你看这张图时做过取舍，不改变定稿/废弃状态"
                  >
                    {detail.asset.reviewed ? '取消「已判定」' : '标记为「已判定」'}
                  </button>
                  {detail.asset.status === 'rejected' && (
                    <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                      废弃只是打标记；要清掉请到「已标废弃」里点「移入待删除区」
                    </span>
                  )}
                </div>
              </div>
              <div className="flat-section">
                <div className="flat-label">标签</div>
                {detail.asset.tags.length > 0 && (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {detail.asset.tags.map((t) => (
                      <span key={t.id} className="tag-pill">
                        <span className="color-dot" style={{ background: t.color }} />
                        {t.name}
                        <button onClick={() => handleRemoveTagFromDetail(t.id)}><X size={10} /></button>
                      </span>
                    ))}
                  </div>
                )}
                <input
                  className="input"
                  style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                  placeholder="+ 输入或选择标签，回车添加..."
                  list="studio-tag-datalist"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAttachTagByName(tagInput)}
                />
                <datalist id="studio-tag-datalist">
                  {tags.map((t) => (
                    <option key={t.id} value={t.name} />
                  ))}
                </datalist>
              </div>

              {/* Separated AI Recognition Tags (Editable, Verifiable, Promotable) */}
              <div className="flat-section">
                <div className="flat-label">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: 'var(--accent-2)' }}>
                    <Sparkles size={12} /> AI 识别标签（点文字可纠错）
                  </span>
                  <button
                    className="btn btn-sm"
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    disabled={aiTagging}
                    onClick={async () => {
                      setAiTagging(true);
                      try {
                        const r = await api.triggerAiTag(detail.asset.id, { lang, workspace_preset: workspacePreset });
                        onNotify(`AI 识别完成：新增 ${r.tags.length} 个元素标签`);
                        loadDetail(detail.asset.id);
                        loadAssets();
                        onRefreshAll();
                      } catch (e: any) {
                        onNotify(`AI 识图失败: ${e.message}`);
                      } finally {
                        setAiTagging(false);
                      }
                    }}
                  >
                    <Sparkles size={11} /> {aiTagging ? '识别中...' : 'AI 识图'}
                  </button>
                </div>

                {detail.asset.ai_tags.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                    尚未识别。点击「AI 识图」由视觉模型自动识别画面元素（与手动标签完全隔离）。
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {detail.asset.ai_tags.map((at) =>
                      editingAiTagId === at.id ? (
                        <input
                          key={at.id}
                          className="input"
                          style={{ width: 96, padding: '2px 6px', fontSize: 11 }}
                          value={editingAiTagName}
                          onChange={(e) => setEditingAiTagName(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter' && editingAiTagName.trim()) {
                              await api.updateAiTag(at.id, { name: editingAiTagName.trim() });
                              setEditingAiTagId(null);
                              loadDetail(detail.asset.id);
                              onRefreshAll();
                              onNotify('已修正 AI 标签');
                            }
                            if (e.key === 'Escape') setEditingAiTagId(null);
                          }}
                          onBlur={() => setEditingAiTagId(null)}
                          autoFocus
                        />
                      ) : (
                        <span
                          key={at.id}
                          className="tag-pill"
                          style={{
                            borderStyle: at.status === 'verified' ? 'solid' : 'dashed',
                            borderColor: at.status === 'verified' ? 'var(--final)' : 'rgba(167,139,250,0.55)',
                            background: 'rgba(167,139,250,0.1)',
                          }}
                          title={`模型: ${at.model_name || 'AI'} · 状态: ${at.status === 'verified' ? '已校对' : '待校对'}（点击文字可修改纠错）`}
                        >
                          <span
                            style={{ cursor: 'text' }}
                            onClick={() => {
                              setEditingAiTagId(at.id);
                              setEditingAiTagName(at.name);
                            }}
                          >
                            {at.name}
                          </span>
                          <button
                            title="一键转正为人工标签"
                            onClick={async () => {
                              await api.promoteAiTag(at.id);
                              loadDetail(detail.asset.id);
                              loadAssets();
                              onRefreshAll();
                              onNotify(`已将「${at.name}」转为正式人工标签`);
                            }}
                          >
                            <ArrowUpRight size={11} color="var(--final)" />
                          </button>
                          <button
                            title="删除错误的 AI 标签"
                            onClick={async () => {
                              await api.deleteAiTag(at.id);
                              loadDetail(detail.asset.id);
                              onRefreshAll();
                            }}
                          >
                            <X size={10} />
                          </button>
                        </span>
                      )
                    )}
                  </div>
                )}
              </div>

              {/* Collections (Clean Pills + Single Dropdown) */}
              <div className="flat-section">
                <div className="flat-label">所属合集</div>
                {detail.asset.collection_ids.length > 0 && (
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {detail.asset.collection_ids.map((cid) => {
                      const col = collections.find((c) => c.id === cid);
                      if (!col) return null;
                      return (
                        <span key={cid} className="tag-pill">
                          <Folder size={10} color={col.color} />
                          {col.name}
                          <button onClick={() => handleRemoveCollectionOnDetail(cid)}><X size={10} /></button>
                        </span>
                      );
                    })}
                  </div>
                )}
                <select
                  className="select"
                  style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                  value=""
                  onChange={(e) => e.target.value && handleAddCollectionOnDetail(Number(e.target.value))}
                >
                  <option value="">+ 加入合集...</option>
                  {collections
                    .filter((c) => !detail.asset.collection_ids.includes(c.id))
                    .map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                </select>
              </div>

              {/* Dynamic Template Custom Fields & Entity Binding */}
              {activeTemplate && activeTemplate.fields.length > 0 && (
                <div className="flat-section">
                  <div className="flat-label">{activeTemplate.name} · 专属字段</div>
                  {activeTemplate.fields.map((f) => (
                    <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>{f.label}</span>
                      <input
                        className="input"
                        style={{ padding: '4px 8px', fontSize: 12 }}
                        placeholder={f.placeholder}
                        value={customFields[f.key] || ''}
                        onChange={(e) => setCustomFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                        onBlur={() => {
                          if (!detail) return;
                          api
                            .saveAssetCustomFields(detail.asset.id, activeTemplate.slug, customFields)
                            .then(() => onNotify(`已保存「${f.label}」`));
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}

              {/* Characters (Anime) OR Generic Template Entities (Fashion/Arch/Product/Custom) */}
              {isAnimeMode ? (
                <div className="flat-section">
                  <div className="flat-label">关联主角</div>
                  {detail.asset.characters.length > 0 && (
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {detail.asset.characters.map((ch) => (
                        <span key={ch.id} className="tag-pill">
                          {ch.code} {ch.name_zh}
                          <button onClick={() => handleRemoveCharOnDetail(ch.id)}><X size={10} /></button>
                        </span>
                      ))}
                    </div>
                  )}
                  <select
                    className="select"
                    style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                    value=""
                    onChange={(e) => e.target.value && handleAddCharOnDetail(Number(e.target.value))}
                  >
                    <option value="">+ 关联主角...</option>
                    {characters
                      .filter((c) => !detail.asset.characters.some((x) => x.id === c.id))
                      .map((c) => (
                        <option key={c.id} value={c.id}>{c.code} {c.name_zh} ({c.name_en})</option>
                      ))}
                  </select>
                </div>
              ) : (
                <div className="flat-section">
                  <div className="flat-label">关联{activeTemplate?.entity_label}</div>
                  {assetEntityIds.length > 0 && (
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {assetEntityIds.map((eid) => {
                        const ent = templateEntities.find((x) => x.id === eid);
                        if (!ent) return null;
                        return (
                          <span key={eid} className="tag-pill">
                            {ent.name}
                            <button
                              onClick={async () => {
                                await api.updateEntityAssets(eid, [detail.asset.id], 'remove');
                                setAssetEntityIds((prev) => prev.filter((x) => x !== eid));
                                onRefreshEntities();
                              }}
                            >
                              <X size={10} />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <select
                    className="select"
                    style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                    value=""
                    onChange={async (e) => {
                      if (!e.target.value) return;
                      const eid = Number(e.target.value);
                      await api.updateEntityAssets(eid, [detail.asset.id], 'add');
                      setAssetEntityIds((prev) => (prev.includes(eid) ? prev : [...prev, eid]));
                      onRefreshEntities();
                      onNotify(`已关联${activeTemplate?.entity_label}`);
                    }}
                  >
                    <option value="">+ 关联{activeTemplate?.entity_label}...</option>
                    {templateEntities
                      .filter((ent) => !assetEntityIds.includes(ent.id))
                      .map((ent) => (
                        <option key={ent.id} value={ent.id}>{ent.code ? `${ent.code} ` : ''}{ent.name}</option>
                      ))}
                  </select>
                </div>
              )}

              {/* Stack Siblings */}
              {detail.stack_siblings.length > 1 && (
                <div className="flat-section">
                  <div className="flat-label">
                    <span>同组演进 ({detail.stack_siblings.length})</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                    {detail.stack_siblings.map((sib) => (
                      <div
                        key={sib.id}
                        onClick={() => loadDetail(sib.id)}
                        style={{
                          width: 78,
                          flexShrink: 0,
                          cursor: 'pointer',
                          border: sib.id === detail.asset.id ? '1px solid var(--accent)' : '1px solid var(--border)',
                          borderRadius: 6,
                          overflow: 'hidden',
                        }}
                      >
                        <img src={sib.thumb_url} style={{ width: '100%', height: 44, objectFit: 'cover', display: 'block' }} />
                        <div style={{ padding: '2px 4px', fontSize: 10 }}>V{sib.version_num}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Collapsible Prompt & Note & Aliases */}
              <details className="flat-section">
                <summary className="flat-label" style={{ cursor: 'pointer' }}>
                  <span>Prompt 与备注 ({detail.prompts.length})</span>
                </summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                  <input
                    className="input"
                    style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
                    placeholder="迭代备注（失焦自动保存）"
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    onBlur={() => {
                      if (noteInput !== detail.asset.iteration_note) {
                        api.updateAsset(detail.asset.id, { iteration_note: noteInput }).then((d) => {
                          setDetail(d);
                          onNotify('备注已保存');
                        });
                      }
                    }}
                  />
                  {detail.prompts.slice(0, 2).map((p) => (
                    <div key={p.id} className="mono" style={{ background: 'var(--bg)', padding: 6, borderRadius: 6, maxHeight: 100, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                      {p.prompt_text}
                    </div>
                  ))}
                  <textarea
                    className="textarea"
                    rows={2}
                    placeholder="补充 Prompt，点击下方写入..."
                    value={newPrompt}
                    onChange={(e) => setNewPrompt(e.target.value)}
                  />
                  {newPrompt.trim() && (
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        const d = await api.addPrompt(detail.asset.id, { prompt_text: newPrompt.trim() });
                        setDetail(d);
                        setNewPrompt('');
                        onNotify('Prompt 已写入');
                      }}
                    >
                      写入 Prompt
                    </button>
                  )}
                </div>
              </details>

              <details className="flat-section">
                <summary className="flat-label" style={{ cursor: 'pointer' }}>
                  <span>磁盘路径与副本 ({detail.aliases.length})</span>
                </summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                  {detail.aliases.map((al) => (
                    <div key={al.id} className="mono" style={{ fontSize: 10, wordBreak: 'break-all', color: al.is_archived_copy ? 'var(--accent-2)' : 'var(--text-muted)' }}>
                      {al.is_archived_copy ? '[归集] ' : '[原档] '}
                      {al.file_path}
                    </div>
                  ))}
                </div>
              </details>
            </>
          )}
        </aside>
      )}

      {/* SPACEBAR QUICK LOOK LIGHTBOX */}
      {lightboxAsset && (
        <div className="lightbox-backdrop" onClick={() => setLightboxId(null)}>
          <div className="lightbox-header" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <b>{lightboxAsset.filename}</b>
              <span className="chip">{assetSizeLabel(lightboxAsset)}</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} title="快捷评分 (1-5)">
                {[1, 2, 3, 4, 5].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={async () => {
                      const next = s === lightboxAsset.rating ? 0 : s;
                      const d = await api.updateAsset(lightboxAsset.id, { rating: next });
                      setDetail(d);
                      loadAssets();
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      cursor: 'pointer',
                      padding: '0 1px',
                      fontSize: 15,
                      color: s <= lightboxAsset.rating ? '#fbbf24' : '#475569',
                    }}
                  >
                    ★
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }} title="颜色标签 (6-9 / 0清除)">
                {BRIDGE_COLOR_LABELS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    title={c.name}
                    onClick={async () => {
                      const next = lightboxAsset.color_label === c.key ? '' : c.key;
                      const d = await api.updateAsset(lightboxAsset.id, { color_label: next });
                      setDetail(d);
                      loadAssets();
                    }}
                    style={{
                      width: 13,
                      height: 13,
                      borderRadius: '50%',
                      background: c.hex,
                      border: lightboxAsset.color_label === c.key ? '2px solid #fff' : 'none',
                      opacity: lightboxAsset.color_label === c.key ? 1 : 0.45,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  />
                ))}
              </div>
              <button
                className={`btn btn-sm ${lightboxAsset.status === 'final' ? 'btn-primary' : ''}`}
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={async () => {
                  const next = lightboxAsset.status === 'final' ? 'draft' : 'final';
                  const d = await api.updateAsset(lightboxAsset.id, { status: next });
                  setDetail(d);
                  loadAssets();
                  onRefreshAll();
                }}
              >
                {lightboxAsset.status === 'final' ? '★ 定稿' : '设为定稿'}
              </button>
              <span className="chip" style={{ color: statusColor(lightboxAsset.status) }}>
                {statusLabel(lightboxAsset.status)}
              </span>
              <button
                className="btn btn-sm"
                style={{
                  padding: '2px 8px',
                  fontSize: 11,
                  color: lightboxAsset.status === 'rejected' ? 'var(--danger)' : undefined,
                }}
                title="标为废弃：只是打标记，文件不会被删除；之后可在「已标废弃」里统一移入待删除区"
                onClick={async () => {
                  const d = await api.updateAsset(lightboxAsset.id, { status: 'rejected', reviewed: 1 });
                  setDetail(d);
                  loadAssets();
                  onRefreshAll();
                  onNotify('已标为废弃（文件未删除）');
                }}
              >
                {lightboxAsset.status === 'rejected' ? '已标废弃' : '标为废弃'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>←/→ 切图 · 1-5 打星 · 6-9 标色 · F 定稿 · X 标废弃 · Esc 退出</span>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const id = lightboxAsset.id;
                  setLightboxId(null);
                  onOpenLineage(id);
                }}
              >
                <GitBranch size={13} /> 演进对比台
              </button>
              <button className="icon-btn" onClick={() => setLightboxId(null)}><X size={16} /></button>
            </div>
          </div>
          <div className="lightbox-body" onClick={(e) => e.stopPropagation()}>
            <button
              className="lightbox-nav"
              style={{ left: 20 }}
              onClick={() => {
                const idx = items.findIndex((x) => x.id === lightboxAsset.id);
                if (idx > 0) {
                  const id = items[idx - 1].id;
                  loadDetail(id);
                  setLightboxId(id);
                }
              }}
            >
              <ChevronLeft size={22} />
            </button>
            <div
              style={{ flex: 1, overflow: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}
              onWheel={(e) => {
                if (isPreviewableDocument(lightboxAsset)) return;
                e.preventDefault();
                setLightboxZoom((z) => Math.min(4, Math.max(0.5, Number((z + (e.deltaY < 0 ? 0.2 : -0.2)).toFixed(2)))));
              }}
            >
              {isPreviewableDocument(lightboxAsset) ? (
                <div style={{ width: '100%', height: '100%', display: 'flex', padding: 14, boxSizing: 'border-box' }}>
                  <DocumentPreview
                    path={lightboxAsset.primary_path}
                    filename={lightboxAsset.filename}
                  />
                </div>
              ) : (
                <img
                  src={lightboxAsset.raw_url}
                  alt={lightboxAsset.filename}
                  style={{ transform: `scale(${lightboxZoom})`, transition: 'transform 100ms ease', cursor: lightboxZoom > 1 ? 'zoom-out' : 'zoom-in' }}
                  onClick={() => setLightboxZoom((z) => (z > 1 ? 1 : 2))}
                />
              )}
              {!isPreviewableDocument(lightboxAsset) && (
                <div
                  style={{
                    position: 'fixed',
                    bottom: 22,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    display: 'flex',
                    gap: 6,
                    padding: '5px 10px',
                    borderRadius: 999,
                    background: 'rgba(15,18,26,0.88)',
                    border: '1px solid rgba(255,255,255,0.14)',
                    fontSize: 12,
                    zIndex: 110,
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button className="btn btn-sm" onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}>−</button>
                  <span className="mono" style={{ padding: '0 6px', lineHeight: '24px' }}>{Math.round(lightboxZoom * 100)}%</span>
                  <button className="btn btn-sm" onClick={() => setLightboxZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}>+</button>
                  <button className="btn btn-sm" onClick={() => setLightboxZoom(1)}>适配</button>
                </div>
              )}
            </div>
            <button
              className="lightbox-nav"
              style={{ right: 20 }}
              onClick={() => {
                const idx = items.findIndex((x) => x.id === lightboxAsset.id);
                if (idx >= 0 && idx < items.length - 1) {
                  const id = items[idx + 1].id;
                  loadDetail(id);
                  setLightboxId(id);
                  setLightboxZoom(1);
                }
              }}
            >
              <ChevronRight size={22} />
            </button>
          </div>
        </div>
      )}
      {ctxMenu && (() => {
        const cfg = buildLibraryContextMenu(ctxMenu.asset);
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

      {/* v1.8 逐张审阅面板（业主自己一张张看、一张张标记） */}
      {reviewOpen && (
        <ReviewSession
          onClose={() => setReviewOpen(false)}
          onNotify={onNotify}
          onRefreshAll={onRefreshAll}
          onReviewed={() => {
            loadAssets();
            void loadPendingDeletes();
            // v1.8 修复：必须同时刷新 summary，否则侧栏「未审阅/已审阅/已标废弃」计数停在旧值
            onRefreshAll();
          }}
        />
      )}

      {/* v1.10 路径设置面板 */}
      {showPathSettings && (
        <PathSettingsPanel
          onClose={() => setShowPathSettings(false)}
          onNotify={onNotify}
          onChanged={() => {
            loadAssets();
            loadExtOptions();
          }}
        />
      )}

      {batchRenameAssets && (
        <BatchRenameModal
          items={batchRenameAssets.map((a) => ({ path: a.primary_path, filename: a.filename }))}
          onConfirm={async (renames) => {
            try {
              const res = await api.batchRenameFs(renames);
              loadAssets();
              onRefreshAll();
              onNotify(`批量重命名完成：成功 ${res.renamed_count} 项${res.errors.length ? `，失败 ${res.errors.length} 项` : ''}`);
            } catch (err) {
              onNotify(`批量重命名失败: ${err}`);
            }
          }}
          onClose={() => setBatchRenameAssets(null)}
        />
      )}

      {compareAssets && (
        <CompareReviewModal
          items={compareAssets.map((c) => items.find((i) => i.id === c.id) || c)}
          onRate={async (id, rating) => {
            await api.updateAsset(id, { rating });
            loadAssets();
          }}
          onColorLabel={async (id, color_label) => {
            await api.updateAsset(id, { color_label });
            loadAssets();
          }}
          onToggleFinal={async (id, cur) => {
            await api.updateAsset(id, { status: cur === 'final' ? 'draft' : 'final' });
            loadAssets();
            onRefreshAll();
          }}
          onClose={() => setCompareAssets(null)}
        />
      )}

      {renameTarget && (
        <RenameModal
          currentName={renameTarget.filename}
          onConfirm={async (newName) => {
            try {
              const res = await api.renameFs(renameTarget.primary_path, newName);
              loadAssets();
              if (activeId === renameTarget.id) loadDetail(renameTarget.id);
              onRefreshAll();
              onNotify(`已重命名为「${res.new_name}」`);
            } catch (err) {
              onNotify(`重命名失败: ${err}`);
            }
          }}
          onClose={() => setRenameTarget(null)}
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
            try {
              if (transferModal.mode === 'move') {
                const res = await api.moveFs(paths, destDir);
                onNotify(`已移动 ${res.moved_count} 个文件${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
                if (res.moved_count > 0) {
                  applyLocalRemoval(transferModal.assets.map((a) => a.id));
                  void reconcileAfterDelete();
                }
              } else {
                const res = await api.copyFs(paths, destDir);
                onNotify(`已复制 ${res.copied_count} 个文件${res.errors.length ? `（${res.errors.length} 项失败）` : ''}`);
              }
              setCheckedIds([]);
              onRefreshAll();
            } catch (err) {
              onNotify(`${transferModal.mode === 'move' ? '移动' : '复制'}失败: ${err}`);
            }
          }}
          onClose={() => setTransferModal(null)}
        />
      )}
    </div>
  );
};
