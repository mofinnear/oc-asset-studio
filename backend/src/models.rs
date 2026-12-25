use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanStats {
    pub scanned_files: usize,
    pub new_assets: usize,
    pub dedup_aliases: usize,
    pub prompts_imported: usize,
    pub lineage_edges_created: usize,
    pub characters_synced: usize,
    /// 被识别为媒体附属说明文件（sidecar）而未入库的文档数量
    pub excluded_sidecar_documents: usize,
    pub elapsed_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SummaryStats {
    pub total_assets: i64,
    pub final_assets: i64,
    pub untagged_assets: i64,
    pub duplicate_assets: i64,
    pub pending_delete_assets: i64,
    pub total_aliases: i64,
    pub duplicate_copies: i64,
    pub total_characters: i64,
    pub total_prompts: i64,
    pub total_edges: i64,
    pub total_packs: i64,
    pub total_tags: i64,
    pub total_collections: i64,
    /// v1.8 审阅统计
    pub reviewed_assets: i64,
    pub unreviewed_assets: i64,
    pub rejected_assets: i64,
}

/// v1.14：一次磁盘对账的结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReconcileReport {
    pub ok: bool,
    /// 参与本轮判定的素材条数
    pub scanned_assets: i64,
    /// 实际 stat 过的路径条数
    pub checked_paths: i64,
    /// 本轮由「在盘上」变成「不在盘上」的素材条数
    pub hidden: i64,
    /// 本轮由「不在盘上」变回「在盘上」的素材条数
    pub restored: i64,
    /// 本轮被标记为「文件已不在」的副本（alias）条数
    pub aliases_marked_missing: i64,
    /// 本轮被标记为「文件确实在」的副本（alias）条数
    pub aliases_marked_present: i64,
    /// 判定不出来（盘没插 / 无权限）的路径条数
    pub unknown_paths: i64,
    /// 被整体跳过的卷（例如盘没插上）
    pub skipped_volumes: Vec<String>,
    /// 对账后素材库里「可见」的素材条数
    pub visible_after: i64,
    pub duration_ms: u128,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagItem {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub group_name: String,
    pub asset_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagBrief {
    pub id: i64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTagItem {
    pub id: i64,
    pub asset_id: i64,
    pub name: String,
    pub confidence: f64,
    pub status: String, // "pending" | "verified"
    pub model_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTagSummary {
    pub name: String,
    pub asset_count: i64,
    pub verified_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionItem {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub color: String,
    pub asset_count: i64,
    pub cover_thumb: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanRoot {
    pub id: i64,
    pub path: String,
    pub label: String,
    pub enabled: bool,
    /// v1.10：是否穿透子文件夹。1 = 递归扫描子目录；0 = 只看本层。
    pub recursive: bool,
    pub last_scanned_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterBrief {
    pub id: i64,
    pub code: String,
    pub slug: String,
    pub name_zh: String,
    pub name_en: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterItem {
    pub id: i64,
    pub code: String,
    pub slug: String,
    pub name_zh: String,
    pub name_en: String,
    pub archetype: String,
    pub visual_hooks: String,
    pub outfit: String,
    pub scene_fit: String,
    pub palette: Vec<String>,
    pub baseline_prompt: String,
    pub negative_prompt: String,
    pub canonical_asset_id: Option<i64>,
    pub canonical_thumb: Option<String>,
    pub canonical_path: Option<String>,
    pub sheet_count: i64,
    pub wallpaper_count: i64,
    pub total_assets: i64,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetAlias {
    pub id: i64,
    pub file_path: String,
    pub folder_name: String,
    pub is_archived_copy: bool,
    pub exists_on_disk: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PromptRecord {
    pub id: i64,
    pub asset_id: i64,
    pub prompt_text: String,
    pub negative_prompt: String,
    pub model_name: String,
    pub seed: String,
    pub source_doc: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetItem {
    pub id: i64,
    pub sha256: String,
    pub primary_path: String,
    pub filename: String,
    pub folder_name: String,
    pub width: i64,
    pub height: i64,
    pub aspect_ratio: String,
    pub file_size: i64,
    pub media_kind: String,
    pub asset_type: String,
    pub style_line: String,
    pub engine: String,
    pub status: String,
    pub rating: i64,
    pub color_label: String,
    /// v1.8：1 = 业主已经判定过（保留或废弃）；0 = 还没判定
    pub reviewed: i64,
    pub on_disk: bool,
    pub shot_id: String,
    pub project_name: String,
    pub is_canonical: bool,
    pub prev_canonical_asset_id: Option<i64>,
    pub stack_key: String,
    pub version_num: i64,
    pub stack_count: i64,
    pub iteration_note: String,
    pub dominant_colors: Vec<String>,
    pub thumb_url: String,
    pub raw_url: String,
    pub alias_count: i64,
    pub has_prompt: bool,
    pub characters: Vec<CharacterBrief>,
    pub tags: Vec<TagBrief>,
    pub ai_tags: Vec<AiTagItem>,
    pub collection_ids: Vec<i64>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssetDetail {
    pub asset: AssetItem,
    pub aliases: Vec<AssetAlias>,
    pub prompts: Vec<PromptRecord>,
    pub parents: Vec<LineageLinkNode>,
    pub children: Vec<LineageLinkNode>,
    pub stack_siblings: Vec<AssetItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineageLinkNode {
    pub edge_id: i64,
    pub relation_type: String,
    pub note: String,
    pub asset: AssetItem,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineageEdgeDto {
    pub id: i64,
    pub parent_asset_id: i64,
    pub child_asset_id: i64,
    pub relation_type: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineageGraph {
    pub focus_asset_id: i64,
    pub nodes: Vec<AssetItem>,
    pub edges: Vec<LineageEdgeDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackRecord {
    pub id: i64,
    pub master_asset_id: Option<i64>,
    pub title: String,
    pub slug: String,
    pub output_dir: String,
    pub status: String,
    pub log_text: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateAssetReq {
    pub asset_type: Option<String>,
    pub style_line: Option<String>,
    pub engine: Option<String>,
    pub status: Option<String>,
    pub rating: Option<i64>,
    pub color_label: Option<String>,
    pub stack_key: Option<String>,
    pub shot_id: Option<String>,
    pub project_name: Option<String>,
    pub is_canonical: Option<bool>,
    pub version_num: Option<i64>,
    pub iteration_note: Option<String>,
    /// v1.8：置 1 表示已判定；置 0 表示撤销判定
    pub reviewed: Option<i64>,
    pub character_ids: Option<Vec<i64>>,
    pub tag_ids: Option<Vec<i64>>,
    pub collection_ids: Option<Vec<i64>>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTagReq {
    pub name: String,
    pub color: Option<String>,
    pub group_name: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCollectionReq {
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CollectionAssetsReq {
    pub asset_ids: Vec<i64>,
    pub action: String, // "add" | "remove"
}

#[derive(Debug, Deserialize)]
pub struct ExportCollectionReq {
    pub folder_slug: Option<String>,
    pub rename_prefix: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BatchUpdateReq {
    pub asset_ids: Vec<i64>,
    pub add_tag_ids: Option<Vec<i64>>,
    pub remove_tag_ids: Option<Vec<i64>>,
    pub add_collection_id: Option<i64>,
    pub remove_collection_id: Option<i64>,
    pub add_character_ids: Option<Vec<i64>>,
    pub status: Option<String>,
    pub rating: Option<i64>,
    pub color_label: Option<String>,
    pub asset_type: Option<String>,
    pub stack_key: Option<String>,
    pub shot_id: Option<String>,
    pub project_name: Option<String>,
    /// v1.8：批量标记「已判定 / 未判定」
    pub reviewed: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AddPromptReq {
    pub prompt_text: String,
    pub negative_prompt: Option<String>,
    pub model_name: Option<String>,
    pub seed: Option<String>,
    pub source_doc: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AddLineageReq {
    pub parent_asset_id: i64,
    pub child_asset_id: i64,
    pub relation_type: String,
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BatchClaimReq {
    pub asset_ids: Vec<i64>,
    pub character_ids: Option<Vec<i64>>,
    pub parent_asset_id: Option<i64>,
    pub relation_type: Option<String>,
    pub asset_type: Option<String>,
    pub status: Option<String>,
    pub prompt_text: Option<String>,
    pub stack_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SafeRemoveReq {
    pub reason: String,
    pub remove_all_aliases: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct AddScanRootReq {
    pub path: String,
    pub label: Option<String>,
    /// v1.10：是否穿透子文件夹。缺省为 true（沿用旧行为：一直递归）。
    #[serde(default)]
    pub recursive: Option<bool>,
}

/// v1.10 路径设置：改扫描根的启用 / 穿透子文件夹 / 显示名。
#[derive(Debug, Deserialize)]
pub struct UpdateScanRootReq {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub recursive: Option<bool>,
    #[serde(default)]
    pub label: Option<String>,
}

/// v1.10：只扫某一个扫描根（不传则扫全部启用的根）。
#[derive(Debug, Default, Deserialize)]
pub struct TriggerScanReq {
    #[serde(default)]
    pub root_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct BuildPackReq {
    pub master_asset_id: i64,
    pub title: String,
    pub slug: String,
    pub iphone_asset_id: Option<i64>,
    pub ultrawide_asset_id: Option<i64>,
    pub brand: Option<String>,
    pub store_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProvider {
    pub id: i64,
    pub name: String,
    pub provider_kind: String, // openai | anthropic | gemini | deepseek | kimi | glm | minimax | opencode | custom
    pub api_format: String,    // openai_compat | anthropic
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
    pub api_key_masked: String,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct SaveAgentProviderReq {
    pub id: Option<i64>,
    pub name: String,
    pub provider_kind: String,
    pub api_format: String,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingDeleteItem {
    pub id: i64,
    pub asset_id: i64,
    pub filename: String,
    pub thumb_url: String,
    pub original_path: String,
    pub trash_path: String,
    pub reason: String,
    pub requested_by: String,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct AgentChatReq {
    pub message: String,
    pub provider_id: Option<i64>,
    pub history: Option<Vec<AgentChatMessage>>,
    pub lang: Option<String>,
    pub workspace_preset: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentToolTrace {
    pub tool: String,
    pub args: serde_json::Value,
    pub result_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentChatResp {
    pub reply: String,
    pub provider_name: String,
    pub model: String,
    pub tool_traces: Vec<AgentToolTrace>,
}

#[derive(Debug, Deserialize)]
pub struct StageDeleteReq {
    pub asset_ids: Vec<i64>,
    pub reason: String,
    pub requested_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateFieldDef {
    pub key: String,
    pub label: String,
    pub placeholder: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceTemplate {
    pub id: i64,
    pub slug: String,
    pub name: String,
    pub hub_title: String,
    pub entity_label: String,
    pub compare_title: String,
    pub default_view: String,
    pub is_builtin: bool,
    pub enabled: bool,
    pub fields: Vec<TemplateFieldDef>,
    pub entity_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct ToggleTemplateReq {
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct SaveTemplateReq {
    pub id: Option<i64>,
    pub slug: Option<String>,
    pub name: String,
    pub hub_title: String,
    pub entity_label: String,
    pub compare_title: Option<String>,
    pub default_view: Option<String>,
    pub fields: Vec<TemplateFieldDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateEntityItem {
    pub id: i64,
    pub template_slug: String,
    pub code: String,
    pub name: String,
    pub subtitle: String,
    pub cover_asset_id: Option<i64>,
    pub cover_thumb: Option<String>,
    pub attrs: serde_json::Value,
    pub notes: String,
    pub asset_count: i64,
}

#[derive(Debug, Deserialize)]
pub struct SaveEntityReq {
    pub id: Option<i64>,
    pub code: Option<String>,
    pub name: String,
    pub subtitle: Option<String>,
    pub cover_asset_id: Option<i64>,
    pub attrs: Option<serde_json::Value>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EntityAssetsReq {
    pub asset_ids: Vec<i64>,
    pub action: String, // "add" | "remove"
}

#[derive(Debug, Deserialize)]
pub struct SaveAssetCustomFieldsReq {
    pub template_slug: String,
    pub fields: serde_json::Value,
}

#[derive(Debug, Deserialize)]
pub struct TriggerAiTagReq {
    pub provider_id: Option<i64>,
    pub lang: Option<String>,
    pub workspace_preset: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BatchAiTagReq {
    pub asset_ids: Vec<i64>,
    pub provider_id: Option<i64>,
    pub lang: Option<String>,
    pub workspace_preset: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateAiTagReq {
    pub name: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AddAiTagReq {
    pub name: String,
    pub confidence: Option<f64>,
    pub model_name: Option<String>,
}
