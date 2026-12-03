import type {
  AssetDetail,
  AssetItem,
  CharacterItem,
  LineageGraph,
  PackRecord,
  ScanRoot,
  ScanStats,
  SummaryStats,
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
