import type {
  AgentChatResp,
  AgentProvider,
  AiTagSummary,
  AssetDetail,
  AssetItem,
  CharacterItem,
  CollectionItem,
  LineageGraph,
  PackRecord,
  PendingDeleteItem,
  ScanRoot,
  ScanStats,
  SummaryStats,
  TagItem,
  TemplateEntityItem,
  WorkspaceTemplate,
  WorldDetail,
  WorldLocationItem,
  WorldSummary,
  CharacterWorldContext,
  ProvenanceOverview,
  ProvenanceSession,
  ProvenanceCharacterSummary,
  ProvenanceCharacterDetail,
  ExtensionCount,
  ScanRootStats,
  ScanRootStatsItem,
  ReconcileReport,
  TopicItem,
  TopicAssetEntry,
  AssetTopicDetail,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getSummary: () => request<SummaryStats>('/api/summary'),
  getCharacters: () => request<CharacterItem[]>('/api/characters'),
  setCharacterCover: (characterId: number, assetId: number) =>
    request<{ ok: boolean }>(`/api/characters/${characterId}/cover`, {
      method: 'PATCH',
      body: JSON.stringify({ asset_id: assetId }),
    }),
  autoClassifyCharacter: (id: number) =>
    request<{ ok: boolean; checked: number; updated: number }>(`/api/characters/${id}/auto-classify`, {
      method: 'POST',
    }),
  getCharacterTopics: (charId: number) =>
    request<TopicItem[]>(`/api/characters/${charId}/topics`),
  createCharacterTopic: (charId: number, name: string, description = '') =>
    request<{ ok: boolean; id: number }>(`/api/characters/${charId}/topics`, {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),
  updateTopic: (topicId: number, body: { name?: string; description?: string }) =>
    request<{ ok: boolean }>(`/api/topics/${topicId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteTopic: (topicId: number) =>
    request<{ ok: boolean }>(`/api/topics/${topicId}`, { method: 'DELETE' }),
  getTopicAssets: (topicId: number) =>
    request<TopicAssetEntry[]>(`/api/topics/${topicId}/assets`),
  getAssetTopics: (assetId: number) =>
    request<AssetTopicDetail[]>(`/api/assets/${assetId}/topics`),
  addTopicAssets: (topicId: number, asset_ids: number[]) =>
    request<{ ok: boolean; added: number }>(`/api/topics/${topicId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ asset_ids }),
    }),
  updateTopicAsset: (topicId: number, assetId: number, body: { version_num?: number; note?: string }) =>
    request<{ ok: boolean }>(`/api/topics/${topicId}/assets/${assetId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  removeTopicAsset: (topicId: number, assetId: number) =>
    request<{ ok: boolean }>(`/api/topics/${topicId}/assets/${assetId}`, {
      method: 'DELETE',
    }),
  getCharacterWorldContext: (id: number) => request<CharacterWorldContext>(`/api/characters/${id}/world-context`),
  getWorlds: () => request<WorldSummary[]>('/api/worlds'),
  getWorldDetail: (id: number) => request<WorldDetail>(`/api/worlds/${id}`),
  getAllWorldLocations: () => request<WorldLocationItem[]>('/api/worlds/locations'),
  saveWorld: (body: {
    id?: number;
    name: string;
    era?: string;
    environment_desc?: string;
    art_direction?: string;
    palette?: string[];
    notes?: string;
  }) => request<{ ok: boolean; id: number }>('/api/worlds', { method: 'POST', body: JSON.stringify(body) }),
  deleteWorld: (id: number) => request<{ ok: boolean }>(`/api/worlds/${id}`, { method: 'DELETE' }),
  updateWorldMember: (
    worldId: number,
    body: { character_id: number; action?: 'upsert' | 'remove'; faction?: string; role_in_world?: string }
  ) => request<{ ok: boolean }>(`/api/worlds/${worldId}/members`, { method: 'POST', body: JSON.stringify(body) }),
  addWorldLocation: (
    worldId: number,
    body: { name: string; world_line_code?: string; description?: string; atmosphere?: string; asset_id?: number }
  ) => request<{ ok: boolean; id: number }>(`/api/worlds/${worldId}/locations`, { method: 'POST', body: JSON.stringify(body) }),
  deleteWorldLocation: (locId: number) => request<{ ok: boolean }>(`/api/worlds/locations/${locId}`, { method: 'DELETE' }),
  addWorldRelation: (
    worldId: number,
    body: { from_character_id: number; to_character_id: number; relation_label: string; note?: string; color?: string }
  ) => request<{ ok: boolean; id: number }>(`/api/worlds/${worldId}/relations`, { method: 'POST', body: JSON.stringify(body) }),
  deleteWorldRelation: (relId: number) => request<{ ok: boolean }>(`/api/worlds/relations/${relId}`, { method: 'DELETE' }),
  getProvenanceOverview: () => request<ProvenanceOverview>('/api/provenance/overview'),
  getProvenanceSessions: () => request<ProvenanceSession[]>('/api/provenance/sessions'),
  getProvenanceCharacters: () => request<ProvenanceCharacterSummary[]>('/api/provenance/characters'),
  getProvenanceCharacterDetail: (id: number) => request<ProvenanceCharacterDetail>(`/api/provenance/characters/${id}`),
  attachProvenanceEntries: (body: {
    character_id?: number;
    stack_key?: string;
    target_asset_id?: number;
    auto_chain_lineage?: boolean;
    items: Array<{
      asset_id?: number;
      path?: string;
      version_num?: number;
      stage?: string;
      iteration_note?: string;
      prompt_text?: string;
      model_name?: string;
    }>;
  }) =>
    request<{
      attached_count: number;
      lineage_created: number;
      stack_key: string;
      asset_ids: number[];
      warnings: string[];
    }>('/api/provenance/attach', { method: 'POST', body: JSON.stringify(body) }),
  updateProvenanceEntry: (
    assetId: number,
    body: {
      version_num?: number;
      stack_key?: string;
      stage?: string;
      iteration_note?: string;
      prompt_text?: string;
      model_name?: string;
    }
  ) =>
    request<{
      ok: boolean;
      asset_id: number;
      version_num: number;
      stage: string;
      stage_label: string;
      evidence: string;
      evidence_label: string;
      iteration_note: string;
      selected_reason: string;
    }>(`/api/provenance/entries/${assetId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getTags: () => request<TagItem[]>('/api/tags'),
  createTag: (name: string, color?: string, group_name?: string) =>
    request<{ ok: boolean; id: number; name: string }>('/api/tags', {
      method: 'POST',
      body: JSON.stringify({ name, color, group_name }),
    }),
  updateTag: (id: number, body: { name?: string; color?: string; group_name?: string }) =>
    request<{ ok: boolean }>(`/api/tags/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteTag: (id: number) => request<{ ok: boolean }>(`/api/tags/${id}`, { method: 'DELETE' }),
  renameTagGroup: (old_name: string, new_name: string) =>
    request<{ ok: boolean; updated: number }>('/api/tag-groups', {
      method: 'PATCH',
      body: JSON.stringify({ old_name, new_name }),
    }),
  deleteTagGroup: (name: string) =>
    request<{ ok: boolean; deleted: number }>(`/api/tag-groups/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  getAiTags: () => request<AiTagSummary[]>('/api/ai-tags'),
  triggerAiTag: (assetId: number, body?: { lang?: string; workspace_preset?: string }) =>
    request<{ ok: boolean; asset_id: number; tags: string[] }>(`/api/assets/${assetId}/ai-tag`, {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  batchAiTag: (asset_ids: number[], lang?: string, workspace_preset?: string) =>
    request<{ ok: boolean; tagged: number; errors: string[] }>('/api/assets/batch-ai-tag', {
      method: 'POST',
      body: JSON.stringify({ asset_ids, lang, workspace_preset }),
    }),
  updateAiTag: (id: number, body: { name?: string; status?: string }) =>
    request<{ ok: boolean }>(`/api/ai-tags/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAiTag: (id: number) => request<{ ok: boolean }>(`/api/ai-tags/${id}`, { method: 'DELETE' }),
  promoteAiTag: (id: number) =>
    request<{ ok: boolean; tag_id: number; name: string }>(`/api/ai-tags/${id}/promote`, { method: 'POST' }),
  getCollections: () => request<CollectionItem[]>('/api/collections'),
  createCollection: (name: string, description?: string, color?: string) =>
    request<{ ok: boolean; id: number; name: string }>('/api/collections', {
      method: 'POST',
      body: JSON.stringify({ name, description, color }),
    }),
  deleteCollection: (id: number) =>
    request<{ ok: boolean }>(`/api/collections/${id}`, { method: 'DELETE' }),
  updateCollectionAssets: (colId: number, asset_ids: number[], action: 'add' | 'remove') =>
    request<{ ok: boolean; count: number }>(`/api/collections/${colId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ asset_ids, action }),
    }),
  exportCollection: (colId: number, folder_slug?: string, rename_prefix?: string) =>
    request<{ ok: boolean; exported: number; output_dir: string }>(`/api/collections/${colId}/export`, {
      method: 'POST',
      body: JSON.stringify({ folder_slug, rename_prefix }),
    }),
  batchUpdateAssets: (body: Record<string, unknown>) =>
    request<{ ok: boolean; updated: number }>('/api/assets/batch-update', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revealInFinder: (id: number) =>
    request<{ ok: boolean; path: string }>(`/api/assets/${id}/reveal`, { method: 'POST' }),
  copyAssetImage: (id: number) =>
    request<{ ok: boolean }>(`/api/assets/${id}/copy-image`, { method: 'POST' }),
  getAssetFacets: () =>
    request<{
      projects: { name: string; count: number }[];
      shots: { shot_id: string; project_name: string; count: number }[];
      canonical_count: number;
      missing_count: number;
    }>('/api/assets/facets'),
  setAssetCanonical: (id: number) =>
    request<{ ok: boolean; asset_id: number; prev_canonical_asset_id: number | null; cleared_siblings: number }>(
      `/api/assets/${id}/set-canonical`,
      { method: 'POST' },
    ),
  rollbackAssetCanonical: (id: number) =>
    request<{ ok: boolean; demoted_asset_id: number; restored_canonical_asset_id: number }>(
      `/api/assets/${id}/rollback-canonical`,
      { method: 'POST' },
    ),
  getAgentProviders: () => request<AgentProvider[]>('/api/agent/providers'),
  saveAgentProvider: (body: Record<string, unknown>) =>
    request<{ ok: boolean; id: number }>('/api/agent/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteAgentProvider: (id: number) =>
    request<{ ok: boolean }>(`/api/agent/providers/${id}`, { method: 'DELETE' }),
  agentChat: (body: {
    message: string;
    provider_id?: number;
    history?: { role: string; content: string }[];
    lang?: string;
    workspace_preset?: string;
  }) =>
    request<AgentChatResp>('/api/agent/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  applyPresetTags: (preset: string) =>
    request<{ ok: boolean; inserted: number }>('/api/presets/apply-tags', {
      method: 'POST',
      body: JSON.stringify({ preset }),
    }),
  getTemplates: () => request<WorkspaceTemplate[]>('/api/templates'),
  saveTemplate: (body: Record<string, unknown>) =>
    request<{ ok: boolean; id: number; slug: string }>('/api/templates', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteTemplate: (id: number) =>
    request<{ ok: boolean }>(`/api/templates/${id}`, { method: 'DELETE' }),
  toggleTemplate: (id: number, enabled: boolean) =>
    request<{ ok: boolean; enabled: boolean }>(`/api/templates/${id}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  getTemplateEntities: (slug: string) =>
    request<TemplateEntityItem[]>(`/api/templates/${slug}/entities`),
  saveTemplateEntity: (slug: string, body: Record<string, unknown>) =>
    request<{ ok: boolean; id: number }>(`/api/templates/${slug}/entities`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteTemplateEntity: (id: number) =>
    request<{ ok: boolean }>(`/api/templates/entities/${id}`, { method: 'DELETE' }),
  updateEntityAssets: (entityId: number, asset_ids: number[], action: 'add' | 'remove') =>
    request<{ ok: boolean; count: number }>(`/api/templates/entities/${entityId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ asset_ids, action }),
    }),
  getAssetCustomFields: (assetId: number, templateSlug: string) =>
    request<{ fields: Record<string, string>; entity_ids: number[] }>(
      `/api/assets/${assetId}/custom-fields?template_slug=${encodeURIComponent(templateSlug)}`
    ),
  saveAssetCustomFields: (assetId: number, template_slug: string, fields: Record<string, string>) =>
    request<{ ok: boolean }>(`/api/assets/${assetId}/custom-fields`, {
      method: 'POST',
      body: JSON.stringify({ template_slug, fields }),
    }),
  getSyncProfiles: () =>
    request<{ id: number; name: string; target_kind: string; endpoint: string; username: string; has_secret: boolean; last_synced_at: string | null }[]>('/api/sync/profiles'),
  saveSyncProfile: (body: Record<string, unknown>) =>
    request<{ ok: boolean; id: number }>('/api/sync/profiles', { method: 'POST', body: JSON.stringify(body) }),
  deleteSyncProfile: (id: number) =>
    request<{ ok: boolean }>(`/api/sync/profiles/${id}`, { method: 'DELETE' }),
  syncPush: (profile_id: number, passphrase: string) =>
    request<{ ok: boolean; cipher: string; encrypted_bytes: number; target: string; assets_in_snapshot: number }>('/api/sync/push', {
      method: 'POST',
      body: JSON.stringify({ profile_id, passphrase }),
    }),
  syncPull: (profile_id: number, passphrase: string) =>
    request<{ ok: boolean; merged_tags: number; merged_collections: number; merged_templates: number; merged_assets: number }>('/api/sync/pull', {
      method: 'POST',
      body: JSON.stringify({ profile_id, passphrase }),
    }),
  getNasBackup: () =>
    request<{
      config: {
        enabled: boolean;
        target_dir: string;
        schedule_kind: 'off' | 'hourly' | 'daily' | 'weekly';
        hour: number;
        minute: number;
        weekday: number;
        include_images: boolean;
        include_db: boolean;
      };
      status: {
        ok: boolean;
        status: string;
        last_run_at: string;
        target_dir: string;
        copied_files: number;
        skipped_files: number;
        failed_files: number;
        copied_bytes: number;
        db_backed_up: boolean;
        duration_ms: number;
        message: string;
      } | null;
      mount_info: {
        mounted: boolean;
        volume_name: string;
        avail_gb: number;
        total_gb: number;
        volumes: string[];
      };
      launchd_loaded: boolean;
      plist_path: string;
    }>('/api/nas-backup/config'),
  saveNasBackup: (config: {
    enabled: boolean;
    target_dir: string;
    schedule_kind: 'off' | 'hourly' | 'daily' | 'weekly';
    hour: number;
    minute: number;
    weekday: number;
    include_images: boolean;
    include_db: boolean;
  }) =>
    request<{ ok: boolean; launchd_loaded: boolean }>('/api/nas-backup/config', {
      method: 'POST',
      body: JSON.stringify(config),
    }),
  runNasBackupNow: (target_dir?: string) =>
    request<{
      ok: boolean;
      status: string;
      last_run_at: string;
      copied_files: number;
      skipped_files: number;
      failed_files: number;
      copied_bytes: number;
      db_backed_up: boolean;
      duration_ms: number;
      message: string;
    }>('/api/nas-backup/run', {
      method: 'POST',
      body: JSON.stringify(target_dir ? { target_dir } : {}),
    }),
  getPendingDeletes: () => request<PendingDeleteItem[]>('/api/pending-deletes'),
  stagePendingDelete: (asset_ids: number[], reason: string, requested_by = 'user') =>
    request<{ ok: boolean; staged_count: number; errors?: string[]; notice?: string }>('/api/pending-deletes/stage', {
      method: 'POST',
      body: JSON.stringify({ asset_ids, reason, requested_by }),
    }),
  restorePendingDelete: (pendingId: number) =>
    request<{ ok: boolean; restored_path: string }>(`/api/pending-deletes/${pendingId}/restore`, {
      method: 'POST',
    }),
  openTrashFolder: () => request<{ ok: boolean; path: string }>('/api/pending-deletes/open-trash', { method: 'POST' }),
  getFsRoots: () => request<{ name: string; path: string; kind: string }[]>('/api/fs/roots'),
  browseFs: (
    path: string,
    showHidden = false,
    recursive = false,
    opts?: { flatten?: boolean; mediaKind?: string; maxItems?: number },
  ) => {
    const params = new URLSearchParams({
      path,
      show_hidden: String(showHidden),
      recursive: String(recursive),
    });
    if (opts?.flatten) params.set('flatten', 'true');
    if (opts?.mediaKind && opts.mediaKind !== 'all') params.set('media_kind', opts.mediaKind);
    if (opts?.maxItems) params.set('max_items', String(opts.maxItems));
    return request<{
      current_path: string;
      parent_path: string | null;
      breadcrumbs: [string, string][];
      has_manifest: boolean;
      folders: FsEntry[];
      files: FsEntry[];
      /** v1.10：勾了「穿透子文件夹」时后端会带上整棵目录树的汇总 */
      tree?: {
        folder_count: number;
        file_count: number;
        by_kind: [string, number][];
        folders: {
          path: string;
          name: string;
          depth: number;
          file_count: number;
          direct_file_count: number;
        }[];
        truncated: boolean;
        max_depth: number;
      } | null;
      flatten?: boolean;
      truncated?: boolean;
    }>(`/api/fs/browse?${params.toString()}`);
  },
  openFsFile: (path: string) => request<{ ok: boolean }>('/api/fs/open', { method: 'POST', body: JSON.stringify({ path }) }),
  getDocumentText: (path: string) =>
    request<{
      ok: boolean;
      path: string;
      text: string;
      truncated: boolean;
      bytes: number;
      converter: string;
    }>(`/api/fs/document-text?path=${encodeURIComponent(path)}`),
  revealFsPath: (path: string) => request<{ ok: boolean }>('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path }) }),
  mkdirFs: (path: string, name: string) =>
    request<{ ok: boolean; path: string }>('/api/fs/mkdir', { method: 'POST', body: JSON.stringify({ path, name }) }),
  renameFs: (path: string, new_name: string) =>
    request<{ ok: boolean; old_path: string; new_path: string; new_name: string; db_updated: number }>('/api/fs/rename', {
      method: 'POST',
      body: JSON.stringify({ path, new_name }),
    }),
  duplicateFs: (path: string) =>
    request<{ ok: boolean; new_path: string; new_name: string; asset_id: number | null }>('/api/fs/duplicate', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  copyFs: (paths: string[], dest_dir: string) =>
    request<{ ok: boolean; copied_count: number; errors: string[] }>('/api/fs/copy', {
      method: 'POST',
      body: JSON.stringify({ paths, dest_dir }),
    }),
  moveFs: (paths: string[], dest_dir: string) =>
    request<{ ok: boolean; moved_count: number; errors: string[] }>('/api/fs/move', {
      method: 'POST',
      body: JSON.stringify({ paths, dest_dir }),
    }),
  batchRenameFs: (items: { path: string; new_name: string }[]) =>
    request<{ ok: boolean; renamed_count: number; errors: string[] }>('/api/fs/batch-rename', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  syncFsManifest: (path: string) =>
    request<{ ok: boolean; manifest_path: string; count: number }>('/api/fs/sync-manifest', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  quickIndexFs: (path: string) =>
    request<{ ok: boolean; root_id: number; stats: ScanStats }>('/api/fs/quick-index', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  /** v1.6：从访达拖入文件/文件夹后导入素材库 */
  importFiles: (paths: string[]) =>
    request<{
      ok: boolean;
      received: number;
      considered: number;
      new: number;
      existing: number;
      revived: number;
      skipped: number;
      errors: number;
      truncated: boolean;
      items: {
        path: string;
        filename: string;
        status: 'new' | 'existing' | 'revived' | 'skipped' | 'error';
        asset_id: number | null;
        reason: string;
        content_duplicate: boolean;
      }[];
    }>('/api/fs/import-files', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  annotateFs: (body: {
    path: string;
    rating?: number;
    status?: string;
    reviewed?: number;
    add_tag?: string;
    remove_tag?: string;
    iteration_note?: string;
    sync_manifest?: boolean;
  }) => request<{ ok: boolean; asset_id: number; manifest_updated: boolean }>('/api/fs/annotate', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  stageDeleteFs: (path: string, reason: string) =>
    request<{ ok: boolean; staged_count: number }>('/api/fs/stage-delete', {
      method: 'POST',
      body: JSON.stringify({ path, reason }),
    }),
  getAssets: (params: Record<string, string | number | boolean | undefined>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== 'all') {
        sp.set(k, String(v));
      }
    }
    return request<{ items: AssetItem[]; total: number }>(`/api/assets?${sp.toString()}`);
  },
  getAssetDetail: (id: number) => request<AssetDetail>(`/api/assets/${id}`),
  updateAsset: (id: number, body: Record<string, unknown>) =>
    request<AssetDetail>(`/api/assets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  addPrompt: (id: number, body: { prompt_text: string; negative_prompt?: string; model_name?: string }) =>
    request<AssetDetail>(`/api/assets/${id}/prompts`, { method: 'POST', body: JSON.stringify(body) }),
  safeRemoveAsset: (id: number, reason: string, removeAllAliases = false) =>
    request<{ ok: boolean; moved_files: number; safe_rm_output: string }>(`/api/assets/${id}/safe-remove`, {
      method: 'POST',
      body: JSON.stringify({ reason, remove_all_aliases: removeAllAliases }),
    }),
  getLineage: (id: number) => request<LineageGraph>(`/api/lineage/${id}`),
  addLineage: (body: { parent_asset_id: number; child_asset_id: number; relation_type: string; note?: string }) =>
    request<{ ok: boolean }>('/api/lineage', { method: 'POST', body: JSON.stringify(body) }),
  deleteLineage: (edgeId: number) =>
    request<{ ok: boolean }>(`/api/lineage/${edgeId}`, { method: 'DELETE' }),
  batchClaim: (body: Record<string, unknown>) =>
    request<{ ok: boolean; updated: number }>('/api/batch-claim', { method: 'POST', body: JSON.stringify(body) }),
  getScanRoots: () => request<ScanRoot[]>('/api/scan-roots'),
  addScanRoot: (path: string, label?: string, recursive = true) =>
    request<{ ok: boolean; created: boolean; id: number; message: string }>('/api/scan-roots', {
      method: 'POST',
      body: JSON.stringify({ path, label, recursive }),
    }),
  updateScanRoot: (
    id: number,
    body: { enabled?: boolean; recursive?: boolean; label?: string },
  ) => request<{ ok: boolean }>(`/api/scan-roots/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteScanRoot: (id: number) =>
    request<{ ok: boolean }>(`/api/scan-roots/${id}`, { method: 'DELETE' }),
  getScanRootStats: (id: number) => request<ScanRootStats>(`/api/scan-roots/${id}/stats`),
  /** v1.12：一次拿回所有扫描根的统计（省掉每条路径各发一次请求） */
  getAllScanRootStats: () => request<{ items: ScanRootStatsItem[] }>('/api/scan-roots/stats'),
  getAssetExtensions: () => request<{ items: ExtensionCount[] }>('/api/asset-extensions'),
  /** v1.14：按磁盘真实情况对账，隐藏已经被删掉的素材 */
  reconcileAssets: () => request<ReconcileReport>('/api/assets/reconcile', { method: 'POST' }),
  triggerScan: (rootId?: number) =>
    request<ScanStats>('/api/scan', {
      method: 'POST',
      body: JSON.stringify(rootId === undefined ? {} : { root_id: rootId }),
    }),
  getPacks: () => request<PackRecord[]>('/api/packs'),
  buildPack: (body: Record<string, unknown>) =>
    request<{ ok: boolean; pack_id: number; output_dir: string; status: string }>('/api/packs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  ext: string;
  media_kind: string;
  thumb_url: string | null;
  raw_url: string;
  asset_id: number | null;
  rating: number;
  status: string;
  tags: string[];
  rel_dir?: string;
}
