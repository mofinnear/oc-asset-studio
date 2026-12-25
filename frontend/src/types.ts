export interface SummaryStats {
  total_assets: number;
  final_assets: number;
  untagged_assets: number;
  duplicate_assets: number;
  pending_delete_assets: number;
  total_aliases: number;
  duplicate_copies: number;
  total_characters: number;
  total_prompts: number;
  total_edges: number;
  total_packs: number;
  total_tags: number;
  total_collections: number;
  /** v1.8：已被业主显式判定过的素材数（reviewed=1） */
  reviewed_assets: number;
  /** v1.8：尚未判定过的素材数（reviewed=0） */
  unreviewed_assets: number;
  /** v1.8：已标记为「废弃」的素材数（status='rejected'） */
  rejected_assets: number;
}

export interface AgentProvider {
  id: number;
  name: string;
  provider_kind: string;
  api_format: string;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_masked: string;
  is_active: boolean;
}

export interface PendingDeleteItem {
  id: number;
  asset_id: number;
  filename: string;
  thumb_url: string;
  original_path: string;
  trash_path: string;
  reason: string;
  requested_by: string;
  created_at: string;
}

export interface AgentChatMessage {
  role: 'user' | 'assistant';
  content: string;
  traces?: { tool: string; args: unknown; result_summary: string }[];
  meta?: string;
}

export interface AgentChatResp {
  reply: string;
  provider_name: string;
  model: string;
  tool_traces: { tool: string; args: unknown; result_summary: string }[];
}

export interface TemplateFieldDef {
  key: string;
  label: string;
  placeholder: string;
}

export interface WorkspaceTemplate {
  id: number;
  slug: string;
  name: string;
  hub_title: string;
  entity_label: string;
  compare_title: string;
  default_view: string;
  is_builtin: boolean;
  enabled: boolean;
  fields: TemplateFieldDef[];
  entity_count: number;
}

export interface TemplateEntityItem {
  id: number;
  template_slug: string;
  code: string;
  name: string;
  subtitle: string;
  cover_asset_id: number | null;
  cover_thumb: string | null;
  attrs: Record<string, string>;
  notes: string;
  asset_count: number;
}

export interface TagItem {
  id: number;
  name: string;
  color: string;
  group_name: string;
  asset_count: number;
}

export interface TagBrief {
  id: number;
  name: string;
  color: string;
}

export interface AiTagItem {
  id: number;
  asset_id: number;
  name: string;
  confidence: number;
  status: 'pending' | 'verified';
  model_name: string;
}

export interface AiTagSummary {
  name: string;
  asset_count: number;
  verified_count: number;
}

export interface CollectionItem {
  id: number;
  name: string;
  description: string;
  color: string;
  asset_count: number;
  cover_thumb: string | null;
  created_at: string;
}

export interface ScanStats {
  scanned_files: number;
  new_assets: number;
  dedup_aliases: number;
  prompts_imported: number;
  lineage_edges_created: number;
  characters_synced: number;
  elapsed_ms: number;
}

export interface ScanRoot {
  id: number;
  path: string;
  label: string;
  enabled: boolean;
  /** 是否穿透子文件夹（true=递归扫描，false=只看本层） */
  recursive: boolean;
  last_scanned_at: string | null;
}

/** 扩展名统计条目：ext 为小写扩展名，无扩展名文件归入空串 */
export interface ExtensionCount {
  ext: string;
  count: number;
}

/** 扫描根下已索引素材的类型构成 */
export interface ScanRootStats {
  total: number;
  by_kind: Array<{ media_kind: string; count: number }>;
}

/** v1.12：批量统计条目（一次请求拿回所有扫描根的统计） */
export interface ScanRootStatsItem extends ScanRootStats {
  id: number;
}

/** v1.14：一次磁盘对账的结果 */
export interface ReconcileReport {
  ok: boolean;
  scanned_assets: number;
  checked_paths: number;
  hidden: number;
  restored: number;
  aliases_marked_missing: number;
  aliases_marked_present: number;
  unknown_paths: number;
  skipped_volumes: string[];
  visible_after: number;
  duration_ms: number;
  message: string;
}

export interface CharacterBrief {
  id: number;
  code: string;
  slug: string;
  name_zh: string;
  name_en: string;
}

export interface CharacterItem {
  id: number;
  code: string;
  slug: string;
  name_zh: string;
  name_en: string;
  archetype: string;
  visual_hooks: string;
  outfit: string;
  scene_fit: string;
  palette: string[];
  baseline_prompt: string;
  negative_prompt: string;
  canonical_asset_id: number | null;
  canonical_thumb: string | null;
  canonical_path: string | null;
  sheet_count: number;
  wallpaper_count: number;
  total_assets: number;
  notes: string;
}

export interface AssetItem {
  id: number;
  sha256: string;
  primary_path: string;
  filename: string;
  folder_name: string;
  width: number;
  height: number;
  aspect_ratio: string;
  file_size: number;
  media_kind: string;
  asset_type: string;
  style_line: string;
  engine: string;
  status: string;
  rating: number;
  color_label?: string;
  stack_key: string;
  version_num: number;
  stack_count: number;
  iteration_note: string;
  dominant_colors: string[];
  thumb_url: string;
  raw_url: string;
  alias_count: number;
  has_prompt: boolean;
  characters: CharacterBrief[];
  tags: TagBrief[];
  ai_tags: AiTagItem[];
  collection_ids: number[];
  created_at: string;
  /** v1.8：1=业主已显式判定过（保留/废弃）；0=尚未判定。翻看不自动置位。 */
  reviewed: number;
  on_disk?: boolean;
  shot_id?: string;
  project_name?: string;
  is_canonical?: boolean;
  prev_canonical_asset_id?: number | null;
}

export interface AssetAlias {
  id: number;
  file_path: string;
  folder_name: string;
  is_archived_copy: boolean;
  exists_on_disk: boolean;
}

export interface PromptRecord {
  id: number;
  asset_id: number;
  prompt_text: string;
  negative_prompt: string;
  model_name: string;
  seed: string;
  source_doc: string;
  created_at: string;
}

export interface LineageLinkNode {
  edge_id: number;
  relation_type: string;
  note: string;
  asset: AssetItem;
}

export interface AssetDetail {
  asset: AssetItem;
  aliases: AssetAlias[];
  prompts: PromptRecord[];
  parents: LineageLinkNode[];
  children: LineageLinkNode[];
  stack_siblings: AssetItem[];
}

export interface LineageEdgeDto {
  id: number;
  parent_asset_id: number;
  child_asset_id: number;
  relation_type: string;
  note: string;
}

export interface LineageGraph {
  focus_asset_id: number;
  nodes: AssetItem[];
  edges: LineageEdgeDto[];
}

export interface PackRecord {
  id: number;
  master_asset_id: number | null;
  title: string;
  slug: string;
  output_dir: string;
  status: string;
  log_text: string;
  created_at: string;
}

export interface WorldMemberItem {
  character_id: number;
  code: string;
  name_zh: string;
  name_en: string;
  archetype: string;
  canonical_asset_id: number | null;
  canonical_thumb: string | null;
  palette: string[];
  faction: string;
  role_in_world: string;
}

export interface WorldLocationItem {
  id: number;
  world_id: number;
  world_name: string;
  world_line_code: string;
  name: string;
  description: string;
  atmosphere: string;
  asset_id: number | null;
  thumb_url: string | null;
}

export interface CharacterRelationItem {
  id: number;
  world_id: number;
  from_character_id: number;
  from_name: string;
  to_character_id: number;
  to_name: string;
  relation_label: string;
  note: string;
  color: string;
}

export interface WorldSummary {
  id: number;
  name: string;
  era: string;
  environment_desc: string;
  art_direction: string;
  palette: string[];
  cover_asset_id: number | null;
  cover_thumb: string | null;
  notes: string;
  member_count: number;
  location_count: number;
  relation_count: number;
  member_previews: WorldMemberItem[];
}

export interface WorldDetail {
  world: WorldSummary;
  members: WorldMemberItem[];
  locations: WorldLocationItem[];
  relations: CharacterRelationItem[];
  assets: AssetItem[];
}

export interface CharacterWorldContext {
  worlds: WorldSummary[];
  relations: CharacterRelationItem[];
  locations: WorldLocationItem[];
}

export interface ProvenanceStageCounts {
  explore: number;
  candidate: number;
  selected: number;
  discarded: number;
}

export interface ProvenanceEvidenceCounts {
  full: number;
  partial: number;
  none: number;
}

export interface ProvenanceOverview {
  character_count: number;
  assets_with_process: number;
  library_asset_total: number;
  library_coverage_percent: number;
  session_count: number;
  stages: ProvenanceStageCounts;
  evidence: ProvenanceEvidenceCounts;
  evidence_coverage_percent: number;
  prompt_covered: number;
  generated_at: string;
}

export interface ProvenanceSession {
  id: number;
  slug: string;
  title: string;
  batch_dir: string;
  world_line_code: string;
  scope: string;
  tool_chain: string;
  started_at: string;
  ended_at: string;
  notes: string;
  created_at: string;
  asset_count: number;
  character_count: number;
}

export interface ProvenanceCharacterSummary {
  character_id: number;
  code: string;
  slug: string;
  name_zh: string;
  name_en: string;
  archetype: string;
  world_line_code: string;
  world_names: string[];
  canonical_asset_id: number | null;
  asset_total: number;
  stages: ProvenanceStageCounts;
  evidence: ProvenanceEvidenceCounts;
  prompt_covered: number;
  lineage_covered: number;
  session_count: number;
  sessions: string[];
  first_asset_at: string;
  last_asset_at: string;
}

export interface ProvenancePromptItem {
  prompt_text: string;
  negative_prompt?: string;
  model_name?: string;
  seed?: string;
  source_doc?: string;
  created_at?: string;
}

export interface ProvenanceEntry {
  asset_id: number;
  filename: string;
  primary_path: string;
  folder_name: string;
  sha256: string;
  asset_type: string;
  engine: string;
  status: string;
  version_num: number;
  stage: 'explore' | 'candidate' | 'selected' | 'discarded' | string;
  stage_label: string;
  evidence: 'full' | 'partial' | 'none' | string;
  evidence_label: string;
  iteration_note: string;
  selected_reason: string;
  created_at: string;
  recorded_at: string;
  updated_at: string;
  session_id: number | null;
  session_slug: string;
  session_title: string;
  prompt_count: number;
  lineage_in: number;
  lineage_out: number;
  prompts: ProvenancePromptItem[];
  is_canonical: boolean;
  thumb_rel: string;
}

export interface ProvenanceLineageLink {
  edge_id: number;
  direction: 'parent' | 'child' | string;
  relation_type: string;
  note: string;
  asset_id: number;
  filename: string;
  sha256: string;
  primary_path: string;
  scope: 'character' | 'roster' | 'outside' | string;
  in_scope: boolean;
}

export interface ProvenanceCharacterDetail {
  summary: ProvenanceCharacterSummary;
  entries: ProvenanceEntry[];
  lineage_links: ProvenanceLineageLink[];
  disclosure: string[];
}

export interface TopicItem {
  id: number;
  character_id: number;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  asset_count: number;
  cover_thumb: string | null;
}

export interface TopicAssetEntry {
  asset_id: number;
  version_num: number;
  note: string;
  added_at: string;
  filename: string;
  primary_path: string;
  thumb_url: string;
  raw_url: string;
  width: number;
  height: number;
  sha256: string;
  created_at: string;
}

export interface AssetTopicDetail {
  id: number;
  character_id: number;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  entries: TopicAssetEntry[];
}
