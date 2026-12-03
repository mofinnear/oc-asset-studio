import type {
  AgentChatResp,
  AgentProvider,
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
  getTags: () => request<TagItem[]>('/api/tags'),
  createTag: (name: string, color?: string, group_name?: string) =>
    request<{ ok: boolean; id: number; name: string }>('/api/tags', {
      method: 'POST',
      body: JSON.stringify({ name, color, group_name }),
    }),
  deleteTag: (id: number) => request<{ ok: boolean }>(`/api/tags/${id}`, { method: 'DELETE' }),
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
  getAgentProviders: () => request<AgentProvider[]>('/api/agent/providers'),
  saveAgentProvider: (body: Record<string, unknown>) =>
    request<{ ok: boolean; id: number }>('/api/agent/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteAgentProvider: (id: number) =>
    request<{ ok: boolean }>(`/api/agent/providers/${id}`, { method: 'DELETE' }),
  agentChat: (body: { message: string; provider_id?: number; history?: { role: string; content: string }[] }) =>
    request<AgentChatResp>('/api/agent/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getPendingDeletes: () => request<PendingDeleteItem[]>('/api/pending-deletes'),
  stagePendingDelete: (asset_ids: number[], reason: string, requested_by = 'user') =>
    request<{ ok: boolean; staged_count: number }>('/api/pending-deletes/stage', {
      method: 'POST',
      body: JSON.stringify({ asset_ids, reason, requested_by }),
    }),
  restorePendingDelete: (pendingId: number) =>
    request<{ ok: boolean; restored_path: string }>(`/api/pending-deletes/${pendingId}/restore`, {
      method: 'POST',
    }),
  openTrashFolder: () => request<{ ok: boolean; path: string }>('/api/pending-deletes/open-trash', { method: 'POST' }),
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
  addScanRoot: (path: string, label?: string) =>
    request<{ ok: boolean }>('/api/scan-roots', { method: 'POST', body: JSON.stringify({ path, label }) }),
  triggerScan: () => request<ScanStats>('/api/scan', { method: 'POST' }),
  getPacks: () => request<PackRecord[]>('/api/packs'),
  buildPack: (body: Record<string, unknown>) =>
    request<{ ok: boolean; pack_id: number; output_dir: string; status: string }>('/api/packs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
