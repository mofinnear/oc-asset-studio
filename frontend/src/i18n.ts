export type Lang = 'zh-CN' | 'en' | 'ja';

export type WorkspacePresetId =
  | 'anime_oc'
  | 'universal'
  | 'fashion'
  | 'product'
  | 'architecture'
  | 'level_design';

export interface WorkspacePreset {
  id: WorkspacePresetId;
  labels: Record<Lang, string>;
  showRosterAndLineage: boolean;
}

export const WORKSPACE_PRESETS: WorkspacePreset[] = [
  {
    id: 'anime_oc',
    labels: { 'zh-CN': '动漫 / OC 创作', en: 'Anime / OC', ja: 'アニメ・OC制作' },
    showRosterAndLineage: true,
  },
  {
    id: 'universal',
    labels: { 'zh-CN': '通用多媒体', en: 'Universal Media', ja: '汎用メディア' },
    showRosterAndLineage: false,
  },
  {
    id: 'fashion',
    labels: { 'zh-CN': '服装设计', en: 'Fashion Design', ja: 'ファッション' },
    showRosterAndLineage: false,
  },
  {
    id: 'product',
    labels: { 'zh-CN': '产品 / 工业设计', en: 'Product Design', ja: 'プロダクト' },
    showRosterAndLineage: false,
  },
  {
    id: 'architecture',
    labels: { 'zh-CN': '建筑 / 室内设计', en: 'Arch & Interior', ja: '建築・インテリア' },
    showRosterAndLineage: false,
  },
  {
    id: 'level_design',
    labels: { 'zh-CN': '游戏地编 / 关卡', en: 'Level / Env Art', ja: 'レベルデザイン' },
    showRosterAndLineage: false,
  },
];

const DICT: Record<Lang, Record<string, string>> = {
  'zh-CN': {
    nav_bridge: '文件浏览',
    nav_library: '素材库',
    nav_roster: '角色图鉴',
    nav_lineage: '演进对比台',
    nav_ingest: '扫描打包',
    ai_assistant: 'AI 管家',
    quick_access: '快速访问',
    volumes: '磁盘与卷',
    pinned: '常用目录',
    sync_manifest: '同步清单 .studio-index.md',
    index_folder: '加入素材库',
    new_folder: '新建文件夹',
    open_os: '默认程序打开',
    reveal_os: '在系统文件管理器显示',
    copy_path: '复制路径',
    folders_count: '个文件夹',
    files_count: '个文件',
    empty_dir: '当前目录为空',
    view_masonry: '瀑布流',
    view_grid: '网格',
    view_filmstrip: '胶片条 (Bridge)',
    view_list: '详细列表',
    col_name: '名称',
    col_type: '类型',
    col_size: '大小',
    col_modified: '修改时间',
    col_rating: '星级',
    col_tags: '标签',
  },
  en: {
    nav_bridge: 'Explorer',
    nav_library: 'Library',
    nav_roster: 'Characters',
    nav_lineage: 'Lineage',
    nav_ingest: 'Ingest & Pack',
    ai_assistant: 'AI Agent',
    quick_access: 'Quick Access',
    volumes: 'Drives & Volumes',
    pinned: 'Pinned Folders',
    sync_manifest: 'Sync .studio-index.md',
    index_folder: 'Index Folder',
    new_folder: 'New Folder',
    open_os: 'Open Default App',
    reveal_os: 'Reveal in Finder / Explorer',
    copy_path: 'Copy Path',
    folders_count: 'folders',
    files_count: 'files',
    empty_dir: 'This folder is empty',
    view_masonry: 'Masonry',
    view_grid: 'Grid',
    view_filmstrip: 'Filmstrip',
    view_list: 'List',
    col_name: 'Name',
    col_type: 'Kind',
    col_size: 'Size',
    col_modified: 'Modified',
    col_rating: 'Rating',
    col_tags: 'Tags',
  },
  ja: {
    nav_bridge: 'ファイル',
    nav_library: 'ライブラリ',
    nav_roster: 'キャラ図鑑',
    nav_lineage: '履歴比較',
    nav_ingest: 'スキャン',
    ai_assistant: 'AIアシスタント',
    quick_access: 'クイックアクセス',
    volumes: 'ドライブ・ボリューム',
    pinned: 'ピン留め',
    sync_manifest: '目録 .studio-index.md 同期',
    index_folder: 'ライブラリに追加',
    new_folder: '新規フォルダ',
    open_os: '既定アプリで開く',
    reveal_os: 'Finder / Explorer で表示',
    copy_path: 'パスをコピー',
    folders_count: 'フォルダ',
    files_count: 'ファイル',
    empty_dir: 'フォルダは空です',
    view_masonry: 'メイソンリー',
    view_grid: 'グリッド',
    view_filmstrip: 'フィルムストリップ',
    view_list: 'リスト',
    col_name: '名前',
    col_type: '種類',
    col_size: 'サイズ',
    col_modified: '更新日時',
    col_rating: '評価',
    col_tags: 'タグ',
  },
};

export function t(lang: Lang, key: string): string {
  return DICT[lang]?.[key] ?? DICT['zh-CN'][key] ?? key;
}

export function detectInitialLang(): Lang {
  const saved = localStorage.getItem('studio_lang') as Lang | null;
  if (saved && DICT[saved]) return saved;
  const nav = (navigator.language || '').toLowerCase();
  if (nav.startsWith('ja')) return 'ja';
  if (nav.startsWith('en')) return 'en';
  return 'zh-CN';
}
