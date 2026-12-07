// v1.8：素材状态的统一文案与配色。
// 后端 status 列是 TEXT 且无 CHECK 约束，实际取值可能来自清单导入或人工标注，
// 所以这里用「已知四态 + 未知原样回显」的方式，不做穷举断言。

/** 状态按钮的展示顺序：草稿 → 候选 → 定稿 → 废弃 */
export const ASSET_STATUS_ORDER = ['draft', 'candidate', 'final', 'rejected'] as const;

export type AssetStatus = (typeof ASSET_STATUS_ORDER)[number];

/** 已知四态的中文名 */
export const ASSET_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  candidate: '候选',
  final: '定稿',
  rejected: '废弃',
};

/** 已知四态的前景色（对齐库内 CSS 变量） */
export const ASSET_STATUS_COLORS: Record<string, string> = {
  draft: 'var(--text-dim)',
  candidate: 'var(--warn)',
  final: 'var(--final)',
  rejected: 'var(--danger)',
};

/** 状态 → 中文名。未知状态原样回显，不伪装成别的状态。 */
export function statusLabel(status?: string | null): string {
  const s = (status || '').trim();
  if (!s) return ASSET_STATUS_LABELS.draft;
  return ASSET_STATUS_LABELS[s] || s;
}

/** 状态 → 前景色。未知状态用弱化色。 */
export function statusColor(status?: string | null): string {
  const s = (status || '').trim();
  return ASSET_STATUS_COLORS[s] || 'var(--text-dim)';
}
