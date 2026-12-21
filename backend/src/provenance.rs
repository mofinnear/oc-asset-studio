//! 创作过程档案（Provenance / Process Archive）
//!
//! 目的：为原创角色的全链路过程稿建立一份**可复核、可对外出示**的创作过程证据档案。
//!
//! 诚实底线（本模块的第一原则）：
//! - 上游 `image_gen` 不返回随机种子，历史资产的 seed **不可追溯补全**，因此档案中一律
//!   如实标注「上游未提供」，绝不编造。
//! - 证据等级只依据库内可查证的事实判定：prompt_records（提示词全文）、lineage_edges
//!   （参考图/父稿谱系）、version_num（版本链）、文件时间戳、sha256。
//! - 没有过程备注的资产，`iteration_note` 留空，不代写创作意图。

use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use crate::path_utils::{canonicalize_clean, path_key};

/// 过程档案内建表：创作批次 + 每张过程稿的档案条目。
///
/// 与既有 `prompt_records` / `lineage_edges` / `assets.version_num` 不重复：
/// prompt 与谱系仍以原表为唯一事实源，本表只补充「属于哪一次创作批次」与「处于哪个阶段」。
pub const PROVENANCE_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS creation_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    batch_dir TEXT NOT NULL DEFAULT '',
    world_line_code TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT '',
    tool_chain TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL DEFAULT '',
    ended_at TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_process (
    asset_id INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    session_id INTEGER REFERENCES creation_sessions(id) ON DELETE SET NULL,
    stage TEXT NOT NULL DEFAULT 'explore',
    evidence TEXT NOT NULL DEFAULT 'none',
    iteration_note TEXT NOT NULL DEFAULT '',
    selected_reason TEXT NOT NULL DEFAULT '',
    recorded_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_process_session ON asset_process(session_id);
CREATE INDEX IF NOT EXISTS idx_asset_process_stage ON asset_process(stage);
CREATE INDEX IF NOT EXISTS idx_asset_process_evidence ON asset_process(evidence);
"#;

pub const STAGE_EXPLORE: &str = "explore";
pub const STAGE_CANDIDATE: &str = "candidate";
pub const STAGE_SELECTED: &str = "selected";
pub const STAGE_DISCARDED: &str = "discarded";

pub const EVIDENCE_FULL: &str = "full";
pub const EVIDENCE_PARTIAL: &str = "partial";
pub const EVIDENCE_NONE: &str = "none";

pub fn stage_label(stage: &str) -> &'static str {
    match stage {
        STAGE_SELECTED => "入选稿",
        STAGE_CANDIDATE => "候选稿",
        STAGE_DISCARDED => "淘汰稿",
        _ => "探索稿",
    }
}

pub fn evidence_label(evidence: &str) -> &'static str {
    match evidence {
        EVIDENCE_FULL => "完整",
        EVIDENCE_PARTIAL => "部分",
        _ => "仅文件指纹",
    }
}

/// 建表（幂等）。供 `db::init_db_on_conn` 调用，也可独立执行。
pub fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(PROVENANCE_SCHEMA_SQL)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvenanceSession {
    pub id: i64,
    pub slug: String,
    pub title: String,
    pub batch_dir: String,
    pub world_line_code: String,
    pub scope: String,
    pub tool_chain: String,
    pub started_at: String,
    pub ended_at: String,
    pub notes: String,
    pub created_at: String,
    pub asset_count: i64,
    pub character_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessPrompt {
    pub prompt_text: String,
    pub negative_prompt: String,
    pub model_name: String,
    pub seed: String,
    pub source_doc: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessEntry {
    pub asset_id: i64,
    pub filename: String,
    pub primary_path: String,
    pub folder_name: String,
    pub sha256: String,
    pub asset_type: String,
    pub engine: String,
    pub status: String,
    pub version_num: i64,
    pub stage: String,
    pub stage_label: String,
    pub evidence: String,
    pub evidence_label: String,
    pub iteration_note: String,
    pub selected_reason: String,
    pub created_at: String,
    pub recorded_at: String,
    pub updated_at: String,
    pub session_id: i64,
    pub session_slug: String,
    pub session_title: String,
    pub prompt_count: i64,
    pub lineage_in: i64,
    pub lineage_out: i64,
    pub prompts: Vec<ProcessPrompt>,
    pub is_canonical: bool,
    pub thumb_rel: String,
}

/// 谱系链路端点：把「参考图 / 父稿」本身也列进档案，避免只给计数无法复核。
///
/// `scope` 三档口径：
/// - `character`：本角色自身的资产；
/// - `roster`：属于 47 位原创角色全集、但不是本角色自己的资产（跨角色引用）；
/// - `outside`：不在原创角色全集内（同一创作链路的外来素材，如风格参考图）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineageNeighbor {
    pub edge_id: i64,
    pub direction: String,
    pub relation_type: String,
    pub note: String,
    pub asset_id: i64,
    pub filename: String,
    pub sha256: String,
    pub primary_path: String,
    /// `character` / `roster` / `outside`
    pub scope: String,
    /// 是否落在「47 位原创角色全集」内（`scope != "outside"`）
    pub in_scope: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StageCounts {
    pub explore: i64,
    pub candidate: i64,
    pub selected: i64,
    pub discarded: i64,
}

impl StageCounts {
    pub fn total(&self) -> i64 {
        self.explore + self.candidate + self.selected + self.discarded
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EvidenceCounts {
    pub full: i64,
    pub partial: i64,
    pub none: i64,
}

impl EvidenceCounts {
    pub fn total(&self) -> i64 {
        self.full + self.partial + self.none
    }
    /// 证据覆盖率：完整计 1 分，部分计 0.5 分，仅文件指纹计 0 分。
    pub fn coverage_percent(&self) -> f64 {
        let total = self.total();
        if total == 0 {
            return 0.0;
        }
        ((self.full as f64) + (self.partial as f64) * 0.5) / (total as f64) * 100.0
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterProvenanceSummary {
    pub character_id: i64,
    pub code: String,
    pub slug: String,
    pub name_zh: String,
    pub name_en: String,
    pub archetype: String,
    pub world_line_code: String,
    pub world_names: Vec<String>,
    pub canonical_asset_id: Option<i64>,
    pub asset_total: i64,
    pub stages: StageCounts,
    pub evidence: EvidenceCounts,
    pub prompt_covered: i64,
    pub lineage_covered: i64,
    pub session_count: i64,
    pub sessions: Vec<String>,
    pub first_asset_at: String,
    pub last_asset_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterProvenanceDetail {
    pub summary: CharacterProvenanceSummary,
    pub roster_character_count: i64,
    pub entries: Vec<ProcessEntry>,
    pub lineage_links: Vec<LineageNeighbor>,
    /// 档案口径说明（诚实声明），逐条落到档案页与导出的 HTML 上。
    pub disclosure: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BackfillReport {
    pub sessions_upserted: usize,
    pub processes_upserted: usize,
    pub characters_covered: usize,
    pub assets_covered: usize,
    pub stages: StageCounts,
    pub evidence: EvidenceCounts,
    pub skipped_no_batch: usize,
    pub generated_at: String,
}

// ---------------------------------------------------------------- 基础工具

fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// 从资产完整路径中回溯「批次目录」：取最靠近文件、且形如 `YYYY-MM-DD-xxx` 的目录段。
pub fn batch_dir_of(primary_path: &str) -> Option<(String, String)> {
    let p = std::path::Path::new(primary_path);
    let mut cur = p.parent();
    while let Some(dir) = cur {
        let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if is_date_prefixed(name) {
            return Some((
                name.to_string(),
                dir.to_string_lossy().to_string(),
            ));
        }
        cur = dir.parent();
    }
    None
}

fn is_date_prefixed(name: &str) -> bool {
    let b = name.as_bytes();
    if b.len() < 11 {
        return false;
    }
    let dig = |s: &[u8]| s.iter().all(|c| c.is_ascii_digit());
    dig(&b[0..4]) && b[4] == b'-' && dig(&b[5..7]) && b[7] == b'-' && dig(&b[8..10]) && b[10] == b'-'
}

/// 归一化时间戳到 `YYYY-MM-DDTHH:MM:SS`，便于排序与展示（库内存在带/不带 Z 两种写法）。
fn norm_time(s: &str) -> String {
    let t = s.trim();
    match t.get(..19) {
        Some(head) => head.to_string(),
        None => t.to_string(),
    }
}

/// 世界线兜底映射：当 `worlds.world_line_code` 列不存在时，由世界名推导。
fn world_line_from_name(name: &str) -> String {
    if name.contains("汐风电铁") {
        "WL-I".into()
    } else if name.contains("新涩谷") {
        "WL-II".into()
    } else if name.contains("绯月樱都") {
        "WL-III".into()
    } else if name.contains("星轨钟楼") {
        "WL-IV".into()
    } else if name.contains("云海航路") {
        "WL-V".into()
    } else {
        String::new()
    }
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 原创角色全集关联到的全部资产 id。
///
/// 口径：`asset_characters` 中与 `characters` 表中任一角色关联的资产。
/// 库内 `characters` 表就是花名册导入的 47 位原创角色，故该集合即「原创角色全集」。
fn load_roster_assets(conn: &Connection) -> Result<HashSet<i64>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT ac.asset_id FROM asset_characters ac JOIN characters c ON c.id = ac.character_id",
    )?;
    let mut out = HashSet::new();
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        out.insert(row.get(0)?);
    }
    Ok(out)
}

/// 载入世界表：id -> (名称, 世界线代码)。兼容有无 `world_line_code` 列两种库。
fn load_worlds(conn: &Connection) -> Result<BTreeMap<i64, (String, String)>> {
    let has_code = table_has_column(conn, "worlds", "world_line_code")?;
    let mut out = BTreeMap::new();
    if has_code {
        let mut stmt = conn.prepare("SELECT id, name, COALESCE(world_line_code,'') FROM worlds")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let name: String = row.get(1)?;
            let code: String = row.get(2)?;
            let code = if code.trim().is_empty() {
                world_line_from_name(&name)
            } else {
                code
            };
            out.insert(id, (name, code));
        }
    } else {
        let mut stmt = conn.prepare("SELECT id, name FROM worlds")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let name: String = row.get(1)?;
            let code = world_line_from_name(&name);
            out.insert(id, (name, code));
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- 回填

struct RawAsset {
    id: i64,
    filename: String,
    primary_path: String,
    folder_name: String,
    sha256: String,
    asset_type: String,
    engine: String,
    status: String,
    version_num: i64,
    iteration_note: String,
    created_at: String,
    character_id: i64,
    character_code: String,
    character_name: String,
}

/// 按批次目录重建创作批次与每张过程稿的档案条目。幂等，可重复执行。
///
/// `dry_run = true` 时只演算不落库（用于先看口径再决定是否写入）。
pub fn backfill(conn: &Connection, dry_run: bool) -> Result<BackfillReport> {
    ensure_schema(conn)?;
    let mut report = BackfillReport {
        generated_at: now_iso(),
        ..Default::default()
    };

    let worlds = load_worlds(conn)?;

    // 角色 -> 世界线
    let mut char_world: HashMap<i64, (String, Vec<String>)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT wm.character_id, w.name, w.id FROM world_members wm JOIN worlds w ON w.id = wm.world_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let cid: i64 = row.get(0)?;
            let wname: String = row.get(1)?;
            let wid: i64 = row.get(2)?;
            let code = worlds.get(&wid).map(|(_, c)| c.clone()).unwrap_or_default();
            let entry = char_world.entry(cid).or_insert_with(|| (String::new(), Vec::new()));
            if !code.is_empty() && !entry.0.contains(&code) {
                entry.0 = if entry.0.is_empty() {
                    code.clone()
                } else {
                    format!("{}+{}", entry.0, code)
                };
            }
            if !wname.is_empty() && !entry.1.contains(&wname) {
                entry.1.push(wname);
            }
        }
    }

    // 角色 canonical 资产集合
    let mut canonical_ids: HashSet<i64> = HashSet::new();
    let mut canonical_char: HashMap<i64, (String, String)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, code, name_zh, canonical_asset_id FROM characters WHERE canonical_asset_id IS NOT NULL",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let _cid: i64 = row.get(0)?;
            let code: String = row.get(1)?;
            let name: String = row.get(2)?;
            let aid: i64 = row.get(3)?;
            canonical_ids.insert(aid);
            canonical_char.insert(aid, (code, name));
        }
    }

    // 合集成员
    let mut collection_of: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT ca.asset_id, c.name FROM collection_assets ca JOIN collections c ON c.id = ca.collection_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let aid: i64 = row.get(0)?;
            let name: String = row.get(1)?;
            collection_of.entry(aid).or_default().push(name);
        }
    }

    // prompt 记录条数
    let mut prompt_counts: HashMap<i64, i64> = HashMap::new();
    {
        let mut stmt =
            conn.prepare("SELECT asset_id, COUNT(*) FROM prompt_records GROUP BY asset_id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let aid: i64 = row.get(0)?;
            let n: i64 = row.get(1)?;
            prompt_counts.insert(aid, n);
        }
    }

    // 谱系边（入/出）
    let mut lineage_in: HashMap<i64, i64> = HashMap::new();
    let mut lineage_out: HashMap<i64, i64> = HashMap::new();
    {
        let mut stmt =
            conn.prepare("SELECT parent_asset_id, COUNT(*) FROM lineage_edges GROUP BY parent_asset_id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let aid: i64 = row.get(0)?;
            let n: i64 = row.get(1)?;
            lineage_out.insert(aid, n);
        }
        let mut stmt =
            conn.prepare("SELECT child_asset_id, COUNT(*) FROM lineage_edges GROUP BY child_asset_id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let aid: i64 = row.get(0)?;
            let n: i64 = row.get(1)?;
            lineage_in.insert(aid, n);
        }
    }

    // 纳入档案范围的资产：与角色关联且未删除
    let mut assets: Vec<RawAsset> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.filename, a.primary_path, a.folder_name, a.sha256, a.asset_type, a.engine,
                    a.status, a.version_num, a.iteration_note, a.created_at,
                    c.id, c.code, c.name_zh
             FROM assets a
             JOIN asset_characters ac ON ac.asset_id = a.id
             JOIN characters c ON c.id = ac.character_id
             WHERE a.is_removed = 0
             ORDER BY a.id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            assets.push(RawAsset {
                id: row.get(0)?,
                filename: row.get(1)?,
                primary_path: row.get(2)?,
                folder_name: row.get(3)?,
                sha256: row.get(4)?,
                asset_type: row.get(5)?,
                engine: row.get(6)?,
                status: row.get(7)?,
                version_num: row.get(8)?,
                iteration_note: row.get(9)?,
                created_at: row.get(10)?,
                character_id: row.get(11)?,
                character_code: row.get(12)?,
                character_name: row.get(13)?,
            });
        }
    }

    // 按批次目录分组
    let mut groups: BTreeMap<String, Vec<&RawAsset>> = BTreeMap::new();
    let mut group_dir: HashMap<String, String> = HashMap::new();
    for a in &assets {
        match batch_dir_of(&a.primary_path) {
            Some((name, dir)) => {
                group_dir.insert(name.clone(), dir);
                groups.entry(name).or_default().push(a);
            }
            None => report.skipped_no_batch += 1,
        }
    }

    let ts = now_iso();
    let mut session_ids: HashMap<String, i64> = HashMap::new();

    for (batch_name, items) in &groups {
        let slug = unique_slug(conn, batch_name, group_dir.get(batch_name).map(|s| s.as_str()).unwrap_or(""))?;
        let batch_dir = group_dir.get(batch_name).cloned().unwrap_or_default();

        let mut codes: Vec<String> = items.iter().map(|a| a.character_code.clone()).collect();
        codes.sort();
        codes.dedup();
        let scope = format!("原创角色 {} 位：{}", codes.len(), codes.join(","));

        let mut engines: BTreeSet<String> = BTreeSet::new();
        let mut wl: BTreeSet<String> = BTreeSet::new();
        let mut times: Vec<String> = Vec::new();
        for a in items {
            if !a.engine.trim().is_empty() && a.engine != "unknown" {
                engines.insert(a.engine.clone());
            }
            if let Some((code, _)) = char_world.get(&a.character_id) {
                for part in code.split('+') {
                    if !part.is_empty() {
                        wl.insert(part.to_string());
                    }
                }
            }
            if !a.created_at.trim().is_empty() {
                times.push(norm_time(&a.created_at));
            }
        }
        times.sort();
        let started_at = times.first().cloned().unwrap_or_default();
        let ended_at = times.last().cloned().unwrap_or_default();

        let tool_chain = if engines.is_empty() {
            "未标注".to_string()
        } else {
            engines.iter().cloned().collect::<Vec<_>>().join(" + ")
        };
        let world_line_code = wl.iter().cloned().collect::<Vec<_>>().join(" + ");

        let notes = format!(
            "批次目录自动识别：{}；纳入本批的过程稿 {} 张，覆盖原创角色 {} 位。工具链：{}。阶段与证据等级均由库内可查证字段判定，未补写上游未提供的信息。",
            batch_dir,
            items.len(),
            codes.len(),
            tool_chain
        );

        let sid: i64 = if dry_run {
            0
        } else {
            conn.execute(
                "INSERT INTO creation_sessions (slug, title, batch_dir, world_line_code, scope, tool_chain, started_at, ended_at, notes, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(slug) DO UPDATE SET
                   title = excluded.title,
                   batch_dir = excluded.batch_dir,
                   world_line_code = excluded.world_line_code,
                   scope = excluded.scope,
                   tool_chain = excluded.tool_chain,
                   started_at = excluded.started_at,
                   ended_at = excluded.ended_at,
                   notes = excluded.notes
                 WHERE creation_sessions.title IS NOT excluded.title
                    OR creation_sessions.batch_dir IS NOT excluded.batch_dir
                    OR creation_sessions.world_line_code IS NOT excluded.world_line_code
                    OR creation_sessions.scope IS NOT excluded.scope
                    OR creation_sessions.tool_chain IS NOT excluded.tool_chain
                    OR creation_sessions.started_at IS NOT excluded.started_at
                    OR creation_sessions.ended_at IS NOT excluded.ended_at
                    OR creation_sessions.notes IS NOT excluded.notes",
                params![
                    slug,
                    batch_name,
                    batch_dir,
                    world_line_code,
                    scope,
                    tool_chain,
                    started_at,
                    ended_at,
                    notes,
                    ts
                ],
            )?;
            conn.query_row(
                "SELECT id FROM creation_sessions WHERE slug = ?1",
                params![slug],
                |r| r.get(0),
            )?
        };
        session_ids.insert(slug.clone(), sid);
        report.sessions_upserted += 1;    }

    for a in &assets {
        let (batch_name, _) = match batch_dir_of(&a.primary_path) {
            Some(v) => v,
            None => continue,
        };
        let slug = unique_slug(conn, &batch_name, group_dir.get(&batch_name).map(|s| s.as_str()).unwrap_or(""))?;
        let session_id = session_ids.get(&slug).copied();

        let mut reasons: Vec<String> = Vec::new();
        let mut stage = STAGE_EXPLORE;
        let is_canonical = canonical_ids.contains(&a.id);
        if is_canonical {
            let (code, name) = canonical_char.get(&a.id).cloned().unwrap_or_default();
            reasons.push(format!("角色 {} {} 的 canonical 资产", code, name));
            stage = STAGE_SELECTED;
        }
        if a.status == "final" {
            reasons.push("库内状态为 final（已定稿）".to_string());
            stage = STAGE_SELECTED;
        } else if a.status == "candidate" {
            if stage != STAGE_SELECTED {
                stage = STAGE_CANDIDATE;
            }
            reasons.push("库内状态为 candidate（候选）".to_string());
        } else if a.status == "discarded" || a.status == "rejected" {
            if stage != STAGE_SELECTED {
                stage = STAGE_DISCARDED;
            }
            reasons.push(format!("库内状态为 {}", a.status));
        }
        if let Some(cols) = collection_of.get(&a.id) {
            reasons.push(format!("收入合集「{}」", cols.join("、")));
            stage = STAGE_SELECTED;
        }
        if a.version_num >= 2 {
            reasons.push(format!("版本链 V{}（同一 stack 下存在更早版本）", a.version_num));
            if stage == STAGE_EXPLORE {
                stage = STAGE_CANDIDATE;
            }
        }

        let pcount = *prompt_counts.get(&a.id).unwrap_or(&0);
        let lin = lineage_in.get(&a.id).copied().unwrap_or(0) + lineage_out.get(&a.id).copied().unwrap_or(0);
        let evidence = if pcount > 0 && lin > 0 && !a.sha256.trim().is_empty() && a.version_num >= 1 {
            EVIDENCE_FULL
        } else if pcount > 0 || lin > 0 || a.version_num > 1 || !a.iteration_note.trim().is_empty() {
            EVIDENCE_PARTIAL
        } else {
            EVIDENCE_NONE
        };

        let note = a.iteration_note.trim().to_string();
        let reason = reasons.join("；");

        if !dry_run {
            conn.execute(
                "INSERT INTO asset_process (asset_id, session_id, stage, evidence, iteration_note, selected_reason, recorded_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(asset_id) DO UPDATE SET
                   session_id = excluded.session_id,
                   stage = excluded.stage,
                   evidence = excluded.evidence,
                   iteration_note = excluded.iteration_note,
                   selected_reason = excluded.selected_reason,
                   updated_at = excluded.updated_at
                 WHERE asset_process.session_id IS NOT excluded.session_id
                    OR asset_process.stage IS NOT excluded.stage
                    OR asset_process.evidence IS NOT excluded.evidence
                    OR asset_process.iteration_note IS NOT excluded.iteration_note
                    OR asset_process.selected_reason IS NOT excluded.selected_reason",
                params![a.id, session_id, stage, evidence, note, reason, ts, ts],
            )?;
        }

        report.processes_upserted += 1;
        report.assets_covered += 1;
        match stage {
            STAGE_SELECTED => report.stages.selected += 1,
            STAGE_CANDIDATE => report.stages.candidate += 1,
            STAGE_DISCARDED => report.stages.discarded += 1,
            _ => report.stages.explore += 1,
        }
        match evidence {
            EVIDENCE_FULL => report.evidence.full += 1,
            EVIDENCE_PARTIAL => report.evidence.partial += 1,
            _ => report.evidence.none += 1,
        }
    }

    let mut chars: BTreeSet<i64> = BTreeSet::new();
    for a in &assets {
        chars.insert(a.character_id);
    }
    report.characters_covered = chars.len();
    Ok(report)
}

fn unique_slug(conn: &Connection, base: &str, batch_dir: &str) -> Result<String> {
    let candidate = base.to_string();
    let existing: Option<String> = conn
        .query_row(
            "SELECT batch_dir FROM creation_sessions WHERE slug = ?1",
            params![candidate],
            |r| r.get(0),
        )
        .optional()?;
    match existing {
        None => Ok(candidate),
        Some(dir) if dir == batch_dir || batch_dir.is_empty() => Ok(candidate),
        Some(_) => {
            let mut n = 2;
            loop {
                let c2 = format!("{}-{}", base, n);
                let e: Option<String> = conn
                    .query_row(
                        "SELECT batch_dir FROM creation_sessions WHERE slug = ?1",
                        params![c2],
                        |r| r.get(0),
                    )
                    .optional()?;
                match e {
                    None => return Ok(c2),
                    Some(d) if d == batch_dir => return Ok(c2),
                    Some(_) => {
                        n += 1;
                        if n > 999 {
                            return Ok(format!("{}-{}", base, now_iso()));
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------- 读取

pub fn list_sessions(conn: &Connection) -> Result<Vec<ProvenanceSession>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.slug, s.title, s.batch_dir, s.world_line_code, s.scope, s.tool_chain,
                s.started_at, s.ended_at, s.notes, s.created_at,
                (SELECT COUNT(*) FROM asset_process p WHERE p.session_id = s.id),
                (SELECT COUNT(DISTINCT ac.character_id) FROM asset_process p
                   JOIN asset_characters ac ON ac.asset_id = p.asset_id WHERE p.session_id = s.id)
         FROM creation_sessions s
         ORDER BY s.started_at, s.id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(ProvenanceSession {
            id: r.get(0)?,
            slug: r.get(1)?,
            title: r.get(2)?,
            batch_dir: r.get(3)?,
            world_line_code: r.get(4)?,
            scope: r.get(5)?,
            tool_chain: r.get(6)?,
            started_at: r.get(7)?,
            ended_at: r.get(8)?,
            notes: r.get(9)?,
            created_at: r.get(10)?,
            asset_count: r.get(11)?,
            character_count: r.get(12)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

fn load_prompts(conn: &Connection, asset_id: i64) -> Result<Vec<ProcessPrompt>> {
    let mut stmt = conn.prepare(
        "SELECT prompt_text, negative_prompt, model_name, seed, source_doc, created_at
         FROM prompt_records WHERE asset_id = ?1 ORDER BY id DESC",
    )?;
    let rows = stmt.query_map(params![asset_id], |r| {
        Ok(ProcessPrompt {
            prompt_text: r.get(0)?,
            negative_prompt: r.get(1)?,
            model_name: r.get(2)?,
            seed: r.get(3)?,
            source_doc: r.get(4)?,
            created_at: r.get(5)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

/// 读取单个角色的完整过程档案（含每一张过程稿的条目）。
pub fn character_detail(conn: &Connection, character_id: i64) -> Result<Option<CharacterProvenanceDetail>> {
    let char_row: Option<(i64, String, String, String, String, String, Option<i64>)> = conn
        .query_row(
            "SELECT id, code, slug, name_zh, name_en, archetype, canonical_asset_id
             FROM characters WHERE id = ?1",
            params![character_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()?;
    let Some((cid, code, slug, name_zh, name_en, archetype, canonical_asset_id)) = char_row else {
        return Ok(None);
    };

    // 世界线
    let worlds = load_worlds(conn)?;
    let mut world_names: Vec<String> = Vec::new();
    let mut world_codes: BTreeSet<String> = BTreeSet::new();
    {
        let mut stmt = conn.prepare(
            "SELECT w.id, w.name FROM world_members wm JOIN worlds w ON w.id = wm.world_id WHERE wm.character_id = ?1",
        )?;
        let mut rows = stmt.query(params![character_id])?;
        while let Some(row) = rows.next()? {
            let wid: i64 = row.get(0)?;
            let wname: String = row.get(1)?;
            if let Some((_, code)) = worlds.get(&wid) {
                if !code.is_empty() {
                    world_codes.insert(code.clone());
                }
            }
            if !wname.is_empty() {
                world_names.push(wname);
            }
        }
    }
    let world_line_code = world_codes.iter().cloned().collect::<Vec<_>>().join(" + ");

    // 谱系计数
    let mut lineage_in: HashMap<i64, i64> = HashMap::new();
    let mut lineage_out: HashMap<i64, i64> = HashMap::new();
    {
        let mut stmt =
            conn.prepare("SELECT parent_asset_id, COUNT(*) FROM lineage_edges GROUP BY parent_asset_id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            lineage_out.insert(row.get(0)?, row.get(1)?);
        }
        let mut stmt =
            conn.prepare("SELECT child_asset_id, COUNT(*) FROM lineage_edges GROUP BY child_asset_id")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            lineage_in.insert(row.get(0)?, row.get(1)?);
        }
    }

    let mut entries: Vec<ProcessEntry> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.filename, a.primary_path, a.folder_name, a.sha256, a.asset_type, a.engine,
                    a.status, a.version_num, a.iteration_note, a.created_at, a.thumb_rel,
                    COALESCE(p.stage,'explore'), COALESCE(p.evidence,'none'), COALESCE(p.iteration_note,''),
                    COALESCE(p.selected_reason,''), COALESCE(p.recorded_at,''), COALESCE(p.updated_at,''),
                    COALESCE(p.session_id,0), COALESCE(s.slug,''), COALESCE(s.title,'')
             FROM assets a
             JOIN asset_characters ac ON ac.asset_id = a.id
             LEFT JOIN asset_process p ON p.asset_id = a.id
             LEFT JOIN creation_sessions s ON s.id = p.session_id
             WHERE ac.character_id = ?1 AND a.is_removed = 0
             ORDER BY a.created_at, a.id",
        )?;
        let mut rows = stmt.query(params![character_id])?;
        while let Some(row) = rows.next()? {
            let stage: String = row.get(12)?;
            let evidence: String = row.get(13)?;
            let asset_id: i64 = row.get(0)?;
            let prompts = load_prompts(conn, asset_id)?;
            entries.push(ProcessEntry {
                asset_id,
                filename: row.get(1)?,
                primary_path: row.get(2)?,
                folder_name: row.get(3)?,
                sha256: row.get(4)?,
                asset_type: row.get(5)?,
                engine: row.get(6)?,
                status: row.get(7)?,
                version_num: row.get(8)?,
                iteration_note: row.get(9)?,
                created_at: row.get(10)?,
                stage_label: stage_label(&stage).to_string(),
                stage,
                evidence_label: evidence_label(&evidence).to_string(),
                evidence,
                selected_reason: row.get(15)?,
                recorded_at: row.get(16)?,
                updated_at: row.get(17)?,
                session_id: row.get(18)?,
                session_slug: row.get(19)?,
                session_title: row.get(20)?,
                prompt_count: prompts.len() as i64,
                lineage_in: lineage_in.get(&asset_id).copied().unwrap_or(0),
                lineage_out: lineage_out.get(&asset_id).copied().unwrap_or(0),
                prompts,
                is_canonical: canonical_asset_id == Some(asset_id),
                thumb_rel: row.get(11)?,
            });
        }
    }

    // 谱系链路端点（含跨角色与范围外邻居），保证「谱系入 N / 出 N」可逐条复核
    let mut lineage_links: Vec<LineageNeighbor> = Vec::new();
    {
        // own    = 本角色自身的资产
        // roster = 与 47 位原创角色中任意一位关联的全部资产（原创角色全集）
        // 二者之外才是真正的「范围外」素材（实测全库仅 1 条）
        let own: HashSet<i64> = entries.iter().map(|e| e.asset_id).collect();
        let roster: HashSet<i64> = load_roster_assets(conn)?;
        let mut stmt = conn.prepare(
            "SELECT e.id, e.parent_asset_id, e.child_asset_id, e.relation_type, e.note,
                    pa.filename, pa.sha256, pa.primary_path,
                    ca.filename, ca.sha256, ca.primary_path
             FROM lineage_edges e
             JOIN assets pa ON pa.id = e.parent_asset_id
             JOIN assets ca ON ca.id = e.child_asset_id
             WHERE e.parent_asset_id IN (SELECT asset_id FROM asset_characters WHERE character_id = ?1)
                OR e.child_asset_id IN (SELECT asset_id FROM asset_characters WHERE character_id = ?1)
             ORDER BY e.id",
        )?;
        let mut rows = stmt.query(params![character_id])?;
        while let Some(row) = rows.next()? {
            let edge_id: i64 = row.get(0)?;
            let pid: i64 = row.get(1)?;
            let cid: i64 = row.get(2)?;
            let rtype: String = row.get(3)?;
            let note: String = row.get(4)?;
            let pname: String = row.get(5)?;
            let psha: String = row.get(6)?;
            let ppath: String = row.get(7)?;
            let cname: String = row.get(8)?;
            let csha: String = row.get(9)?;
            let cpath: String = row.get(10)?;

            let scope_of = |aid: i64| -> &'static str {
                if own.contains(&aid) {
                    "character"
                } else if roster.contains(&aid) {
                    "roster"
                } else {
                    "outside"
                }
            };

            let pscope = scope_of(pid);
            let cscope = scope_of(cid);

            lineage_links.push(LineageNeighbor {
                edge_id,
                direction: "parent".into(),
                relation_type: rtype.clone(),
                note: note.clone(),
                asset_id: pid,
                filename: pname,
                sha256: psha,
                primary_path: ppath,
                scope: pscope.to_string(),
                in_scope: pscope != "outside",
            });
            lineage_links.push(LineageNeighbor {
                edge_id,
                direction: "child".into(),
                relation_type: rtype,
                note,
                asset_id: cid,
                filename: cname,
                sha256: csha,
                primary_path: cpath,
                scope: cscope.to_string(),
                in_scope: cscope != "outside",
            });
        }
    }

    // 汇总
    let mut stages = StageCounts::default();
    let mut evidence = EvidenceCounts::default();
    let mut prompt_covered = 0i64;
    let mut lineage_covered = 0i64;
    let mut sessions: Vec<String> = Vec::new();
    let mut first_at = String::new();
    let mut last_at = String::new();
    for e in &entries {
        match e.stage.as_str() {
            STAGE_SELECTED => stages.selected += 1,
            STAGE_CANDIDATE => stages.candidate += 1,
            STAGE_DISCARDED => stages.discarded += 1,
            _ => stages.explore += 1,
        }
        match e.evidence.as_str() {
            EVIDENCE_FULL => evidence.full += 1,
            EVIDENCE_PARTIAL => evidence.partial += 1,
            _ => evidence.none += 1,
        }
        if e.prompt_count > 0 {
            prompt_covered += 1;
        }
        if e.lineage_in + e.lineage_out > 0 {
            lineage_covered += 1;
        }
        if !e.session_title.is_empty() && !sessions.contains(&e.session_title) {
            sessions.push(e.session_title.clone());
        }
        let t = norm_time(&e.created_at);
        if first_at.is_empty() || t < first_at {
            first_at = t.clone();
        }
        if t > last_at {
            last_at = t;
        }
    }

    let seed_available = entries
        .iter()
        .any(|e| e.prompts.iter().any(|p| !p.seed.trim().is_empty()));
    let note_available = entries.iter().any(|e| !e.iteration_note.trim().is_empty());
    // 范围外 = 端点不在原创角色全集内；跨角色 = 在全集内但不属于本角色
    let roster_character_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM characters", [], |r| r.get(0))
        .unwrap_or(0);
    let external_links = lineage_links.iter().filter(|l| l.scope == "outside").count();
    let cross_character_links = lineage_links.iter().filter(|l| l.scope == "roster").count();

    let disclosure = vec![
        "本档案的证据仅来自 OC Asset Studio 库内可查证的字段：提示词记录（prompt_records）、参考图与父稿谱系（lineage_edges）、版本号（version_num）、文件时间戳与 sha256 指纹。未做任何主观补写。".to_string(),
        if seed_available {
            "部分记录含随机种子，已如实展示。".to_string()
        } else {
            "随机种子（seed）在本批资产中全部为空：上游 image_gen 不返回种子，历史资产无法追溯补全，此处如实标注「上游未提供」，不做推测。".to_string()
        },
        if note_available {
            "存在过程备注（iteration_note）的资产已原样引用。".to_string()
        } else {
            "过程备注（iteration_note）在本批资产中全部为空：本项目此前未启用 studio_log 旁车登记，因此没有逐张的创作意图记录，档案不以任何方式代写。".to_string()
        },
        "「仅文件指纹」证据等级表示该资产目前只有文件时间戳与 sha256 校验值两项可查证事实，不等同于完整的创作过程记录。".to_string(),
        "阶段（探索稿/候选稿/入选稿/淘汰稿）由库内状态字段与版本链推导：canonical 资产、status=final 或已收入合集者记为入选稿；status=candidate 或 version_num≥2 者记为候选稿；其余记为探索稿。".to_string(),
        if external_links == 0 {
            format!(
                "本角色的全部谱系端点（父稿/参考图）均落在「{} 位原创角色」范围内，已逐条列出文件名、sha256 与关系类型，便于复核。",
                roster_character_count
            )
        } else {
            format!(
                "本角色有 {} 条谱系端点不在「{} 位原创角色」范围内（属同一创作链路的外来素材，如风格参考图），已按原样列出文件名、sha256 与关系类型，便于复核，不做隐藏。",
                external_links, roster_character_count
            )
        },
        if cross_character_links == 0 {
            "本角色没有引用其他原创角色的资产作为父稿或参考图。".to_string()
        } else {
            format!(
                "本角色有 {} 条谱系端点属于其他原创角色（同属原创角色全集，但非本角色自身资产），已逐条列出并标注归属层级。",
                cross_character_links
            )
        },
    ];

    let summary = CharacterProvenanceSummary {
        character_id: cid,
        code,
        slug,
        name_zh,
        name_en,
        archetype,
        world_line_code,
        world_names,
        canonical_asset_id,
        asset_total: entries.len() as i64,
        stages,
        evidence,
        prompt_covered,
        lineage_covered,
        session_count: sessions.len() as i64,
        sessions,
        first_asset_at: first_at,
        last_asset_at: last_at,
    };

    Ok(Some(CharacterProvenanceDetail {
        summary,
        roster_character_count,
        entries,
        lineage_links,
        disclosure,
    }))
}

/// 全部角色的档案摘要。
pub fn character_summaries(conn: &Connection) -> Result<Vec<CharacterProvenanceSummary>> {
    let ids: Vec<i64> = {
        // code 是文本列，库内既有零填充 '01'..'47' 也有 '48'..'197'，
        // 文本排序会把 '100' 排到 '48' 前面；统一按数值排序，code 文本作为次级键保证确定性。
        let mut stmt = conn.prepare(
            "SELECT id FROM characters ORDER BY CAST(code AS INTEGER) ASC, code ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, i64>(0))?;
        let mut v = Vec::new();
        for r in rows {
            v.push(r?);
        }
        v
    };
    let mut out = Vec::new();
    for id in ids {
        if let Some(d) = character_detail(conn, id)? {
            out.push(d.summary);
        }
    }
    Ok(out)
}

/// 全库概览：用于档案页顶部的统计条。
pub fn library_overview(conn: &Connection) -> Result<serde_json::Value> {
    let summaries = character_summaries(conn)?;
    let sessions = list_sessions(conn)?;
    let mut stages = StageCounts::default();
    let mut evidence = EvidenceCounts::default();
    let mut assets = 0i64;
    let mut prompt_covered = 0i64;
    for s in &summaries {
        stages.explore += s.stages.explore;
        stages.candidate += s.stages.candidate;
        stages.selected += s.stages.selected;
        stages.discarded += s.stages.discarded;
        evidence.full += s.evidence.full;
        evidence.partial += s.evidence.partial;
        evidence.none += s.evidence.none;
        assets += s.asset_total;
        prompt_covered += s.prompt_covered;
    }
    let library_asset_total: i64 = conn
        .query_row("SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1", [], |r| r.get(0))
        .unwrap_or(0);
    let library_coverage_percent = if library_asset_total > 0 {
        (assets as f64 / library_asset_total as f64) * 100.0
    } else {
        0.0
    };
    Ok(serde_json::json!({
        "character_count": summaries.len(),
        "assets_with_process": assets,
        "library_asset_total": library_asset_total,
        "library_coverage_percent": library_coverage_percent,
        "session_count": sessions.len(),
        "stages": stages,
        "evidence": evidence,
        "evidence_coverage_percent": evidence.coverage_percent(),
        "prompt_covered": prompt_covered,
        "generated_at": now_iso(),
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct AttachProcessItem {
    pub asset_id: Option<i64>,
    pub path: Option<String>,
    pub version_num: Option<i64>,
    pub stage: Option<String>,
    pub iteration_note: Option<String>,
    pub prompt_text: Option<String>,
    pub model_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AttachProcessReq {
    pub character_id: Option<i64>,
    pub stack_key: Option<String>,
    pub target_asset_id: Option<i64>,
    pub auto_chain_lineage: Option<bool>,
    pub items: Vec<AttachProcessItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AttachProcessResult {
    pub attached_count: usize,
    pub lineage_created: usize,
    pub stack_key: String,
    pub asset_ids: Vec<i64>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateProcessEntryReq {
    pub version_num: Option<i64>,
    pub stack_key: Option<String>,
    pub stage: Option<String>,
    pub iteration_note: Option<String>,
    pub prompt_text: Option<String>,
    pub model_name: Option<String>,
}

fn normalize_stage(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("").trim().to_lowercase().as_str() {
        "selected" | "final" => STAGE_SELECTED,
        "candidate" => STAGE_CANDIDATE,
        "discarded" | "rejected" => STAGE_DISCARDED,
        _ => STAGE_EXPLORE,
    }
}

fn recompute_evidence_level(conn: &Connection, asset_id: i64, iteration_note: &str) -> &'static str {
    let (sha, version_num): (String, i64) = conn
        .query_row(
            "SELECT COALESCE(sha256,''), COALESCE(version_num,1) FROM assets WHERE id = ?1",
            [asset_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or_else(|_| (String::new(), 1));
    let pcount: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM prompt_records WHERE asset_id = ?1",
            [asset_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let lcount: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM lineage_edges WHERE parent_asset_id = ?1 OR child_asset_id = ?1",
            [asset_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if pcount > 0 && lcount > 0 && !sha.trim().is_empty() && version_num >= 1 {
        EVIDENCE_FULL
    } else if pcount > 0 || lcount > 0 || version_num > 1 || !iteration_note.trim().is_empty() {
        EVIDENCE_PARTIAL
    } else {
        EVIDENCE_NONE
    }
}

/// 人工拖拽 / 选择过程稿并设置版本号、阶段、备注，自动串联 V1→V2→V3 演进链。
pub fn attach_process_entries(
    conn: &Connection,
    req: &AttachProcessReq,
) -> Result<AttachProcessResult> {
    ensure_schema(conn)?;
    if req.items.is_empty() {
        return Err(anyhow::anyhow!("请至少提供 1 张过程稿"));
    }

    let now = now_iso();
    let mut warnings: Vec<String> = Vec::new();

    // 1. 若部分条目传了本地磁盘路径（非 asset_id），先走 drag_import::import_paths 幂等入库
    let mut path_to_id: HashMap<String, i64> = HashMap::new();
    let raw_paths: Vec<String> = req
        .items
        .iter()
        .filter(|it| it.asset_id.is_none())
        .filter_map(|it| it.path.as_ref().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    if !raw_paths.is_empty() {
        let summary = crate::drag_import::import_paths(&raw_paths)?;
        for item in &summary.items {
            if let Some(aid) = item.asset_id {
                path_to_id.insert(path_key(&item.path), aid);
                if let Ok(canon) = canonicalize_clean(std::path::Path::new(&item.path)) {
                    path_to_id.insert(path_key(&canon.to_string_lossy()), aid);
                }
            } else if !item.reason.is_empty() {
                warnings.push(format!("{}: {}", item.path, item.reason));
            }
        }
    }

    // 2. 决定本组过程稿的统一 stack_key
    let stack_key = if let Some(ref sk) = req.stack_key {
        let trimmed = sk.trim();
        if !trimmed.is_empty() {
            trimmed.to_string()
        } else {
            format!("manual-process-{}", chrono::Utc::now().timestamp())
        }
    } else if let Some(tid) = req.target_asset_id {
        let existing_sk: String = conn
            .query_row("SELECT COALESCE(stack_key,'') FROM assets WHERE id = ?1", [tid], |r| r.get(0))
            .unwrap_or_default();
        if !existing_sk.trim().is_empty() {
            existing_sk
        } else {
            format!("manual-stack-asset-{}", tid)
        }
    } else if let Some(cid) = req.character_id {
        format!("manual-stack-char-{}-{}", cid, chrono::Utc::now().format("%Y%m%d%H%M%S"))
    } else {
        format!("manual-stack-{}", chrono::Utc::now().format("%Y%m%d%H%M%S"))
    };

    // 3. 确保存在一个“人工过程稿归档”批次 session（方便批次时间线展示）
    let manual_slug = "manual-process-archive";
    conn.execute(
        "INSERT OR IGNORE INTO creation_sessions (slug, title, batch_dir, world_line_code, scope, tool_chain, started_at, ended_at, notes, created_at)
         VALUES (?1, '人工拖拽与版本归档', '手工登记（保留原文件绝对路径）', '', '人工归档过程稿', 'manual-ui', ?2, ?2, '用户在 OC Asset Studio 中手动拖入并标注版本号/阶段的过程稿记录。', ?2)",
        params![manual_slug, now],
    )?;
    let manual_session_id: i64 = conn.query_row(
        "SELECT id FROM creation_sessions WHERE slug = ?1",
        params![manual_slug],
        |r| r.get(0),
    )?;

    // 4. 逐条写入 assets(version_num/stack_key)、asset_characters、prompt_records、asset_process
    let mut resolved: Vec<(i64, i64, String, String)> = Vec::new(); // (asset_id, version_num, stage, note)
    for (idx, it) in req.items.iter().enumerate() {
        let aid = if let Some(id) = it.asset_id {
            let exists: bool = conn
                .query_row("SELECT 1 FROM assets WHERE id = ?1", [id], |_| Ok(true))
                .unwrap_or(false);
            if !exists {
                warnings.push(format!("资产 #{} 不存在，已跳过", id));
                continue;
            }
            id
        } else if let Some(ref p) = it.path {
            let p_trim = p.trim();
            if let Some(&id) = path_to_id.get(&path_key(p_trim)) {
                id
            } else if let Ok(canon) = canonicalize_clean(std::path::Path::new(p_trim)) {
                if let Some(&id) = path_to_id.get(&path_key(&canon.to_string_lossy())) {
                    id
                } else {
                    warnings.push(format!("路径未能入库: {}", p_trim));
                    continue;
                }
            } else {
                warnings.push(format!("路径未能入库: {}", p_trim));
                continue;
            }
        } else {
            continue;
        };

        let ver = it.version_num.unwrap_or((idx as i64) + 1).max(1);
        let stage = normalize_stage(it.stage.as_deref()).to_string();
        let note = it.iteration_note.as_deref().unwrap_or("").trim().to_string();

        conn.execute(
            "UPDATE assets SET version_num = ?1, stack_key = ?2, manual_locked = 1, updated_at = ?3 WHERE id = ?4",
            params![ver, stack_key, now, aid],
        )?;

        if let Some(cid) = req.character_id {
            conn.execute(
                "INSERT OR IGNORE INTO asset_characters (asset_id, character_id, role) VALUES (?1, ?2, 'protagonist')",
                params![aid, cid],
            )?;
        }

        if let Some(ref pt) = it.prompt_text {
            let pt_trim = pt.trim();
            if !pt_trim.is_empty() {
                let model = it.model_name.as_deref().unwrap_or("").trim();
                let exists: bool = conn
                    .query_row(
                        "SELECT 1 FROM prompt_records WHERE asset_id = ?1 AND prompt_text = ?2",
                        params![aid, pt_trim],
                        |_| Ok(true),
                    )
                    .unwrap_or(false);
                if !exists {
                    conn.execute(
                        "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, seed, params_json, source_doc, created_at)
                         VALUES (?1, ?2, '', ?3, '', '{}', 'manual-ui', ?4)",
                        params![aid, pt_trim, model, now],
                    )?;
                }
            }
        }

        resolved.push((aid, ver, stage, note));
    }

    // 5. 自动串联 V1 -> V2 -> V3 演进谱系边（若启用）
    let mut lineage_created = 0usize;
    if req.auto_chain_lineage.unwrap_or(true) && !resolved.is_empty() {
        let mut chain: Vec<(i64, i64)> = resolved.iter().map(|(id, ver, _, _)| (*ver, *id)).collect();
        chain.sort_by_key(|(ver, id)| (*ver, *id));
        chain.dedup_by_key(|(_, id)| *id);
        for w in chain.windows(2) {
            let (v_prev, p_id) = w[0];
            let (v_next, c_id) = w[1];
            if p_id != c_id {
                let edge_note = format!("人工过程稿版本链 V{} → V{}", v_prev, v_next);
                lineage_created += conn.execute(
                    "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at)
                     VALUES (?1, ?2, 'evolved_from', ?3, ?4)",
                    params![p_id, c_id, edge_note, now],
                )?;
            }
        }
        // 若指定了目标定稿资产且不在本批内，将本批最高版本连到目标定稿
        if let Some(tid) = req.target_asset_id {
            if !chain.iter().any(|(_, id)| *id == tid) {
                if let Some(&(v_last, last_id)) = chain.last() {
                    if last_id != tid {
                        let edge_note = format!("过程稿 V{} 演进至定稿", v_last);
                        lineage_created += conn.execute(
                            "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at)
                             VALUES (?1, ?2, 'evolved_from', ?3, ?4)",
                            params![last_id, tid, edge_note, now],
                        )?;
                    }
                }
            }
        }
    }

    // 6. 写入/更新 asset_process 并按真实可查证字段重算证据等级
    let mut asset_ids = Vec::with_capacity(resolved.len());
    for (aid, ver, stage, note) in &resolved {
        let evidence = recompute_evidence_level(conn, *aid, note);
        let reason = format!("人工归档过程稿（V{} · {}）", ver, stage_label(stage));
        conn.execute(
            "INSERT INTO asset_process (asset_id, session_id, stage, evidence, iteration_note, selected_reason, recorded_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
             ON CONFLICT(asset_id) DO UPDATE SET
               session_id = COALESCE(asset_process.session_id, excluded.session_id),
               stage = excluded.stage,
               evidence = excluded.evidence,
               iteration_note = excluded.iteration_note,
               selected_reason = excluded.selected_reason,
               updated_at = excluded.updated_at",
            params![aid, manual_session_id, stage, evidence, note, reason, now],
        )?;
        asset_ids.push(*aid);
    }

    Ok(AttachProcessResult {
        attached_count: asset_ids.len(),
        lineage_created,
        stack_key,
        asset_ids,
        warnings,
    })
}

/// 在过程稿明细表里内联修改单条资产的版本号（第几版）、阶段与过程备注，并重算证据等级。
pub fn update_process_entry(
    conn: &Connection,
    asset_id: i64,
    req: &UpdateProcessEntryReq,
) -> Result<serde_json::Value> {
    ensure_schema(conn)?;
    let exists: bool = conn
        .query_row("SELECT 1 FROM assets WHERE id = ?1", [asset_id], |_| Ok(true))
        .unwrap_or(false);
    if !exists {
        return Err(anyhow::anyhow!("资产 #{} 不存在", asset_id));
    }

    let now = now_iso();
    if let Some(v) = req.version_num {
        conn.execute(
            "UPDATE assets SET version_num = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
            params![v.max(1), now, asset_id],
        )?;
    }
    if let Some(ref sk) = req.stack_key {
        let trimmed = sk.trim();
        if !trimmed.is_empty() {
            conn.execute(
                "UPDATE assets SET stack_key = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
                params![trimmed, now, asset_id],
            )?;
        }
    }
    if let Some(ref pt) = req.prompt_text {
        let pt_trim = pt.trim();
        if !pt_trim.is_empty() {
            let model = req.model_name.as_deref().unwrap_or("").trim();
            let p_exists: bool = conn
                .query_row(
                    "SELECT 1 FROM prompt_records WHERE asset_id = ?1 AND prompt_text = ?2",
                    params![asset_id, pt_trim],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if !p_exists {
                conn.execute(
                    "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, seed, params_json, source_doc, created_at)
                     VALUES (?1, ?2, '', ?3, '', '{}', 'manual-ui', ?4)",
                    params![asset_id, pt_trim, model, now],
                )?;
            }
        }
    }

    let (cur_stage, cur_note, cur_reason): (String, String, String) = conn
        .query_row(
            "SELECT stage, iteration_note, selected_reason FROM asset_process WHERE asset_id = ?1",
            [asset_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap_or_else(|_| (STAGE_EXPLORE.to_string(), String::new(), String::new()));

    let new_stage = match req.stage.as_deref() {
        Some(s) => normalize_stage(Some(s)).to_string(),
        None => cur_stage,
    };
    let new_note = match req.iteration_note.as_deref() {
        Some(n) => n.trim().to_string(),
        None => cur_note,
    };
    let cur_ver: i64 = conn
        .query_row("SELECT COALESCE(version_num, 1) FROM assets WHERE id = ?1", [asset_id], |r| r.get(0))
        .unwrap_or(1);
    let new_reason = if req.stage.is_some() || req.version_num.is_some() {
        format!("人工调整版本/阶段（V{} · {}）", cur_ver, stage_label(&new_stage))
    } else if !cur_reason.is_empty() {
        cur_reason
    } else {
        format!("人工归档过程稿（V{} · {}）", cur_ver, stage_label(&new_stage))
    };
    let evidence = recompute_evidence_level(conn, asset_id, &new_note);

    conn.execute(
        "INSERT INTO asset_process (asset_id, session_id, stage, evidence, iteration_note, selected_reason, recorded_at, updated_at)
         VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(asset_id) DO UPDATE SET
           stage = excluded.stage,
           evidence = excluded.evidence,
           iteration_note = excluded.iteration_note,
           selected_reason = excluded.selected_reason,
           updated_at = excluded.updated_at",
        params![asset_id, new_stage, evidence, new_note, new_reason, now],
    )?;

    Ok(serde_json::json!({
        "ok": true,
        "asset_id": asset_id,
        "version_num": cur_ver,
        "stage": new_stage,
        "stage_label": stage_label(&new_stage),
        "evidence": evidence,
        "evidence_label": evidence_label(evidence),
        "iteration_note": new_note,
        "selected_reason": new_reason,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_attach_and_update_process_entries_and_chain_lineage() {
        let conn = Connection::open_in_memory().expect("open mem db");
        crate::db::init_db_on_conn(&conn).expect("init db");
        let now = now_iso();
        conn.execute(
            "INSERT INTO characters (id, code, slug, name_zh, name_en, created_at, updated_at)
             VALUES (1, '01', 'nagi', '苍井 凪', 'Nagi', ?1, ?1)",
            params![now],
        ).unwrap();
        for i in 1..=3 {
            conn.execute(
                "INSERT INTO assets (id, sha256, primary_path, filename, folder_name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'drafts', ?5, ?5)",
                params![i, format!("sha_{:060}", i), format!("/tmp/draft_v{}.png", i), format!("draft_v{}.png", i), now],
            ).unwrap();
        }

        let res = attach_process_entries(
            &conn,
            &AttachProcessReq {
                character_id: Some(1),
                stack_key: Some("nagi-seaside".to_string()),
                target_asset_id: None,
                auto_chain_lineage: Some(true),
                items: vec![
                    AttachProcessItem {
                        asset_id: Some(1),
                        path: None,
                        version_num: Some(1),
                        stage: Some("explore".to_string()),
                        iteration_note: Some("初版构图".to_string()),
                        prompt_text: Some("seaside girl v1".to_string()),
                        model_name: Some("niji-6".to_string()),
                    },
                    AttachProcessItem {
                        asset_id: Some(2),
                        path: None,
                        version_num: Some(2),
                        stage: Some("candidate".to_string()),
                        iteration_note: None,
                        prompt_text: None,
                        model_name: None,
                    },
                    AttachProcessItem {
                        asset_id: Some(3),
                        path: None,
                        version_num: Some(3),
                        stage: Some("selected".to_string()),
                        iteration_note: Some("最终定稿".to_string()),
                        prompt_text: None,
                        model_name: None,
                    },
                ],
            },
        )
        .expect("attach");

        assert_eq!(res.attached_count, 3);
        assert_eq!(res.lineage_created, 2);

        // V1 has prompt + lineage + sha256 + version_num >= 1 => evidence == full
        let ev1: String = conn.query_row("SELECT evidence FROM asset_process WHERE asset_id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(ev1, "full");
        // V2 has lineage + version_num=2 (no prompt) => evidence == partial
        let ev2: String = conn.query_row("SELECT evidence FROM asset_process WHERE asset_id = 2", [], |r| r.get(0)).unwrap();
        assert_eq!(ev2, "partial");

        // Update V2 -> V4 with note
        let upd = update_process_entry(
            &conn,
            2,
            &UpdateProcessEntryReq {
                version_num: Some(4),
                stack_key: None,
                stage: Some("selected".to_string()),
                iteration_note: Some("二次精修".to_string()),
                prompt_text: None,
                model_name: None,
            },
        )
        .expect("update");
        assert_eq!(upd["version_num"], 4);
        assert_eq!(upd["stage"], "selected");
        assert_eq!(upd["iteration_note"], "二次精修");
    }
}
