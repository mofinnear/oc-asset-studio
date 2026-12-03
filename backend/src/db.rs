use anyhow::Result;
use chrono::Utc;
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet, VecDeque};

use crate::config::{db_path, ensure_runtime_dirs};
use crate::models::{
    AssetAlias, AssetDetail, AssetItem, CharacterBrief, CharacterItem, LineageEdgeDto,
    LineageGraph, LineageLinkNode, PackRecord, PromptRecord, ScanRoot, SummaryStats,
};

pub fn utc_now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn open_conn() -> Result<Connection> {
    ensure_runtime_dirs()?;
    let conn = Connection::open(db_path())?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         PRAGMA busy_timeout=5000;",
    )?;
    Ok(conn)
}

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS scan_roots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_scanned_at TEXT
);

CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL DEFAULT '',
    slug TEXT NOT NULL UNIQUE,
    name_zh TEXT NOT NULL,
    name_en TEXT NOT NULL DEFAULT '',
    archetype TEXT NOT NULL DEFAULT '',
    visual_hooks TEXT NOT NULL DEFAULT '',
    outfit TEXT NOT NULL DEFAULT '',
    scene_fit TEXT NOT NULL DEFAULT '',
    palette_json TEXT NOT NULL DEFAULT '[]',
    baseline_prompt TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    canonical_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sha256 TEXT NOT NULL UNIQUE,
    primary_path TEXT NOT NULL,
    filename TEXT NOT NULL,
    folder_name TEXT NOT NULL,
    width INTEGER NOT NULL DEFAULT 0,
    height INTEGER NOT NULL DEFAULT 0,
    aspect_ratio TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    asset_type TEXT NOT NULL DEFAULT 'wallpaper',
    style_line TEXT NOT NULL DEFAULT 'cel-anime',
    engine TEXT NOT NULL DEFAULT 'codex',
    status TEXT NOT NULL DEFAULT 'draft',
    rating INTEGER NOT NULL DEFAULT 0,
    stack_key TEXT NOT NULL DEFAULT '',
    version_num INTEGER NOT NULL DEFAULT 1,
    iteration_note TEXT NOT NULL DEFAULT '',
    dominant_colors_json TEXT NOT NULL DEFAULT '[]',
    thumb_rel TEXT NOT NULL DEFAULT '',
    manual_locked INTEGER NOT NULL DEFAULT 0,
    is_removed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL UNIQUE,
    folder_name TEXT NOT NULL,
    is_archived_copy INTEGER NOT NULL DEFAULT 0,
    exists_on_disk INTEGER NOT NULL DEFAULT 1,
    discovered_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_characters (
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'protagonist',
    PRIMARY KEY (asset_id, character_id)
);

CREATE TABLE IF NOT EXISTS lineage_edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    child_asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL DEFAULT 'evolved_from',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(parent_asset_id, child_asset_id, relation_type)
);

CREATE TABLE IF NOT EXISTS prompt_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    prompt_text TEXT NOT NULL DEFAULT '',
    negative_prompt TEXT NOT NULL DEFAULT '',
    model_name TEXT NOT NULL DEFAULT '',
    seed TEXT NOT NULL DEFAULT '',
    params_json TEXT NOT NULL DEFAULT '{}',
    source_doc TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    master_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    output_dir TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    log_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
    asset_id UNINDEXED,
    filename,
    folder_name,
    stack_key,
    iteration_note,
    prompt_text,
    character_names
);

CREATE INDEX IF NOT EXISTS idx_assets_stack ON assets(stack_key);
CREATE INDEX IF NOT EXISTS idx_assets_type ON assets(asset_type);
CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);
CREATE INDEX IF NOT EXISTS idx_edges_parent ON lineage_edges(parent_asset_id);
CREATE INDEX IF NOT EXISTS idx_edges_child ON lineage_edges(child_asset_id);
CREATE INDEX IF NOT EXISTS idx_prompts_asset ON prompt_records(asset_id);
"#;

pub fn init_db() -> Result<()> {
    let conn = open_conn()?;
    conn.execute_batch(SCHEMA_SQL)?;
    Ok(())
}

pub fn rebuild_fts(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM assets_fts", [])?;
    let mut stmt = conn.prepare(
        r#"
        SELECT
            a.id,
            a.filename,
            a.folder_name,
            a.stack_key,
            a.iteration_note,
            COALESCE(GROUP_CONCAT(DISTINCT p.prompt_text), ''),
            COALESCE(GROUP_CONCAT(DISTINCT c.name_zh || ' ' || c.slug), '')
        FROM assets a
        LEFT JOIN prompt_records p ON p.asset_id = a.id
        LEFT JOIN asset_characters ac ON ac.asset_id = a.id
        LEFT JOIN characters c ON c.id = ac.character_id
        WHERE a.is_removed = 0
        GROUP BY a.id
        "#,
    )?;
    let rows: Vec<(i64, String, String, String, String, String, String)> = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ))
        })?
        .filter_map(|x| x.ok())
        .collect();

    let mut ins = conn.prepare(
        "INSERT INTO assets_fts (asset_id, filename, folder_name, stack_key, iteration_note, prompt_text, character_names) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )?;
    for row in rows {
        ins.execute(params![row.0, row.1, row.2, row.3, row.4, row.5, row.6])?;
    }
    Ok(())
}

pub fn get_summary(conn: &Connection) -> Result<SummaryStats> {
    let total_assets: i64 =
        conn.query_row("SELECT COUNT(*) FROM assets WHERE is_removed = 0", [], |r| r.get(0))?;
    let final_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND status = 'final'",
        [],
        |r| r.get(0),
    )?;
    let total_aliases: i64 = conn.query_row(
        "SELECT COUNT(*) FROM asset_aliases aa JOIN assets a ON a.id = aa.asset_id WHERE a.is_removed = 0 AND aa.exists_on_disk = 1",
        [],
        |r| r.get(0),
    )?;
    let total_characters: i64 =
        conn.query_row("SELECT COUNT(*) FROM characters", [], |r| r.get(0))?;
    let total_prompts: i64 =
        conn.query_row("SELECT COUNT(*) FROM prompt_records", [], |r| r.get(0))?;
    let total_edges: i64 =
        conn.query_row("SELECT COUNT(*) FROM lineage_edges", [], |r| r.get(0))?;
    let total_packs: i64 = conn.query_row("SELECT COUNT(*) FROM packs", [], |r| r.get(0))?;

    Ok(SummaryStats {
        total_assets,
        final_assets,
        total_aliases,
        duplicate_copies: (total_aliases - total_assets).max(0),
        total_characters,
        total_prompts,
        total_edges,
        total_packs,
    })
}

pub fn list_scan_roots(conn: &Connection) -> Result<Vec<ScanRoot>> {
    let mut stmt = conn.prepare(
        "SELECT id, path, label, enabled, last_scanned_at FROM scan_roots ORDER BY id ASC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ScanRoot {
                id: r.get(0)?,
                path: r.get(1)?,
                label: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                last_scanned_at: r.get(4)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

pub fn list_characters(conn: &Connection) -> Result<Vec<CharacterItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT
            c.id, c.code, c.slug, c.name_zh, c.name_en, c.archetype,
            c.visual_hooks, c.outfit, c.scene_fit, c.palette_json,
            c.baseline_prompt, c.negative_prompt, c.canonical_asset_id,
            ca.thumb_rel, ca.primary_path, c.notes,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0 AND a.asset_type = 'sheet') AS sheet_count,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0 AND a.asset_type IN ('wallpaper', 'pilot')) AS wallpaper_count,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0) AS total_assets
        FROM characters c
        LEFT JOIN assets ca ON ca.id = c.canonical_asset_id
        ORDER BY c.code ASC, c.id ASC
        "#,
    )?;
    let rows = stmt
        .query_map([], |r| {
            let pal_str: String = r.get(9)?;
            let palette: Vec<String> = serde_json::from_str(&pal_str).unwrap_or_default();
            let thumb_rel: Option<String> = r.get(13)?;
            Ok(CharacterItem {
                id: r.get(0)?,
                code: r.get(1)?,
                slug: r.get(2)?,
                name_zh: r.get(3)?,
                name_en: r.get(4)?,
                archetype: r.get(5)?,
                visual_hooks: r.get(6)?,
                outfit: r.get(7)?,
                scene_fit: r.get(8)?,
                palette,
                baseline_prompt: r.get(10)?,
                negative_prompt: r.get(11)?,
                canonical_asset_id: r.get(12)?,
                canonical_thumb: thumb_rel.map(|t| format!("/media/thumb/{}", t)),
                canonical_path: r.get(14)?,
                notes: r.get(15)?,
                sheet_count: r.get(16)?,
                wallpaper_count: r.get(17)?,
                total_assets: r.get(18)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

fn load_asset_chars_map(conn: &Connection) -> Result<HashMap<i64, Vec<CharacterBrief>>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT ac.asset_id, c.id, c.code, c.slug, c.name_zh, c.name_en
        FROM asset_characters ac
        JOIN characters c ON c.id = ac.character_id
        ORDER BY c.code ASC, c.id ASC
        "#,
    )?;
    let mut map: HashMap<i64, Vec<CharacterBrief>> = HashMap::new();
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            CharacterBrief {
                id: r.get(1)?,
                code: r.get(2)?,
                slug: r.get(3)?,
                name_zh: r.get(4)?,
                name_en: r.get(5)?,
            },
        ))
    })?;
    for item in rows.flatten() {
        map.entry(item.0).or_default().push(item.1);
    }
    Ok(map)
}

fn load_stack_counts(conn: &Connection) -> Result<HashMap<String, i64>> {
    let mut stmt = conn.prepare(
        "SELECT stack_key, COUNT(*) FROM assets WHERE is_removed = 0 AND stack_key != '' GROUP BY stack_key",
    )?;
    let mut map = HashMap::new();
    for row in stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .flatten()
    {
        map.insert(row.0, row.1);
    }
    Ok(map)
}

pub fn load_assets_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<AssetItem>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let chars_map = load_asset_chars_map(conn)?;
    let stack_counts = load_stack_counts(conn)?;
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!(
        r#"
        SELECT
            a.id, a.sha256, a.primary_path, a.filename, a.folder_name,
            a.width, a.height, a.aspect_ratio, a.file_size, a.asset_type,
            a.style_line, a.engine, a.status, a.rating, a.stack_key,
            a.version_num, a.iteration_note, a.dominant_colors_json, a.thumb_rel,
            a.created_at,
            (SELECT COUNT(*) FROM asset_aliases aa WHERE aa.asset_id = a.id AND aa.exists_on_disk = 1) AS alias_count,
            (SELECT COUNT(*) FROM prompt_records p WHERE p.asset_id = a.id) AS prompt_count
        FROM assets a
        WHERE a.is_removed = 0 AND a.id IN ({})
        ORDER BY (a.status = 'final') DESC, a.rating DESC, a.version_num DESC, a.created_at DESC
        "#,
        placeholders
    );
    let mut stmt = conn.prepare(&sql)?;
    let params_vec: Vec<&dyn rusqlite::ToSql> = ids.iter().map(|i| i as &dyn rusqlite::ToSql).collect();
    let rows = stmt
        .query_map(params_vec.as_slice(), |r| {
            let id: i64 = r.get(0)?;
            let colors_str: String = r.get(17)?;
            let thumb_rel: String = r.get(18)?;
            let stack_key: String = r.get(14)?;
            let stack_count = if stack_key.is_empty() {
                1
            } else {
                *stack_counts.get(&stack_key).unwrap_or(&1)
            };
            Ok(AssetItem {
                id,
                sha256: r.get(1)?,
                primary_path: r.get(2)?,
                filename: r.get(3)?,
                folder_name: r.get(4)?,
                width: r.get(5)?,
                height: r.get(6)?,
                aspect_ratio: r.get(7)?,
                file_size: r.get(8)?,
                asset_type: r.get(9)?,
                style_line: r.get(10)?,
                engine: r.get(11)?,
                status: r.get(12)?,
                rating: r.get(13)?,
                stack_key,
                version_num: r.get(15)?,
                stack_count,
                iteration_note: r.get(16)?,
                dominant_colors: serde_json::from_str(&colors_str).unwrap_or_default(),
                thumb_url: format!("/media/thumb/{}", thumb_rel),
                raw_url: format!("/media/raw/{}", id),
                created_at: r.get(19)?,
                alias_count: r.get(20)?,
                has_prompt: r.get::<_, i64>(21)? > 0,
                characters: chars_map.get(&id).cloned().unwrap_or_default(),
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

#[derive(Default)]
pub struct AssetFilter {
    pub q: Option<String>,
    pub character_id: Option<i64>,
    pub asset_type: Option<String>,
    pub style_line: Option<String>,
    pub engine: Option<String>,
    pub status: Option<String>,
    pub aspect_ratio: Option<String>,
    pub unclaimed_only: bool,
    pub collapse_stacks: bool,
    pub limit: i64,
    pub offset: i64,
}

pub fn query_assets(conn: &Connection, filter: &AssetFilter) -> Result<(Vec<AssetItem>, i64)> {
    let chars_map = load_asset_chars_map(conn)?;
    let stack_counts = load_stack_counts(conn)?;

    let mut where_clauses = vec!["a.is_removed = 0".to_string()];
    let mut bind_vals: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(ref q) = filter.q {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            // Simple safe FTS or LIKE fallback
            let like_pat = format!("%{}%", trimmed);
            where_clauses.push(
                "(a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ?) OR a.filename LIKE ? OR a.folder_name LIKE ? OR a.stack_key LIKE ?)".to_string(),
            );
            let fts_q = trimmed
                .split_whitespace()
                .map(|w| format!("\"{}\"*", w.replace('"', "")))
                .collect::<Vec<_>>()
                .join(" ");
            bind_vals.push(rusqlite::types::Value::Text(fts_q));
            bind_vals.push(rusqlite::types::Value::Text(like_pat.clone()));
            bind_vals.push(rusqlite::types::Value::Text(like_pat.clone()));
            bind_vals.push(rusqlite::types::Value::Text(like_pat));
        }
    }

    if let Some(cid) = filter.character_id {
        where_clauses.push(
            "EXISTS (SELECT 1 FROM asset_characters ac WHERE ac.asset_id = a.id AND ac.character_id = ?)".to_string(),
        );
        bind_vals.push(rusqlite::types::Value::Integer(cid));
    }
    if filter.unclaimed_only {
        where_clauses.push(
            "NOT EXISTS (SELECT 1 FROM asset_characters ac WHERE ac.asset_id = a.id)".to_string(),
        );
    }
    if let Some(ref v) = filter.asset_type {
        if !v.is_empty() && v != "all" {
            where_clauses.push("a.asset_type = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }
    if let Some(ref v) = filter.style_line {
        if !v.is_empty() && v != "all" {
            where_clauses.push("a.style_line = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }
    if let Some(ref v) = filter.engine {
        if !v.is_empty() && v != "all" {
            where_clauses.push("a.engine = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }
    if let Some(ref v) = filter.status {
        if !v.is_empty() && v != "all" {
            where_clauses.push("a.status = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }
    if let Some(ref v) = filter.aspect_ratio {
        if !v.is_empty() && v != "all" {
            where_clauses.push("a.aspect_ratio = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }

    let where_sql = where_clauses.join(" AND ");
    let sql = format!(
        r#"
        SELECT
            a.id, a.sha256, a.primary_path, a.filename, a.folder_name,
            a.width, a.height, a.aspect_ratio, a.file_size, a.asset_type,
            a.style_line, a.engine, a.status, a.rating, a.stack_key,
            a.version_num, a.iteration_note, a.dominant_colors_json, a.thumb_rel,
            a.created_at,
            (SELECT COUNT(*) FROM asset_aliases aa WHERE aa.asset_id = a.id AND aa.exists_on_disk = 1) AS alias_count,
            (SELECT COUNT(*) FROM prompt_records p WHERE p.asset_id = a.id) AS prompt_count
        FROM assets a
        WHERE {}
        ORDER BY (a.status = 'final') DESC, a.rating DESC, a.version_num DESC, a.created_at DESC, a.id DESC
        "#,
        where_sql
    );

    let mut stmt = conn.prepare(&sql)?;
    let params_refs: Vec<&dyn rusqlite::ToSql> =
        bind_vals.iter().map(|v| v as &dyn rusqlite::ToSql).collect();
    let mut all_items: Vec<AssetItem> = stmt
        .query_map(params_refs.as_slice(), |r| {
            let id: i64 = r.get(0)?;
            let colors_str: String = r.get(17)?;
            let thumb_rel: String = r.get(18)?;
            let stack_key: String = r.get(14)?;
            let stack_count = if stack_key.is_empty() {
                1
            } else {
                *stack_counts.get(&stack_key).unwrap_or(&1)
            };
            Ok(AssetItem {
                id,
                sha256: r.get(1)?,
                primary_path: r.get(2)?,
                filename: r.get(3)?,
                folder_name: r.get(4)?,
                width: r.get(5)?,
                height: r.get(6)?,
                aspect_ratio: r.get(7)?,
                file_size: r.get(8)?,
                asset_type: r.get(9)?,
                style_line: r.get(10)?,
                engine: r.get(11)?,
                status: r.get(12)?,
                rating: r.get(13)?,
                stack_key,
                version_num: r.get(15)?,
                stack_count,
                iteration_note: r.get(16)?,
                dominant_colors: serde_json::from_str(&colors_str).unwrap_or_default(),
                thumb_url: format!("/media/thumb/{}", thumb_rel),
                raw_url: format!("/media/raw/{}", id),
                created_at: r.get(19)?,
                alias_count: r.get(20)?,
                has_prompt: r.get::<_, i64>(21)? > 0,
                characters: chars_map.get(&id).cloned().unwrap_or_default(),
            })
        })?
        .filter_map(|x| x.ok())
        .collect();

    if filter.collapse_stacks {
        let mut seen_stacks: HashSet<String> = HashSet::new();
        all_items.retain(|item| {
            if item.stack_key.is_empty() {
                true
            } else {
                seen_stacks.insert(item.stack_key.clone())
            }
        });
    }

    let total = all_items.len() as i64;
    let start = (filter.offset.max(0) as usize).min(all_items.len());
    let limit = if filter.limit <= 0 { 120 } else { filter.limit as usize };
    let end = (start + limit).min(all_items.len());
    Ok((all_items[start..end].to_vec(), total))
}

pub fn get_asset_detail(conn: &Connection, asset_id: i64) -> Result<Option<AssetDetail>> {
    let mut items = load_assets_by_ids(conn, &[asset_id])?;
    let Some(asset) = items.pop() else {
        return Ok(None);
    };

    let mut alias_stmt = conn.prepare(
        "SELECT id, file_path, folder_name, is_archived_copy, exists_on_disk FROM asset_aliases WHERE asset_id = ? ORDER BY is_archived_copy ASC, id ASC",
    )?;
    let aliases = alias_stmt
        .query_map([asset_id], |r| {
            Ok(AssetAlias {
                id: r.get(0)?,
                file_path: r.get(1)?,
                folder_name: r.get(2)?,
                is_archived_copy: r.get::<_, i64>(3)? != 0,
                exists_on_disk: r.get::<_, i64>(4)? != 0,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();

    let mut prompt_stmt = conn.prepare(
        "SELECT id, asset_id, prompt_text, negative_prompt, model_name, seed, source_doc, created_at FROM prompt_records WHERE asset_id = ? ORDER BY id DESC",
    )?;
    let prompts = prompt_stmt
        .query_map([asset_id], |r| {
            Ok(PromptRecord {
                id: r.get(0)?,
                asset_id: r.get(1)?,
                prompt_text: r.get(2)?,
                negative_prompt: r.get(3)?,
                model_name: r.get(4)?,
                seed: r.get(5)?,
                source_doc: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();

    // Parents
    let mut p_stmt = conn.prepare(
        "SELECT id, parent_asset_id, relation_type, note FROM lineage_edges WHERE child_asset_id = ? ORDER BY id ASC",
    )?;
    let p_rows: Vec<(i64, i64, String, String)> = p_stmt
        .query_map([asset_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .filter_map(|x| x.ok())
        .collect();
    let p_ids: Vec<i64> = p_rows.iter().map(|r| r.1).collect();
    let p_assets: HashMap<i64, AssetItem> = load_assets_by_ids(conn, &p_ids)?
        .into_iter()
        .map(|a| (a.id, a))
        .collect();
    let parents: Vec<LineageLinkNode> = p_rows
        .into_iter()
        .filter_map(|(eid, pid, rtype, note)| {
            p_assets.get(&pid).cloned().map(|a| LineageLinkNode {
                edge_id: eid,
                relation_type: rtype,
                note,
                asset: a,
            })
        })
        .collect();

    // Children
    let mut c_stmt = conn.prepare(
        "SELECT id, child_asset_id, relation_type, note FROM lineage_edges WHERE parent_asset_id = ? ORDER BY id ASC",
    )?;
    let c_rows: Vec<(i64, i64, String, String)> = c_stmt
        .query_map([asset_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .filter_map(|x| x.ok())
        .collect();
    let c_ids: Vec<i64> = c_rows.iter().map(|r| r.1).collect();
    let c_assets: HashMap<i64, AssetItem> = load_assets_by_ids(conn, &c_ids)?
        .into_iter()
        .map(|a| (a.id, a))
        .collect();
    let children: Vec<LineageLinkNode> = c_rows
        .into_iter()
        .filter_map(|(eid, cid, rtype, note)| {
            c_assets.get(&cid).cloned().map(|a| LineageLinkNode {
                edge_id: eid,
                relation_type: rtype,
                note,
                asset: a,
            })
        })
        .collect();

    // Stack siblings
    let stack_siblings = if !asset.stack_key.is_empty() {
        let mut s_stmt = conn.prepare(
            "SELECT id FROM assets WHERE stack_key = ? AND is_removed = 0 ORDER BY version_num ASC, created_at ASC, id ASC",
        )?;
        let s_ids: Vec<i64> = s_stmt
            .query_map([&asset.stack_key], |r| r.get(0))?
            .filter_map(|x| x.ok())
            .collect();
        let map: HashMap<i64, AssetItem> = load_assets_by_ids(conn, &s_ids)?
            .into_iter()
            .map(|a| (a.id, a))
            .collect();
        s_ids.into_iter().filter_map(|id| map.get(&id).cloned()).collect()
    } else {
        vec![]
    };

    Ok(Some(AssetDetail {
        asset,
        aliases,
        prompts,
        parents,
        children,
        stack_siblings,
    }))
}

pub fn get_lineage_graph(conn: &Connection, focus_asset_id: i64) -> Result<LineageGraph> {
    let mut visited: HashSet<i64> = HashSet::new();
    let mut queue: VecDeque<i64> = VecDeque::new();
    let mut edges_map: HashMap<i64, LineageEdgeDto> = HashMap::new();

    visited.insert(focus_asset_id);
    queue.push_back(focus_asset_id);

    // BFS up to 40 connected nodes so graph stays readable
    while let Some(cur) = queue.pop_front() {
        if visited.len() >= 40 {
            break;
        }
        let mut stmt = conn.prepare(
            "SELECT id, parent_asset_id, child_asset_id, relation_type, note FROM lineage_edges WHERE parent_asset_id = ?1 OR child_asset_id = ?1",
        )?;
        let rows: Vec<LineageEdgeDto> = stmt
            .query_map([cur], |r| {
                Ok(LineageEdgeDto {
                    id: r.get(0)?,
                    parent_asset_id: r.get(1)?,
                    child_asset_id: r.get(2)?,
                    relation_type: r.get(3)?,
                    note: r.get(4)?,
                })
            })?
            .filter_map(|x| x.ok())
            .collect();

        for e in rows {
            edges_map.insert(e.id, e.clone());
            for nb in [e.parent_asset_id, e.child_asset_id] {
                if !visited.contains(&nb) && visited.len() < 40 {
                    visited.insert(nb);
                    queue.push_back(nb);
                }
            }
        }
    }

    let ids: Vec<i64> = visited.into_iter().collect();
    let mut nodes = load_assets_by_ids(conn, &ids)?;
    nodes.sort_by_key(|n| (n.asset_type != "sheet", n.version_num, n.id));
    let mut edges: Vec<LineageEdgeDto> = edges_map.into_values().collect();
    edges.sort_by_key(|e| e.id);

    Ok(LineageGraph {
        focus_asset_id,
        nodes,
        edges,
    })
}

pub fn list_packs(conn: &Connection) -> Result<Vec<PackRecord>> {
    let mut stmt = conn.prepare(
        "SELECT id, master_asset_id, title, slug, output_dir, status, log_text, created_at FROM packs ORDER BY id DESC LIMIT 50",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PackRecord {
                id: r.get(0)?,
                master_asset_id: r.get(1)?,
                title: r.get(2)?,
                slug: r.get(3)?,
                output_dir: r.get(4)?,
                status: r.get(5)?,
                log_text: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}
