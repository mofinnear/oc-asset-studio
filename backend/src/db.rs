use anyhow::Result;
use chrono::Utc;
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet, VecDeque};

use crate::config::{db_path, ensure_runtime_dirs};
use crate::models::{
    AgentProvider, AiTagItem, AiTagSummary, AssetAlias, AssetDetail, AssetItem, CharacterBrief,
    CharacterItem, CollectionItem, LineageEdgeDto, LineageGraph, LineageLinkNode, PackRecord,
    PendingDeleteItem, PromptRecord, ScanRoot, SummaryStats, TagBrief, TagItem, TemplateEntityItem,
    TemplateFieldDef, WorkspaceTemplate,
};
use crate::path_utils::{normalize_stored_path, path_key, path_starts_with};

pub fn utc_now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn open_conn() -> Result<Connection> {
    ensure_runtime_dirs()?;
    let conn = Connection::open(db_path())?;
    conn.execute_batch(
        "PRAGMA foreign_keys=ON;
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
    recursive INTEGER NOT NULL DEFAULT 1,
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
    media_kind TEXT NOT NULL DEFAULT 'image',
    asset_type TEXT NOT NULL DEFAULT 'wallpaper',
    style_line TEXT NOT NULL DEFAULT 'cel-anime',
    engine TEXT NOT NULL DEFAULT 'codex',
    status TEXT NOT NULL DEFAULT 'draft',
    rating INTEGER NOT NULL DEFAULT 0,
    color_label TEXT NOT NULL DEFAULT '',
    stack_key TEXT NOT NULL DEFAULT '',
    version_num INTEGER NOT NULL DEFAULT 1,
    iteration_note TEXT NOT NULL DEFAULT '',
    dominant_colors_json TEXT NOT NULL DEFAULT '[]',
    thumb_rel TEXT NOT NULL DEFAULT '',
    manual_locked INTEGER NOT NULL DEFAULT 0,
    is_removed INTEGER NOT NULL DEFAULT 0,
    on_disk INTEGER NOT NULL DEFAULT 1,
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

CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '#67E8F9',
    group_name TEXT NOT NULL DEFAULT '通用',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_tags (
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, tag_id)
);

CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#A78BFA',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_assets (
    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (collection_id, asset_id)
);

CREATE TABLE IF NOT EXISTS agent_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    provider_kind TEXT NOT NULL,
    api_format TEXT NOT NULL DEFAULT 'openai_compat',
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_deletes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    original_path TEXT NOT NULL,
    trash_path TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    requested_by TEXT NOT NULL DEFAULT 'agent',
    restored INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    hub_title TEXT NOT NULL,
    entity_label TEXT NOT NULL,
    compare_title TEXT NOT NULL DEFAULT '对比工作台',
    default_view TEXT NOT NULL DEFAULT 'masonry',
    is_builtin INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 0,
    fields_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS template_entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    template_slug TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    cover_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    attrs_json TEXT NOT NULL DEFAULT '{}',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_entities (
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    entity_id INTEGER NOT NULL REFERENCES template_entities(id) ON DELETE CASCADE,
    PRIMARY KEY (asset_id, entity_id)
);

CREATE TABLE IF NOT EXISTS asset_custom_fields (
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    template_slug TEXT NOT NULL,
    fields_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (asset_id, template_slug)
);

CREATE TABLE IF NOT EXISTS asset_color_buckets (
    bucket_key TEXT NOT NULL,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    PRIMARY KEY (bucket_key, asset_id)
);

CREATE TABLE IF NOT EXISTS asset_ai_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.9,
    status TEXT NOT NULL DEFAULT 'pending',
    model_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(asset_id, name)
);

CREATE INDEX IF NOT EXISTS idx_ai_tags_asset ON asset_ai_tags(asset_id);
CREATE INDEX IF NOT EXISTS idx_ai_tags_name ON asset_ai_tags(name);

CREATE TABLE IF NOT EXISTS worlds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    world_line_code TEXT NOT NULL DEFAULT '',
    era TEXT NOT NULL DEFAULT '',
    environment_desc TEXT NOT NULL DEFAULT '',
    art_direction TEXT NOT NULL DEFAULT '',
    palette_json TEXT NOT NULL DEFAULT '[]',
    cover_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS world_members (
    world_id INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    faction TEXT NOT NULL DEFAULT '',
    role_in_world TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (world_id, character_id)
);

CREATE TABLE IF NOT EXISTS world_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    world_line_code TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    atmosphere TEXT NOT NULL DEFAULT '',
    asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS character_relations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id INTEGER NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
    from_character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    to_character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    relation_label TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#67E8F9',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_world_members_char ON world_members(character_id);
CREATE INDEX IF NOT EXISTS idx_world_locations_world ON world_locations(world_id);
CREATE INDEX IF NOT EXISTS idx_char_relations_world ON character_relations(world_id);

CREATE INDEX IF NOT EXISTS idx_assets_perf_newest ON assets(is_removed, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_assets_perf_default ON assets(is_removed, status, rating DESC, version_num DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_color_buckets_key ON asset_color_buckets(bucket_key);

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
CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_collection_assets_col ON collection_assets(collection_id);
"#;

pub fn init_db() -> Result<()> {
    let conn = open_conn()?;
    init_db_on_conn(&conn)
}

pub fn init_db_on_conn(conn: &Connection) -> Result<()> {
    let _ = conn.execute_batch("PRAGMA journal_mode=WAL;");
    conn.execute_batch(SCHEMA_SQL)?;
    let has_media_kind: bool = conn
        .prepare("PRAGMA table_info(assets)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "media_kind");
    if !has_media_kind {
        conn.execute("ALTER TABLE assets ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'image'", [])?;
    }
    let has_color_label: bool = conn
        .prepare("PRAGMA table_info(assets)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "color_label");
    if !has_color_label {
        conn.execute("ALTER TABLE assets ADD COLUMN color_label TEXT NOT NULL DEFAULT ''", [])?;
    }
    let has_alias_mtime: bool = conn
        .prepare("PRAGMA table_info(asset_aliases)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "mtime_secs");
    if !has_alias_mtime {
        conn.execute("ALTER TABLE asset_aliases ADD COLUMN mtime_secs INTEGER NOT NULL DEFAULT 0", [])?;
        conn.execute("ALTER TABLE asset_aliases ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0", [])?;
    }
    let has_tpl_enabled: bool = conn
        .prepare("PRAGMA table_info(workspace_templates)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "enabled");
    if !has_tpl_enabled {
        conn.execute("ALTER TABLE workspace_templates ADD COLUMN enabled INTEGER NOT NULL DEFAULT 0", [])?;
        conn.execute("UPDATE workspace_templates SET enabled = 1 WHERE slug IN ('anime_oc', 'scenes')", [])?;
    }
    let has_loc_wl: bool = conn
        .prepare("PRAGMA table_info(world_locations)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "world_line_code");
    if !has_loc_wl {
        conn.execute("ALTER TABLE world_locations ADD COLUMN world_line_code TEXT NOT NULL DEFAULT ''", [])?;
    }
    let has_world_wl: bool = conn
        .prepare("PRAGMA table_info(worlds)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "world_line_code");
    if !has_world_wl {
        conn.execute("ALTER TABLE worlds ADD COLUMN world_line_code TEXT NOT NULL DEFAULT ''", [])?;
    }
    // v1.8 逐张审阅：reviewed=1 表示业主已经对它做出过判定（保留或废弃）。
    // 只由业主显式点击「保留 / 废弃」写入，翻看不会自动置位。
    let has_reviewed: bool = conn
        .prepare("PRAGMA table_info(assets)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "reviewed");
    if !has_reviewed {
        conn.execute("ALTER TABLE assets ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0", [])?;
    }
    // v1.10 路径设置：recursive 决定扫描该根目录时是否穿透子文件夹。
    // 默认 1（沿用旧行为：一直是递归扫描）；旧库补列后行为不变。
    let has_scan_root_recursive: bool = conn
        .prepare("PRAGMA table_info(scan_roots)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "recursive");
    if !has_scan_root_recursive {
        conn.execute(
            "ALTER TABLE scan_roots ADD COLUMN recursive INTEGER NOT NULL DEFAULT 1",
            [],
        )?;
    }
    // v1.14：on_disk 表示「这份素材的内容此刻是否真在磁盘上」。
    // 默认 1（先一律当作还在），只有对账确认磁盘上确实没有任何副本时才置 0。
    // 这样即使对账失败或超时，库里也不会凭空少东西。
    let has_on_disk: bool = conn
        .prepare("PRAGMA table_info(assets)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .any(|col| col == "on_disk");
    if !has_on_disk {
        conn.execute("ALTER TABLE assets ADD COLUMN on_disk INTEGER NOT NULL DEFAULT 1", [])?;
    }
    // v0.1.48（路线 A 全媒体总库）：增量追加场次镜号 (shot_id)、所属项目 (project_name)、唯一真源定稿 (is_canonical) 与回滚指针 (prev_canonical_asset_id)
    let asset_cols: HashSet<String> = conn
        .prepare("PRAGMA table_info(assets)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|x| x.ok())
        .collect();
    if !asset_cols.contains("shot_id") {
        conn.execute("ALTER TABLE assets ADD COLUMN shot_id TEXT NOT NULL DEFAULT ''", [])?;
    }
    if !asset_cols.contains("project_name") {
        conn.execute("ALTER TABLE assets ADD COLUMN project_name TEXT NOT NULL DEFAULT ''", [])?;
    }
    if !asset_cols.contains("is_canonical") {
        conn.execute("ALTER TABLE assets ADD COLUMN is_canonical INTEGER NOT NULL DEFAULT 0", [])?;
    }
    if !asset_cols.contains("prev_canonical_asset_id") {
        conn.execute("ALTER TABLE assets ADD COLUMN prev_canonical_asset_id INTEGER", [])?;
    }
    // Create indexes on migrated columns AFTER migrations so fresh & legacy DBs both succeed cleanly
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_assets_media_kind ON assets(is_removed, media_kind);
         CREATE INDEX IF NOT EXISTS idx_assets_color_label ON assets(is_removed, color_label);
         CREATE INDEX IF NOT EXISTS idx_world_locations_wl ON world_locations(world_line_code);
         CREATE INDEX IF NOT EXISTS idx_assets_reviewed ON assets(is_removed, reviewed);
         CREATE INDEX IF NOT EXISTS idx_assets_on_disk ON assets(is_removed, on_disk);
         CREATE INDEX IF NOT EXISTS idx_assets_shot_id ON assets(is_removed, shot_id);
         CREATE INDEX IF NOT EXISTS idx_assets_project_name ON assets(is_removed, project_name);
         CREATE INDEX IF NOT EXISTS idx_assets_canonical ON assets(is_removed, is_canonical);
         CREATE TABLE IF NOT EXISTS topics (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             description TEXT NOT NULL DEFAULT '',
             created_at TEXT NOT NULL,
             updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS topic_assets (
             topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
             asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
             version_num INTEGER NOT NULL DEFAULT 1,
             note TEXT NOT NULL DEFAULT '',
             added_at TEXT NOT NULL,
             PRIMARY KEY (topic_id, asset_id)
         );
         CREATE INDEX IF NOT EXISTS idx_topics_char ON topics(character_id);
         CREATE INDEX IF NOT EXISTS idx_topic_assets_topic ON topic_assets(topic_id, version_num);",
    )?;
    seed_starter_taxonomy(conn)?;
    // Ensure the built-in Scenes cartridge exists even on pre-existing DBs
    let now_sc = utc_now_iso();
    let sc_fields = serde_json::json!([
        {"key": "world_line", "label": "所属世界线", "placeholder": "如 WL-I 汐风电铁 / WL-V 云海雪境"},
        {"key": "time_weather", "label": "时段与天气", "placeholder": "如 黄昏逆光 / 雨夜霓虹 / 飘雪清晨"},
        {"key": "lighting", "label": "光影氛围", "placeholder": "如 丁达尔效应 / 暖灯冷雪对比"},
        {"key": "composition", "label": "景别构图", "placeholder": "如 广角大远景 / 街头中景 / 室内特写"}
    ])
    .to_string();
    conn.execute(
        "INSERT OR IGNORE INTO workspace_templates (slug, name, hub_title, entity_label, compare_title, default_view, is_builtin, enabled, fields_json, created_at)
         VALUES ('scenes', '场景与氛围', '场景库', '地标场景', '场景对比台', 'masonry', 1, 1, ?1, ?2)",
        params![sc_fields, now_sc],
    )?;
    conn.execute("UPDATE workspace_templates SET enabled = 1 WHERE slug = 'anime_oc' AND (SELECT COUNT(*) FROM workspace_templates WHERE enabled = 1) = 0", [])?;
    backfill_color_buckets_if_empty(conn)?;
    normalize_legacy_paths(conn)?;
    // 创作过程档案表（creation_sessions / asset_process）
    crate::provenance::ensure_schema(conn)?;
    Ok(())
}

/// 幂等清理旧版本在 Windows 上写入的扩展前缀与混合分隔符路径。
fn normalize_legacy_paths(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let asset_paths: Vec<(i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, primary_path FROM assets")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    for (id, path) in asset_paths {
        let normalized = normalize_stored_path(&path);
        if normalized != path {
            tx.execute("UPDATE assets SET primary_path = ?1 WHERE id = ?2", params![normalized, id])?;
        }
    }

    let aliases: Vec<(i64, i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, asset_id, file_path FROM asset_aliases ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    for (id, asset_id, path) in aliases {
        let normalized = normalize_stored_path(&path);
        if normalized == path {
            continue;
        }
        tx.execute(
            "UPDATE OR IGNORE asset_aliases SET file_path = ?1 WHERE id = ?2",
            params![normalized, id],
        )?;
        if tx.changes() == 0 {
            let existing_asset: Option<i64> = tx
                .query_row(
                    "SELECT asset_id FROM asset_aliases WHERE file_path = ?1 AND id != ?2 LIMIT 1",
                    params![normalized, id],
                    |r| r.get(0),
                )
                .ok();
            if existing_asset == Some(asset_id) {
                tx.execute("DELETE FROM asset_aliases WHERE id = ?1", [id])?;
            } else {
                // 不同资产争用同一路径时保留旧行但标记为离盘，避免启动迁移撞上 UNIQUE。
                tx.execute("UPDATE asset_aliases SET exists_on_disk = 0 WHERE id = ?1", [id])?;
            }
        }
    }

    let roots: Vec<(i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, path FROM scan_roots ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    let mut seen = HashMap::<String, i64>::new();
    let mut duplicate_ids = Vec::new();
    let mut normalized_roots = Vec::new();
    for (id, path) in roots {
        let normalized = normalize_stored_path(&path);
        let key = path_key(&normalized);
        if seen.contains_key(&key) {
            duplicate_ids.push(id);
        } else {
            seen.insert(key, id);
            normalized_roots.push((id, path, normalized));
        }
    }
    for id in duplicate_ids {
        // 扫描根只是配置行；保留最早 id，不触碰任何素材文件。
        tx.execute("DELETE FROM scan_roots WHERE id = ?1", [id])?;
    }
    for (id, orig_path, normalized) in normalized_roots {
        if normalized != orig_path {
            tx.execute("UPDATE scan_roots SET path = ?1 WHERE id = ?2", params![normalized, id])?;
        }
    }

    for column in ["original_path", "trash_path"] {
        let sql = format!("SELECT id, {} FROM pending_deletes", column);
        let paths: Vec<(i64, String)> = {
            let mut stmt = tx.prepare(&sql)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(|row| row.ok())
                .collect();
            rows
        };
        for (id, path) in paths {
            let normalized = normalize_stored_path(&path);
            if normalized != path {
                let update = format!("UPDATE pending_deletes SET {} = ?1 WHERE id = ?2", column);
                tx.execute(&update, params![normalized, id])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn color_bucket_key(r: i32, g: i32, b: i32) -> String {
    format!("{}_{}_{}", (r >> 5).clamp(0, 7), (g >> 5).clamp(0, 7), (b >> 5).clamp(0, 7))
}

pub fn neighbor_color_buckets(hex: &str) -> Vec<String> {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return vec![];
    };
    let (br, bg, bb) = (r >> 5, g >> 5, b >> 5);
    let mut keys = Vec::with_capacity(27);
    for dr in -1..=1 {
        for dg in -1..=1 {
            for db in -1..=1 {
                let nr = br + dr;
                let ng = bg + dg;
                let nb = bb + db;
                if (0..=7).contains(&nr) && (0..=7).contains(&ng) && (0..=7).contains(&nb) {
                    keys.push(format!("{}_{}_{}", nr, ng, nb));
                }
            }
        }
    }
    keys
}

pub fn index_asset_color_buckets(conn: &Connection, asset_id: i64, colors: &[String]) -> Result<()> {
    for hex in colors {
        if let Some((r, g, b)) = parse_hex_rgb(hex) {
            let k = color_bucket_key(r, g, b);
            conn.execute(
                "INSERT OR IGNORE INTO asset_color_buckets (bucket_key, asset_id) VALUES (?1, ?2)",
                params![k, asset_id],
            )?;
        }
    }
    Ok(())
}

fn backfill_color_buckets_if_empty(conn: &Connection) -> Result<()> {
    let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM asset_color_buckets", [], |r| r.get(0))?;
    if cnt > 0 {
        return Ok(());
    }
    let mut stmt = conn.prepare("SELECT id, dominant_colors_json FROM assets WHERE is_removed = 0")?;
    let rows: Vec<(i64, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(|x| x.ok())
        .collect();
    for (aid, cstr) in rows {
        let cols: Vec<String> = serde_json::from_str(&cstr).unwrap_or_default();
        let _ = index_asset_color_buckets(conn, aid, &cols);
    }
    Ok(())
}

fn seed_starter_taxonomy(conn: &Connection) -> Result<()> {
    let tag_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))?;
    let now = utc_now_iso();
    if tag_cnt == 0 {
        let starters = [
            ("赛璐璐", "#67E8F9", "画风"),
            ("半厚涂", "#F472B6", "画风"),
            ("杂志胶片", "#FBBF24", "画风"),
            ("海边", "#38BDF8", "场景"),
            ("夜景/蓝调", "#818CF8", "场景"),
            ("室内/咖啡馆", "#FB923C", "场景"),
            ("高留白构图", "#34D399", "构图"),
            ("锁屏适配", "#A78BFA", "构图"),
            ("待精修", "#F87171", "工作流"),
            ("已发推", "#4ADE80", "工作流"),
            ("Gumroad上架", "#FACC15", "工作流"),
        ];
        for (name, color, grp) in starters {
            conn.execute(
                "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1,?2,?3,?4)",
                params![name, color, grp, now],
            )?;
        }
    }
    // 系统核心标签组（幂等补齐：角色设定 / 画面类型 / 版本），用户可在此基础上自由增删标签与标签组
    let system_core_tags = [
        ("定妆", "#67E8F9", "角色设定"),
        ("表情", "#FBBF24", "角色设定"),
        ("服装", "#F472B6", "角色设定"),
        ("动作", "#34D399", "角色设定"),
        ("概念", "#A78BFA", "角色设定"),
        ("白底设计图", "#38BDF8", "画面类型"),
        ("场景插画", "#60A5FA", "画面类型"),
        ("V1", "#94A3B8", "版本"),
        ("V2", "#60A5FA", "版本"),
        ("V3", "#A78BFA", "版本"),
        ("V4", "#F472B6", "版本"),
        ("V5", "#FBBF24", "版本"),
        ("定稿", "#34D399", "版本"),
        // 3D 导演台（director-stage-3d v2.3）6 角度锚点只读自动匹配标准标签组
        ("正面", "#38BDF8", "角度"),
        ("3/4侧", "#67E8F9", "角度"),
        ("正侧", "#818CF8", "角度"),
        ("俯视", "#A78BFA", "角度"),
        ("仰视", "#F472B6", "角度"),
        ("背面", "#94A3B8", "角度"),
    ];
    for (name, color, grp) in system_core_tags {
        conn.execute(
            "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1,?2,?3,?4)",
            params![name, color, grp, now],
        )?;
    }
    let col_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM collections", [], |r| r.get(0))?;
    if col_cnt == 0 {
        let cols = [
            ("X 发推候选", "待发推的高留白精选壁纸", "#38BDF8"),
            ("Gumroad 商业包", "准备打包上架的全设备壁纸集", "#34D399"),
            ("画风参考标杆", "满意的笔触、色彩与光影标杆图", "#F472B6"),
        ];
        for (name, desc, color) in cols {
            conn.execute(
                "INSERT OR IGNORE INTO collections (name, description, color, created_at) VALUES (?1,?2,?3,?4)",
                params![name, desc, color, now],
            )?;
        }
    }
    let prov_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM agent_providers", [], |r| r.get(0))?;
    if prov_cnt == 0 {
        let presets = [
            ("OpenAI / GPT", "openai", "openai_compat", "https://api.openai.com/v1", "gpt-4.1", 1),
            ("Anthropic Claude", "anthropic", "anthropic", "https://api.anthropic.com", "claude-sonnet-4-5", 0),
            ("Google Gemini", "gemini", "openai_compat", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-2.5-flash", 0),
            ("DeepSeek", "deepseek", "openai_compat", "https://api.deepseek.com/v1", "deepseek-chat", 0),
            ("Kimi (Moonshot)", "kimi", "openai_compat", "https://api.moonshot.cn/v1", "kimi-k2-0711-preview", 0),
            ("智谱 GLM", "glm", "openai_compat", "https://open.bigmodel.cn/api/paas/v4", "glm-4.5", 0),
            ("MiniMax", "minimax", "openai_compat", "https://api.minimax.chat/v1", "MiniMax-M1", 0),
            ("OpenCode / OpenRouter / 自定义", "opencode", "openai_compat", "https://openrouter.ai/api/v1", "openai/gpt-4.1-mini", 0),
        ];
        for (name, kind, fmt, url, model, active) in presets {
            conn.execute(
                "INSERT OR IGNORE INTO agent_providers (name, provider_kind, api_format, base_url, model, api_key, is_active, created_at) VALUES (?1,?2,?3,?4,?5,'',?6,?7)",
                params![name, kind, fmt, url, model, active, now],
            )?;
        }
    }

    let tpl_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM workspace_templates", [], |r| r.get(0))?;
    let fresh_templates = tpl_cnt == 0;
    if fresh_templates {
        let builtins: Vec<(&str, &str, &str, &str, &str, &str, serde_json::Value)> = vec![
            (
                "anime_oc",
                "动漫 / OC 创作",
                "角色图鉴",
                "主角",
                "演进对比台",
                "masonry",
                serde_json::json!([
                    {"key": "style", "label": "画风基线", "placeholder": "如 赛璐璐 / 半厚涂"},
                    {"key": "scene", "label": "场景主题", "placeholder": "如 海边清晨 / 深夜电车"},
                    {"key": "outfit", "label": "服饰变体", "placeholder": "如 常服 / 制服 / 和风"}
                ]),
            ),
            (
                "fashion",
                "服装设计",
                "款型与系列库",
                "服装系列",
                "样衣对比台",
                "masonry",
                serde_json::json!([
                    {"key": "category", "label": "服装品类", "placeholder": "如 外套 / 连衣裙 / 针织"},
                    {"key": "season", "label": "季度波段", "placeholder": "如 2026 SS / 2026 AW"},
                    {"key": "fabric", "label": "面料成分", "placeholder": "如 100% 桑蚕丝 / 粗花呢"},
                    {"key": "silhouette", "label": "廓形版型", "placeholder": "如 H型 / 茧型 / 收腰A字"},
                    {"key": "craft", "label": "工艺细节", "placeholder": "如 压褶 / 撞色明线 / 刺绣"}
                ]),
            ),
            (
                "architecture",
                "建筑 / 室内设计",
                "空间方案库",
                "空间方案",
                "方案对比台",
                "grid",
                serde_json::json!([
                    {"key": "space", "label": "空间类型", "placeholder": "如 客厅 / 卧室 / 商业展厅"},
                    {"key": "style", "label": "设计风格", "placeholder": "如 现代极简 / 原木侘寂 / 中古风"},
                    {"key": "material", "label": "主材饰面", "placeholder": "如 微水泥 / 橡木 / 洞石"},
                    {"key": "lighting", "label": "采光照明", "placeholder": "如 3000K无主灯 / 自然漫射"}
                ]),
            ),
            (
                "product",
                "产品 / 工业设计",
                "产品线与 CMF 库",
                "产品线",
                "形态对比台",
                "grid",
                serde_json::json!([
                    {"key": "line", "label": "产品品类", "placeholder": "如 穿戴设备 / 小家电 / 桌搭"},
                    {"key": "cmf", "label": "CMF 材质工艺", "placeholder": "如 阳极氧化铝 / 磨砂PC"},
                    {"key": "stage", "label": "设计阶段", "placeholder": "如 手绘草图 / KeyShot渲染 / 手板"},
                    {"key": "audience", "label": "目标受众", "placeholder": "如 极客 / 轻奢家居"}
                ]),
            ),
            (
                "level_design",
                "游戏地编 / 关卡",
                "群落与场景库",
                "生态群落",
                "氛围对比台",
                "filmstrip",
                serde_json::json!([
                    {"key": "biome", "label": "生态群落", "placeholder": "如 废土遗迹 / 雪原森林 / 赛博街区"},
                    {"key": "asset_stage", "label": "资产阶段", "placeholder": "如 白盒 / 灰盒 / 精模 / 贴图"},
                    {"key": "mood", "label": "光照与时段", "placeholder": "如 黄昏体积光 / 阴雨冷调"},
                    {"key": "engine_spec", "label": "引擎规格", "placeholder": "如 UE5 Nanite / Unity URP"}
                ]),
            ),
            (
                "universal",
                "通用多媒体库",
                "专题项目库",
                "专题项目",
                "双图对比台",
                "masonry",
                serde_json::json!([
                    {"key": "project", "label": "所属项目", "placeholder": "项目或客户名称"},
                    {"key": "usage", "label": "用途", "placeholder": "如 灵感参考 / 交付成品 / 归档"},
                    {"key": "license", "label": "版权/来源", "placeholder": "如 原创 / 商用授权 / CC0"}
                ]),
            ),
        ];
        for (slug, name, hub, entity, cmp, view, fields) in builtins {
            conn.execute(
                "INSERT OR IGNORE INTO workspace_templates (slug, name, hub_title, entity_label, compare_title, default_view, is_builtin, fields_json, created_at) VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8)",
                params![slug, name, hub, entity, cmp, view, fields.to_string(), now],
            )?;
        }
    }
    // 全新数据库默认同时启用「动漫 / OC」与「场景与氛围」两个内置模块；
    // 已有数据库尊重用户此前的插拔选择，不强制改回。
    if fresh_templates {
        conn.execute(
            "UPDATE workspace_templates SET enabled = 1 WHERE slug IN ('anime_oc', 'scenes')",
            [],
        )?;
    }
    Ok(())
}

pub fn rebuild_fts(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM assets_fts", [])?;
    let mut stmt = conn.prepare(
        r#"
        SELECT
            a.id,
            a.filename,
            a.folder_name || ' ' || COALESCE(a.project_name, ''),
            a.stack_key || ' ' || COALESCE(a.shot_id, ''),
            a.iteration_note,
            COALESCE(GROUP_CONCAT(DISTINCT p.prompt_text), ''),
            COALESCE(GROUP_CONCAT(DISTINCT c.name_zh || ' ' || c.slug), '')
                || ' ' || COALESCE(GROUP_CONCAT(DISTINCT t.name), '')
                || ' ' || COALESCE(GROUP_CONCAT(DISTINCT ait.name), '')
        FROM assets a
        LEFT JOIN prompt_records p ON p.asset_id = a.id
        LEFT JOIN asset_characters ac ON ac.asset_id = a.id
        LEFT JOIN characters c ON c.id = ac.character_id
        LEFT JOIN asset_tags atg ON atg.asset_id = a.id
        LEFT JOIN tags t ON t.id = atg.tag_id
        LEFT JOIN asset_ai_tags ait ON ait.asset_id = a.id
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

/// O(1) incremental FTS5 sync for a single asset (safe for 10M+ row libraries).
pub fn sync_fts_for_asset(conn: &Connection, asset_id: i64) -> Result<()> {
    conn.execute("DELETE FROM assets_fts WHERE asset_id = ?1", [asset_id])?;
    let row: Option<(i64, String, String, String, String, String, String)> = conn
        .query_row(
            r#"
            SELECT
                a.id,
                a.filename,
                a.folder_name,
                a.stack_key,
                a.iteration_note,
                COALESCE(GROUP_CONCAT(DISTINCT p.prompt_text), ''),
                COALESCE(GROUP_CONCAT(DISTINCT c.name_zh || ' ' || c.slug), '')
                    || ' ' || COALESCE(GROUP_CONCAT(DISTINCT t.name), '')
                    || ' ' || COALESCE(GROUP_CONCAT(DISTINCT ait.name), '')
            FROM assets a
            LEFT JOIN prompt_records p ON p.asset_id = a.id
            LEFT JOIN asset_characters ac ON ac.asset_id = a.id
            LEFT JOIN characters c ON c.id = ac.character_id
            LEFT JOIN asset_tags atg ON atg.asset_id = a.id
            LEFT JOIN tags t ON t.id = atg.tag_id
            LEFT JOIN asset_ai_tags ait ON ait.asset_id = a.id
            WHERE a.id = ?1 AND a.is_removed = 0
            GROUP BY a.id
            "#,
            [asset_id],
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
        .ok();
    if let Some(r) = row {
        conn.execute(
            "INSERT INTO assets_fts (asset_id, filename, folder_name, stack_key, iteration_note, prompt_text, character_names) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![r.0, r.1, r.2, r.3, r.4, r.5, r.6],
        )?;
    }
    Ok(())
}

/// O(k) incremental FTS5 sync for a batch of asset IDs.
pub fn sync_fts_for_assets(conn: &Connection, asset_ids: &[i64]) -> Result<()> {
    for &id in asset_ids {
        sync_fts_for_asset(conn, id)?;
    }
    Ok(())
}

pub fn get_summary(conn: &Connection) -> Result<SummaryStats> {
    // v1.14：所有计数口径统一加 on_disk = 1 —— 磁盘上已经没有的素材不再计入。
    let total_assets: i64 = conn
        .query_row("SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1", [], |r| r.get(0))?;
    let final_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND status = 'final'",
        [],
        |r| r.get(0),
    )?;
    let untagged_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets a WHERE a.is_removed = 0 AND a.on_disk = 1 AND NOT EXISTS (SELECT 1 FROM asset_tags atg WHERE atg.asset_id = a.id)",
        [],
        |r| r.get(0),
    )?;
    let duplicate_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets a WHERE a.is_removed = 0 AND a.on_disk = 1 AND (SELECT COUNT(*) FROM asset_aliases aa WHERE aa.asset_id = a.id AND aa.exists_on_disk = 1) > 1",
        [],
        |r| r.get(0),
    )?;
    let pending_delete_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pending_deletes WHERE restored = 0",
        [],
        |r| r.get(0),
    )?;
    let total_aliases: i64 = conn.query_row(
        "SELECT COUNT(*) FROM asset_aliases aa JOIN assets a ON a.id = aa.asset_id WHERE a.is_removed = 0 AND a.on_disk = 1 AND aa.exists_on_disk = 1",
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
    let total_tags: i64 = conn.query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))?;
    let total_collections: i64 =
        conn.query_row("SELECT COUNT(*) FROM collections", [], |r| r.get(0))?;
    // v1.8 审阅统计：已判定 / 未判定 / 已标废弃
    let reviewed_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND COALESCE(reviewed,0) = 1",
        [],
        |r| r.get(0),
    )?;
    let unreviewed_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND COALESCE(reviewed,0) = 0",
        [],
        |r| r.get(0),
    )?;
    let rejected_assets: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND status = 'rejected'",
        [],
        |r| r.get(0),
    )?;

    Ok(SummaryStats {
        total_assets,
        final_assets,
        untagged_assets,
        duplicate_assets,
        pending_delete_assets,
        total_aliases,
        duplicate_copies: (total_aliases - total_assets).max(0),
        total_characters,
        total_prompts,
        total_edges,
        total_packs,
        total_tags,
        total_collections,
        reviewed_assets,
        unreviewed_assets,
        rejected_assets,
    })
}

fn mask_key(k: &str) -> String {
    let trimmed = k.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() <= 8 {
        return "••••••••".to_string();
    }
    format!("{}••••{}", &trimmed[..4], &trimmed[trimmed.len() - 4..])
}

pub fn list_agent_providers(conn: &Connection) -> Result<Vec<AgentProvider>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, provider_kind, api_format, base_url, model, api_key, is_active FROM agent_providers ORDER BY id ASC",
    )?;
    let list = stmt
        .query_map([], |r| {
            let key: String = r.get(6)?;
            Ok(AgentProvider {
                id: r.get(0)?,
                name: r.get(1)?,
                provider_kind: r.get(2)?,
                api_format: r.get(3)?,
                base_url: r.get(4)?,
                model: r.get(5)?,
                has_api_key: !key.trim().is_empty(),
                api_key_masked: mask_key(&key),
                is_active: r.get::<_, i64>(7)? != 0,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

pub fn get_provider_with_secret(conn: &Connection, provider_id: Option<i64>) -> Result<Option<(i64, String, String, String, String, String)>> {
    let sql = if provider_id.is_some() {
        "SELECT id, name, api_format, base_url, model, api_key FROM agent_providers WHERE id = ?1"
    } else {
        "SELECT id, name, api_format, base_url, model, api_key FROM agent_providers WHERE is_active = 1 LIMIT 1"
    };
    let row = if let Some(pid) = provider_id {
        conn.query_row(sql, [pid], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .ok()
    } else {
        conn.query_row(sql, [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
        })
        .ok()
    };
    Ok(row)
}

pub fn list_pending_deletes(conn: &Connection) -> Result<Vec<PendingDeleteItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT pd.id, pd.asset_id, a.filename, a.thumb_rel, pd.original_path, pd.trash_path, pd.reason, pd.requested_by, pd.created_at
        FROM pending_deletes pd
        JOIN assets a ON a.id = pd.asset_id
        WHERE pd.restored = 0
        ORDER BY pd.id DESC
        "#,
    )?;
    let list = stmt
        .query_map([], |r| {
            let thumb: String = r.get(3)?;
            Ok(PendingDeleteItem {
                id: r.get(0)?,
                asset_id: r.get(1)?,
                filename: r.get(2)?,
                thumb_url: format!("/media/thumb/{}", thumb),
                original_path: r.get(4)?,
                trash_path: r.get(5)?,
                reason: r.get(6)?,
                requested_by: r.get(7)?,
                created_at: r.get(8)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

pub fn list_tags(conn: &Connection) -> Result<Vec<TagItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT t.id, t.name, t.color, t.group_name,
               (SELECT COUNT(*) FROM asset_tags atg JOIN assets a ON a.id = atg.asset_id WHERE atg.tag_id = t.id AND a.is_removed = 0 AND a.on_disk = 1) AS cnt
        FROM tags t
        ORDER BY t.group_name ASC, cnt DESC, t.name ASC
        "#,
    )?;
    let list = stmt
        .query_map([], |r| {
            Ok(TagItem {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                group_name: r.get(3)?,
                asset_count: r.get(4)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

pub fn list_collections(conn: &Connection) -> Result<Vec<CollectionItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT c.id, c.name, c.description, c.color, c.created_at,
               (SELECT COUNT(*) FROM collection_assets ca JOIN assets a ON a.id = ca.asset_id WHERE ca.collection_id = c.id AND a.is_removed = 0 AND a.on_disk = 1) AS cnt,
               (SELECT a.thumb_rel FROM collection_assets ca JOIN assets a ON a.id = ca.asset_id WHERE ca.collection_id = c.id AND a.is_removed = 0 AND a.on_disk = 1 ORDER BY ca.added_at DESC LIMIT 1) AS cover
        FROM collections c
        ORDER BY c.id ASC
        "#,
    )?;
    let list = stmt
        .query_map([], |r| {
            let cover: Option<String> = r.get(6)?;
            Ok(CollectionItem {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                color: r.get(3)?,
                created_at: r.get(4)?,
                asset_count: r.get(5)?,
                cover_thumb: cover.map(|t| format!("/media/thumb/{}", t)),
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

fn load_asset_tags_map(conn: &Connection) -> Result<HashMap<i64, Vec<TagBrief>>> {
    let mut stmt = conn.prepare(
        "SELECT atg.asset_id, t.id, t.name, t.color FROM asset_tags atg JOIN tags t ON t.id = atg.tag_id ORDER BY t.name ASC",
    )?;
    let mut map: HashMap<i64, Vec<TagBrief>> = HashMap::new();
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            TagBrief {
                id: r.get(1)?,
                name: r.get(2)?,
                color: r.get(3)?,
            },
        ))
    })?;
    for item in rows.flatten() {
        map.entry(item.0).or_default().push(item.1);
    }
    Ok(map)
}

pub fn list_ai_tags_summary(conn: &Connection) -> Result<Vec<AiTagSummary>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT ait.name, COUNT(DISTINCT ait.asset_id) AS cnt,
               SUM(CASE WHEN ait.status = 'verified' THEN 1 ELSE 0 END) AS vcnt
        FROM asset_ai_tags ait
        JOIN assets a ON a.id = ait.asset_id
        WHERE a.is_removed = 0 AND a.on_disk = 1
        GROUP BY ait.name
        ORDER BY cnt DESC, ait.name ASC
        LIMIT 200
        "#,
    )?;
    let list = stmt
        .query_map([], |r| {
            Ok(AiTagSummary {
                name: r.get(0)?,
                asset_count: r.get(1)?,
                verified_count: r.get(2)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

fn load_asset_ai_tags_map(conn: &Connection) -> Result<HashMap<i64, Vec<AiTagItem>>> {
    let mut stmt = conn.prepare(
        "SELECT id, asset_id, name, confidence, status, model_name FROM asset_ai_tags ORDER BY (status='verified') DESC, confidence DESC, id ASC",
    )?;
    let mut map: HashMap<i64, Vec<AiTagItem>> = HashMap::new();
    for item in stmt
        .query_map([], |r| {
            Ok(AiTagItem {
                id: r.get(0)?,
                asset_id: r.get(1)?,
                name: r.get(2)?,
                confidence: r.get(3)?,
                status: r.get(4)?,
                model_name: r.get(5)?,
            })
        })?
        .flatten()
    {
        map.entry(item.asset_id).or_default().push(item);
    }
    Ok(map)
}

fn load_asset_collections_map(conn: &Connection) -> Result<HashMap<i64, Vec<i64>>> {
    let mut stmt = conn.prepare("SELECT asset_id, collection_id FROM collection_assets")?;
    let mut map: HashMap<i64, Vec<i64>> = HashMap::new();
    for item in stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        .flatten()
    {
        map.entry(item.0).or_default().push(item.1);
    }
    Ok(map)
}

fn parse_hex_rgb(hex: &str) -> Option<(i32, i32, i32)> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    let r = i32::from_str_radix(&h[0..2], 16).ok()?;
    let g = i32::from_str_radix(&h[2..4], 16).ok()?;
    let b = i32::from_str_radix(&h[4..6], 16).ok()?;
    Some((r, g, b))
}

fn color_distance_sq(a: (i32, i32, i32), b: (i32, i32, i32)) -> i32 {
    let dr = a.0 - b.0;
    let dg = a.1 - b.1;
    let db = a.2 - b.2;
    2 * dr * dr + 4 * dg * dg + 3 * db * db
}

pub fn list_scan_roots(conn: &Connection) -> Result<Vec<ScanRoot>> {
    let mut stmt = conn.prepare(
        "SELECT id, path, label, enabled, recursive, last_scanned_at FROM scan_roots ORDER BY id ASC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ScanRoot {
                id: r.get(0)?,
                path: r.get(1)?,
                label: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                recursive: r.get::<_, i64>(4)? != 0,
                last_scanned_at: r.get(5)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(rows)
}

/// v1.10 路径设置：改扫描根的启用状态 / 是否穿透子文件夹 / 显示名。
/// 只改扫描配置，绝不碰已经索引出来的素材。
pub fn update_scan_root(
    conn: &Connection,
    id: i64,
    enabled: Option<bool>,
    recursive: Option<bool>,
    label: Option<String>,
) -> Result<()> {
    if let Some(v) = enabled {
        conn.execute(
            "UPDATE scan_roots SET enabled = ?1 WHERE id = ?2",
            params![if v { 1 } else { 0 }, id],
        )?;
    }
    if let Some(v) = recursive {
        conn.execute(
            "UPDATE scan_roots SET recursive = ?1 WHERE id = ?2",
            params![if v { 1 } else { 0 }, id],
        )?;
    }
    if let Some(l) = label {
        let trimmed = l.trim();
        if !trimmed.is_empty() {
            conn.execute(
                "UPDATE scan_roots SET label = ?1 WHERE id = ?2",
                params![trimmed, id],
            )?;
        }
    }
    Ok(())
}

/// v1.10 路径设置：移除扫描根。只删这条扫描配置，库里已索引的素材一律不动。
pub fn delete_scan_root(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM scan_roots WHERE id = ?1", params![id])?;
    Ok(())
}

/// v1.10：按「真实扩展名」统计素材数量。
///
/// 扩展名用 Rust 的 `Path::extension()` 取（取文件名里最后一个点之后的部分），
/// 不用 SQL 截字符串：像 `v1.2_final` 这种带点的名字会被 SQL 误判成扩展名。
/// 返回的 ext 一律小写；没有扩展名的文件归到空串这一档（前端只做展示，不参与过滤）。
pub fn extension_counts(conn: &Connection) -> Result<Vec<(String, i64)>> {
    let mut stmt = conn.prepare("SELECT filename FROM assets WHERE is_removed = 0 AND on_disk = 1")?;
    let mut counter: HashMap<String, i64> = HashMap::new();
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    for row in rows {
        let Ok(filename) = row else { continue };
        let ext = std::path::Path::new(&filename)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        *counter.entry(ext).or_insert(0) += 1;
    }
    let mut out: Vec<(String, i64)> = counter.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(out)
}

/// v1.10：某个扫描根下面已经索引了多少素材、按类型怎么分布（路径前缀匹配）。
///
/// 路径里可能带 `_` / `%`（目录名很常见），LIKE 会把它们当通配符，
/// 所以先按 `ESCAPE '\'` 的规则把路径里的 `%` `_` `\` 转义掉再拼前缀。
/// v1.10：某个扫描根下面已经索引了多少素材、按路径边界和类型统计。
pub fn scan_root_asset_stats(conn: &Connection, root_path: &str) -> Result<(i64, Vec<(String, i64)>)> {
    let mut stmt = conn.prepare(
        "SELECT COALESCE(media_kind, 'image'), primary_path FROM assets WHERE is_removed = 0 AND on_disk = 1",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut counts = HashMap::<String, i64>::new();
    let mut total = 0i64;
    for row in rows {
        if let Ok((kind, path)) = row {
            if path_starts_with(&path, root_path) {
                total += 1;
                *counts.entry(kind).or_insert(0) += 1;
            }
        }
    }
    let mut by_kind: Vec<(String, i64)> = counts.into_iter().collect();
    by_kind.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok((total, by_kind))
}

/// v1.12：一次拿到所有扫描根的已索引统计。
///
/// 以前前端要为每个根各发一次 /api/scan-roots/{id}/stats，
/// 七十多条路径就是七十几次 HTTP 往返。这里在**一次**请求里把每个根都算一遍，
/// 统计口径与单根接口完全一致（同样按路径前缀、同样跳过 is_removed=1 的行）。
pub fn scan_roots_asset_stats(
    conn: &Connection,
    roots: &[(i64, String)],
) -> Result<Vec<(i64, i64, Vec<(String, i64)>)>> {
    let mut out = Vec::with_capacity(roots.len());
    for (id, path) in roots {
        let (total, by_kind) = scan_root_asset_stats(conn, path)?;
        out.push((*id, total, by_kind));
    }
    Ok(out)
}

pub fn list_characters(conn: &Connection) -> Result<Vec<CharacterItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT
            c.id, c.code, c.slug, c.name_zh, c.name_en, c.archetype,
            c.visual_hooks, c.outfit, c.scene_fit, c.palette_json,
            c.baseline_prompt, c.negative_prompt, c.canonical_asset_id,
            ca.thumb_rel, ca.primary_path, c.notes,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0 AND a.on_disk = 1 AND a.asset_type = 'sheet') AS sheet_count,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0 AND a.on_disk = 1 AND a.asset_type IN ('wallpaper', 'pilot')) AS wallpaper_count,
            (SELECT COUNT(*) FROM asset_characters ac JOIN assets a ON a.id = ac.asset_id WHERE ac.character_id = c.id AND a.is_removed = 0 AND a.on_disk = 1) AS total_assets
        FROM characters c
        LEFT JOIN assets ca ON ca.id = c.canonical_asset_id
        ORDER BY CAST(c.code AS INTEGER) ASC, c.code ASC, c.id ASC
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
        ORDER BY CAST(c.code AS INTEGER) ASC, c.code ASC, c.id ASC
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
        "SELECT stack_key, COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND stack_key != '' GROUP BY stack_key",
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

/// O(page_size) batch hydration of characters/tags/ai_tags/collections/stack_count ONLY for visible page items.
fn hydrate_asset_relations(conn: &Connection, items: &mut [AssetItem]) -> Result<()> {
    if items.is_empty() {
        return Ok(());
    }
    let ids: Vec<i64> = items.iter().map(|i| i.id).collect();
    let ph = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let id_params: Vec<&dyn rusqlite::ToSql> = ids.iter().map(|i| i as &dyn rusqlite::ToSql).collect();

    let mut chars_map: HashMap<i64, Vec<CharacterBrief>> = HashMap::new();
    {
        let sql = format!(
            "SELECT ac.asset_id, c.id, c.code, c.slug, c.name_zh, c.name_en
             FROM asset_characters ac JOIN characters c ON c.id = ac.character_id
             WHERE ac.asset_id IN ({}) ORDER BY CAST(c.code AS INTEGER) ASC, c.code ASC, c.id ASC",
            ph
        );
        let mut st = conn.prepare(&sql)?;
        for row in st
            .query_map(id_params.as_slice(), |r| {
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
            })?
            .flatten()
        {
            chars_map.entry(row.0).or_default().push(row.1);
        }
    }

    let mut tags_map: HashMap<i64, Vec<TagBrief>> = HashMap::new();
    {
        let sql = format!(
            "SELECT atg.asset_id, t.id, t.name, t.color
             FROM asset_tags atg JOIN tags t ON t.id = atg.tag_id
             WHERE atg.asset_id IN ({}) ORDER BY t.name ASC",
            ph
        );
        let mut st = conn.prepare(&sql)?;
        for row in st
            .query_map(id_params.as_slice(), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    TagBrief {
                        id: r.get(1)?,
                        name: r.get(2)?,
                        color: r.get(3)?,
                    },
                ))
            })?
            .flatten()
        {
            tags_map.entry(row.0).or_default().push(row.1);
        }
    }

    let mut ai_tags_map: HashMap<i64, Vec<AiTagItem>> = HashMap::new();
    {
        let sql = format!(
            "SELECT id, asset_id, name, confidence, status, model_name
             FROM asset_ai_tags WHERE asset_id IN ({})
             ORDER BY (status = 'verified') DESC, confidence DESC, id ASC",
            ph
        );
        let mut st = conn.prepare(&sql)?;
        for row in st
            .query_map(id_params.as_slice(), |r| {
                Ok(AiTagItem {
                    id: r.get(0)?,
                    asset_id: r.get(1)?,
                    name: r.get(2)?,
                    confidence: r.get(3)?,
                    status: r.get(4)?,
                    model_name: r.get(5)?,
                })
            })?
            .flatten()
        {
            ai_tags_map.entry(row.asset_id).or_default().push(row);
        }
    }

    let mut cols_map: HashMap<i64, Vec<i64>> = HashMap::new();
    {
        let sql = format!(
            "SELECT asset_id, collection_id FROM collection_assets WHERE asset_id IN ({})",
            ph
        );
        let mut st = conn.prepare(&sql)?;
        for row in st
            .query_map(id_params.as_slice(), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
            .flatten()
        {
            cols_map.entry(row.0).or_default().push(row.1);
        }
    }

    let stack_keys: Vec<String> = items
        .iter()
        .map(|i| i.stack_key.clone())
        .filter(|s| !s.is_empty())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let mut stack_counts: HashMap<String, i64> = HashMap::new();
    if !stack_keys.is_empty() {
        let sph = stack_keys.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sp: Vec<&dyn rusqlite::ToSql> = stack_keys.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let sql = format!(
            "SELECT stack_key, COUNT(*) FROM assets WHERE is_removed = 0 AND on_disk = 1 AND stack_key IN ({}) GROUP BY stack_key",
            sph
        );
        let mut st = conn.prepare(&sql)?;
        for row in st
            .query_map(sp.as_slice(), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .flatten()
        {
            stack_counts.insert(row.0, row.1);
        }
    }

    for item in items.iter_mut() {
        item.characters = chars_map.remove(&item.id).unwrap_or_default();
        item.tags = tags_map.remove(&item.id).unwrap_or_default();
        item.ai_tags = ai_tags_map.remove(&item.id).unwrap_or_default();
        item.collection_ids = cols_map.remove(&item.id).unwrap_or_default();
        if !item.stack_key.is_empty() {
            item.stack_count = *stack_counts.get(&item.stack_key).unwrap_or(&1);
        }
    }
    Ok(())
}

pub fn load_assets_by_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<AssetItem>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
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
            (SELECT COUNT(*) FROM prompt_records p WHERE p.asset_id = a.id) AS prompt_count,
            COALESCE(a.media_kind, 'image') AS media_kind,
            COALESCE(a.color_label, '') AS color_label,
            COALESCE(a.reviewed, 0) AS reviewed,
            COALESCE(a.on_disk, 1) AS on_disk,
            COALESCE(a.shot_id, '') AS shot_id,
            COALESCE(a.project_name, '') AS project_name,
            COALESCE(a.is_canonical, 0) AS is_canonical,
            a.prev_canonical_asset_id
        FROM assets a
        WHERE a.is_removed = 0 AND a.id IN ({})
        ORDER BY COALESCE(a.is_canonical, 0) DESC, (a.status = 'final') DESC, a.rating DESC, a.version_num DESC, a.created_at DESC
        "#,
        placeholders
    );
    let mut stmt = conn.prepare(&sql)?;
    let params_vec: Vec<&dyn rusqlite::ToSql> = ids.iter().map(|i| i as &dyn rusqlite::ToSql).collect();
    let mut rows: Vec<AssetItem> = stmt
        .query_map(params_vec.as_slice(), |r| {
            let id: i64 = r.get(0)?;
            let colors_str: String = r.get(17)?;
            let thumb_rel: String = r.get(18)?;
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
                media_kind: r.get(22)?,
                asset_type: r.get(9)?,
                style_line: r.get(10)?,
                engine: r.get(11)?,
                status: r.get(12)?,
                rating: r.get(13)?,
                color_label: r.get(23)?,
                reviewed: r.get(24)?,
                on_disk: r.get::<_, i64>(25)? != 0,
                shot_id: r.get(26)?,
                project_name: r.get(27)?,
                is_canonical: r.get::<_, i64>(28)? != 0,
                prev_canonical_asset_id: r.get(29)?,
                stack_key: r.get(14)?,
                version_num: r.get(15)?,
                stack_count: 1,
                iteration_note: r.get(16)?,
                dominant_colors: serde_json::from_str(&colors_str).unwrap_or_default(),
                thumb_url: format!("/media/thumb/{}", thumb_rel),
                raw_url: format!("/media/raw/{}", id),
                created_at: r.get(19)?,
                alias_count: r.get(20)?,
                has_prompt: r.get::<_, i64>(21)? > 0,
                characters: vec![],
                tags: vec![],
                ai_tags: vec![],
                collection_ids: vec![],
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    hydrate_asset_relations(conn, &mut rows)?;
    Ok(rows)
}

#[derive(Default)]
pub struct AssetFilter {
    pub q: Option<String>,
    pub character_id: Option<i64>,
    pub tag_id: Option<i64>,
    pub ai_tag: Option<String>,
    pub collection_id: Option<i64>,
    pub smart_view: Option<String>,
    pub color: Option<String>,
    pub color_label: Option<String>,
    pub sort: Option<String>,
    pub entity_id: Option<i64>,
    pub media_kind: Option<String>,
    pub asset_type: Option<String>,
    pub style_line: Option<String>,
    pub engine: Option<String>,
    pub status: Option<String>,
    pub aspect_ratio: Option<String>,
    pub shot_id: Option<String>,
    pub project_name: Option<String>,
    pub is_canonical: Option<bool>,
    pub missing_only: bool,
    pub unclaimed_only: bool,
    pub collapse_stacks: bool,
    /// v1.8：Some(0) 只看未判定（未审阅），Some(1) 只看已判定。
    pub reviewed: Option<i64>,
    /// v1.10：被取消勾选的扩展名（黑名单语义）：列在里面的扩展名一律不显示。
    /// 空串与含非字母数字字符的项会被忽略（避免把 % / _ 当成 LIKE 通配符）。
    pub ext_exclude: Option<Vec<String>>,
    pub limit: i64,
    pub offset: i64,
}

pub fn query_assets(conn: &Connection, filter: &AssetFilter) -> Result<(Vec<AssetItem>, i64)> {
    let want_missing = filter.missing_only || filter.smart_view.as_deref() == Some("missing");
    let mut where_clauses = if want_missing {
        vec!["a.is_removed = 0 AND COALESCE(a.on_disk, 1) = 0".to_string()]
    } else {
        vec!["a.is_removed = 0 AND COALESCE(a.on_disk, 1) = 1".to_string()]
    };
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
    if let Some(tid) = filter.tag_id {
        where_clauses.push(
            "EXISTS (SELECT 1 FROM asset_tags atg WHERE atg.asset_id = a.id AND atg.tag_id = ?)".to_string(),
        );
        bind_vals.push(rusqlite::types::Value::Integer(tid));
    }
    if let Some(ref ait) = filter.ai_tag {
        if !ait.trim().is_empty() {
            where_clauses.push(
                "EXISTS (SELECT 1 FROM asset_ai_tags ait WHERE ait.asset_id = a.id AND ait.name = ?)".to_string(),
            );
            bind_vals.push(rusqlite::types::Value::Text(ait.trim().to_string()));
        }
    }
    if let Some(col_id) = filter.collection_id {
        where_clauses.push(
            "EXISTS (SELECT 1 FROM collection_assets ca WHERE ca.asset_id = a.id AND ca.collection_id = ?)".to_string(),
        );
        bind_vals.push(rusqlite::types::Value::Integer(col_id));
    }
    if let Some(ref sv) = filter.smart_view {
        match sv.as_str() {
            "finals" => where_clauses.push("a.status = 'final'".to_string()),
            "untagged" => where_clauses.push(
                "NOT EXISTS (SELECT 1 FROM asset_tags atg WHERE atg.asset_id = a.id)".to_string(),
            ),
            "unclaimed" => where_clauses.push(
                "NOT EXISTS (SELECT 1 FROM asset_characters ac WHERE ac.asset_id = a.id)".to_string(),
            ),
            "duplicates" => where_clauses.push(
                "(SELECT COUNT(*) FROM asset_aliases aa WHERE aa.asset_id = a.id AND aa.exists_on_disk = 1) > 1".to_string(),
            ),
            "top_rated" => where_clauses.push("a.rating >= 4".to_string()),
            // v1.8 审阅视图：未判定（业主还没做过取舍）/ 已标废弃
            "unreviewed" => where_clauses.push("COALESCE(a.reviewed,0) = 0".to_string()),
            "reviewed" => where_clauses.push("COALESCE(a.reviewed,0) = 1".to_string()),
            "rejected" => where_clauses.push("a.status = 'rejected'".to_string()),
            "canonical" => where_clauses.push("COALESCE(a.is_canonical, 0) = 1".to_string()),
            "missing" => {} // already handled in base where_clauses
            _ => {}
        }
    }
    if filter.unclaimed_only {
        where_clauses.push(
            "NOT EXISTS (SELECT 1 FROM asset_characters ac WHERE ac.asset_id = a.id)".to_string(),
        );
    }
    if let Some(eid) = filter.entity_id {
        where_clauses.push(
            "EXISTS (SELECT 1 FROM asset_entities ae WHERE ae.asset_id = a.id AND ae.entity_id = ?)".to_string(),
        );
        bind_vals.push(rusqlite::types::Value::Integer(eid));
    }
    if let Some(ref v) = filter.media_kind {
        if !v.is_empty() && v != "all" {
            where_clauses.push("COALESCE(a.media_kind, 'image') = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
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
    if let Some(ref v) = filter.shot_id {
        let trimmed = v.trim();
        if !trimmed.is_empty() && trimmed != "all" {
            where_clauses.push("COALESCE(a.shot_id, '') = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(trimmed.to_string()));
        }
    }
    if let Some(ref v) = filter.project_name {
        let trimmed = v.trim();
        if !trimmed.is_empty() && trimmed != "all" {
            where_clauses.push("COALESCE(a.project_name, '') = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(trimmed.to_string()));
        }
    }
    if let Some(canon) = filter.is_canonical {
        where_clauses.push("COALESCE(a.is_canonical, 0) = ?".to_string());
        bind_vals.push(rusqlite::types::Value::Integer(if canon { 1 } else { 0 }));
    }
    if let Some(ref v) = filter.color_label {
        if !v.is_empty() && v != "all" {
            where_clauses.push("COALESCE(a.color_label, '') = ?".to_string());
            bind_vals.push(rusqlite::types::Value::Text(v.clone()));
        }
    }
    if let Some(rv) = filter.reviewed {
        where_clauses.push("COALESCE(a.reviewed,0) = ?".to_string());
        bind_vals.push(rusqlite::types::Value::Integer(rv));
    }

    // v1.10 扩展名手动勾选：业主不勾的扩展名一律不显示。
    // 用「文件名以 .ext 结尾」判定扩展名：assets.filename 是 basename，
    // `Path::extension()` 取的也就是最后一个点之后的部分，两边口径一致
    // （Rust 实测：a.b.c → c、v1.2_final → 2_final、.gitignore → 无扩展名）。
    //
    // 扩展名里的 % _ \ 是 SQL LIKE 的通配符，必须转义，否则会误伤别的文件；
    // 这里用 ESCAPE '\' 转义，而不是像早期版本那样「含非字母数字就整个忽略」
    // （那样会让带下划线的扩展名看着能勾、实际过滤不掉）。
    if let Some(ref exs) = filter.ext_exclude {
        for ext in exs {
            let e = ext.trim().trim_start_matches('.').to_ascii_lowercase();
            if e.is_empty() {
                // 没有扩展名的那一组不参与过滤（前端也不给它勾选框）
                continue;
            }
            let escaped = e
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            where_clauses.push("lower(a.filename) NOT LIKE ? ESCAPE '\\'".to_string());
            bind_vals.push(rusqlite::types::Value::Text(format!("%.{}", escaped)));
        }
    }

    if let Some(ref color_hex) = filter.color {
        let bkeys = neighbor_color_buckets(color_hex);
        if !bkeys.is_empty() {
            let ph = bkeys.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            where_clauses.push(format!(
                "EXISTS (SELECT 1 FROM asset_color_buckets cb WHERE cb.asset_id = a.id AND cb.bucket_key IN ({}))",
                ph
            ));
            for k in bkeys {
                bind_vals.push(rusqlite::types::Value::Text(k));
            }
        }
    }

    let order_sql = match filter.sort.as_deref() {
        Some("newest") => "a.created_at DESC, a.id DESC",
        Some("rating") => "a.rating DESC, (a.status = 'final') DESC, a.created_at DESC",
        Some("name") => "a.filename ASC",
        Some("resolution") => "(a.width * a.height) DESC, a.created_at DESC",
        _ => "(a.status = 'final') DESC, a.rating DESC, a.version_num DESC, a.created_at DESC, a.id DESC",
    };

    let where_sql = where_clauses.join(" AND ");
    let limit = if filter.limit <= 0 { 120 } else { filter.limit.min(500) };
    let offset = filter.offset.max(0);

    // Fast SQL-level pagination path (scales to 10M+ rows without loading all rows into RAM)
    let use_sql_pagination = !filter.collapse_stacks && filter.color.is_none();
    let total_sql = format!("SELECT COUNT(*) FROM assets a WHERE {}", where_sql);
    let params_refs: Vec<&dyn rusqlite::ToSql> =
        bind_vals.iter().map(|v| v as &dyn rusqlite::ToSql).collect();

    let sql_total: i64 = if use_sql_pagination {
        conn.query_row(&total_sql, params_refs.as_slice(), |r| r.get(0))?
    } else {
        0
    };

    let limit_clause = if use_sql_pagination {
        format!(" LIMIT {} OFFSET {}", limit, offset)
    } else {
        String::new()
    };

    let sql = format!(
        r#"
        SELECT
            a.id, a.sha256, a.primary_path, a.filename, a.folder_name,
            a.width, a.height, a.aspect_ratio, a.file_size, a.asset_type,
            a.style_line, a.engine, a.status, a.rating, a.stack_key,
            a.version_num, a.iteration_note, a.dominant_colors_json, a.thumb_rel,
            a.created_at,
            (SELECT COUNT(*) FROM asset_aliases aa WHERE aa.asset_id = a.id AND aa.exists_on_disk = 1) AS alias_count,
            (SELECT COUNT(*) FROM prompt_records p WHERE p.asset_id = a.id) AS prompt_count,
            COALESCE(a.media_kind, 'image') AS media_kind,
            COALESCE(a.color_label, '') AS color_label,
            COALESCE(a.reviewed, 0) AS reviewed,
            COALESCE(a.on_disk, 1) AS on_disk,
            COALESCE(a.shot_id, '') AS shot_id,
            COALESCE(a.project_name, '') AS project_name,
            COALESCE(a.is_canonical, 0) AS is_canonical,
            a.prev_canonical_asset_id
        FROM assets a
        WHERE {}
        ORDER BY {}{}
        "#,
        where_sql, order_sql, limit_clause
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut all_items: Vec<AssetItem> = stmt
        .query_map(params_refs.as_slice(), |r| {
            let id: i64 = r.get(0)?;
            let colors_str: String = r.get(17)?;
            let thumb_rel: String = r.get(18)?;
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
                media_kind: r.get(22)?,
                asset_type: r.get(9)?,
                style_line: r.get(10)?,
                engine: r.get(11)?,
                status: r.get(12)?,
                rating: r.get(13)?,
                color_label: r.get(23)?,
                reviewed: r.get(24)?,
                on_disk: r.get::<_, i64>(25)? != 0,
                shot_id: r.get(26)?,
                project_name: r.get(27)?,
                is_canonical: r.get::<_, i64>(28)? != 0,
                prev_canonical_asset_id: r.get(29)?,
                stack_key: r.get(14)?,
                version_num: r.get(15)?,
                stack_count: 1,
                iteration_note: r.get(16)?,
                dominant_colors: serde_json::from_str(&colors_str).unwrap_or_default(),
                thumb_url: format!("/media/thumb/{}", thumb_rel),
                raw_url: format!("/media/raw/{}", id),
                created_at: r.get(19)?,
                alias_count: r.get(20)?,
                has_prompt: r.get::<_, i64>(21)? > 0,
                characters: vec![],
                tags: vec![],
                ai_tags: vec![],
                collection_ids: vec![],
            })
        })?
        .filter_map(|x| x.ok())
        .collect();

    if let Some(ref color_hex) = filter.color {
        if let Some(target_rgb) = parse_hex_rgb(color_hex) {
            let mut scored: Vec<(i32, AssetItem)> = all_items
                .into_iter()
                .filter_map(|item| {
                    let best = item
                        .dominant_colors
                        .iter()
                        .filter_map(|h| parse_hex_rgb(h))
                        .map(|rgb| color_distance_sq(rgb, target_rgb))
                        .min()?;
                    if best <= 68_000 {
                        Some((best, item))
                    } else {
                        None
                    }
                })
                .collect();
            scored.sort_by_key(|(d, _)| *d);
            all_items = scored.into_iter().map(|(_, item)| item).collect();
        }
    }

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

    if use_sql_pagination {
        hydrate_asset_relations(conn, &mut all_items)?;
        return Ok((all_items, sql_total));
    }

    let total = all_items.len() as i64;
    let start = (offset as usize).min(all_items.len());
    let end = (start + limit as usize).min(all_items.len());
    let mut page = all_items[start..end].to_vec();
    hydrate_asset_relations(conn, &mut page)?;
    Ok((page, total))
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
            "SELECT id FROM assets WHERE stack_key = ? AND is_removed = 0 AND on_disk = 1 ORDER BY version_num ASC, created_at ASC, id ASC",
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

pub fn list_workspace_templates(conn: &Connection) -> Result<Vec<WorkspaceTemplate>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT wt.id, wt.slug, wt.name, wt.hub_title, wt.entity_label, wt.compare_title,
               wt.default_view, wt.is_builtin, COALESCE(wt.enabled, 0), wt.fields_json,
               CASE WHEN wt.slug = 'anime_oc'
                    THEN (SELECT COUNT(*) FROM characters)
                    WHEN wt.slug = 'scenes'
                    THEN (SELECT COUNT(*) FROM world_locations)
                    ELSE (SELECT COUNT(*) FROM template_entities te WHERE te.template_slug = wt.slug)
               END AS ent_cnt
        FROM workspace_templates wt
        ORDER BY wt.enabled DESC, wt.is_builtin DESC, wt.id ASC
        "#,
    )?;
    let list = stmt
        .query_map([], |r| {
            let f_str: String = r.get(9)?;
            let fields: Vec<TemplateFieldDef> = serde_json::from_str(&f_str).unwrap_or_default();
            Ok(WorkspaceTemplate {
                id: r.get(0)?,
                slug: r.get(1)?,
                name: r.get(2)?,
                hub_title: r.get(3)?,
                entity_label: r.get(4)?,
                compare_title: r.get(5)?,
                default_view: r.get(6)?,
                is_builtin: r.get::<_, i64>(7)? != 0,
                enabled: r.get::<_, i64>(8)? != 0,
                fields,
                entity_count: r.get(10)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

pub fn toggle_workspace_template(conn: &Connection, id: i64, enabled: bool) -> Result<()> {
    conn.execute(
        "UPDATE workspace_templates SET enabled = ?1 WHERE id = ?2",
        params![if enabled { 1 } else { 0 }, id],
    )?;
    Ok(())
}

pub fn list_template_entities(conn: &Connection, slug: &str) -> Result<Vec<TemplateEntityItem>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT te.id, te.template_slug, te.code, te.name, te.subtitle, te.cover_asset_id,
               a.thumb_rel, te.attrs_json, te.notes,
               (SELECT COUNT(*) FROM asset_entities ae JOIN assets a2 ON a2.id = ae.asset_id WHERE ae.entity_id = te.id AND a2.is_removed = 0 AND a2.on_disk = 1) AS cnt
        FROM template_entities te
        LEFT JOIN assets a ON a.id = te.cover_asset_id
        WHERE te.template_slug = ?1
        ORDER BY te.code ASC, te.id DESC
        "#,
    )?;
    let list = stmt
        .query_map([slug], |r| {
            let thumb: Option<String> = r.get(6)?;
            let attrs_str: String = r.get(7)?;
            Ok(TemplateEntityItem {
                id: r.get(0)?,
                template_slug: r.get(1)?,
                code: r.get(2)?,
                name: r.get(3)?,
                subtitle: r.get(4)?,
                cover_asset_id: r.get(5)?,
                cover_thumb: thumb.filter(|t| !t.is_empty()).map(|t| format!("/media/thumb/{}", t)),
                attrs: serde_json::from_str(&attrs_str).unwrap_or_else(|_| serde_json::json!({})),
                notes: r.get(8)?,
                asset_count: r.get(9)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

/// 一键设为「唯一真源定稿」：自动清理同版本组（stack_key / 同题材 / 同 shot_id+asset_type）内的旧真源标记，
/// 并记录 prev_canonical_asset_id 供随时一键回滚。
pub fn set_canonical_asset(conn: &Connection, asset_id: i64) -> Result<serde_json::Value> {
    let now = utc_now_iso();
    let (stack_key, shot_id, asset_type): (String, String, String) = conn
        .query_row(
            "SELECT COALESCE(stack_key, ''), COALESCE(shot_id, ''), COALESCE(asset_type, '') FROM assets WHERE id = ?1 AND is_removed = 0",
            [asset_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| anyhow::anyhow!("资产 #{} 不存在或已移除", asset_id))?;

    // 收集同组兄弟资产 ID（优先 stack_key，其次同 topic_assets，其次同 shot_id+asset_type）
    let mut sibling_ids: HashSet<i64> = HashSet::new();
    if !stack_key.trim().is_empty() {
        let mut st = conn.prepare(
            "SELECT id FROM assets WHERE is_removed = 0 AND stack_key = ?1 AND id != ?2",
        )?;
        for id in st.query_map(params![stack_key, asset_id], |r| r.get::<_, i64>(0))?.flatten() {
            sibling_ids.insert(id);
        }
    }
    {
        let mut st = conn.prepare(
            "SELECT DISTINCT ta2.asset_id FROM topic_assets ta1
             JOIN topic_assets ta2 ON ta2.topic_id = ta1.topic_id
             WHERE ta1.asset_id = ?1 AND ta2.asset_id != ?1",
        )?;
        for id in st.query_map([asset_id], |r| r.get::<_, i64>(0))?.flatten() {
            sibling_ids.insert(id);
        }
    }
    if !shot_id.trim().is_empty() {
        let mut st = conn.prepare(
            "SELECT id FROM assets WHERE is_removed = 0 AND shot_id = ?1 AND asset_type = ?2 AND id != ?3",
        )?;
        for id in st
            .query_map(params![shot_id, asset_type, asset_id], |r| r.get::<_, i64>(0))?
            .flatten()
        {
            sibling_ids.insert(id);
        }
    }

    // 找出组内原来的真源 ID 以便支持回滚
    let mut prev_canonical: Option<i64> = None;
    for &sid in &sibling_ids {
        let is_c: i64 = conn
            .query_row("SELECT COALESCE(is_canonical, 0) FROM assets WHERE id = ?1", [sid], |r| r.get(0))
            .unwrap_or(0);
        if is_c != 0 {
            prev_canonical = Some(sid);
            break;
        }
    }

    let tx = conn.unchecked_transaction()?;
    for &sid in &sibling_ids {
        tx.execute(
            "UPDATE assets SET is_canonical = 0, updated_at = ?1 WHERE id = ?2 AND COALESCE(is_canonical, 0) != 0",
            params![now, sid],
        )?;
    }
    tx.execute(
        "UPDATE assets SET is_canonical = 1, status = 'final', manual_locked = 1, prev_canonical_asset_id = COALESCE(?1, prev_canonical_asset_id), updated_at = ?2 WHERE id = ?3",
        params![prev_canonical, now, asset_id],
    )?;
    tx.commit()?;

    let _ = sync_fts_for_asset(conn, asset_id);
    Ok(serde_json::json!({
        "ok": true,
        "asset_id": asset_id,
        "prev_canonical_asset_id": prev_canonical,
        "cleared_siblings": sibling_ids.len(),
    }))
}

/// 回滚「唯一真源定稿」到上一次被替换的真源版本（prev_canonical_asset_id）。
pub fn rollback_canonical_asset(conn: &Connection, asset_id: i64) -> Result<serde_json::Value> {
    let now = utc_now_iso();
    let prev_id: Option<i64> = conn
        .query_row(
            "SELECT prev_canonical_asset_id FROM assets WHERE id = ?1 AND is_removed = 0",
            [asset_id],
            |r| r.get(0),
        )
        .map_err(|_| anyhow::anyhow!("资产 #{} 不存在或已移除", asset_id))?;

    let Some(target_prev) = prev_id else {
        anyhow::bail!("当前资产没有可回滚的上一真源记录");
    };
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE id = ?1 AND is_removed = 0",
        [target_prev],
        |r| r.get(0),
    )?;
    if exists == 0 {
        anyhow::bail!("上一真源资产 #{} 已被移除，无法回滚", target_prev);
    }

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE assets SET is_canonical = 0, updated_at = ?1 WHERE id = ?2",
        params![now, asset_id],
    )?;
    tx.execute(
        "UPDATE assets SET is_canonical = 1, status = 'final', prev_canonical_asset_id = ?1, updated_at = ?2 WHERE id = ?3",
        params![asset_id, now, target_prev],
    )?;
    tx.commit()?;

    Ok(serde_json::json!({
        "ok": true,
        "demoted_asset_id": asset_id,
        "restored_canonical_asset_id": target_prev,
    }))
}

/// 返回全库项目、场次镜号、真源定稿与缺失文件统计，供顶部多维筛选使用。
pub fn list_asset_facets(conn: &Connection) -> Result<serde_json::Value> {
    let mut proj_stmt = conn.prepare(
        "SELECT project_name, COUNT(*) FROM assets WHERE is_removed = 0 AND COALESCE(on_disk, 1) = 1 AND COALESCE(project_name, '') != '' GROUP BY project_name ORDER BY COUNT(*) DESC, project_name ASC",
    )?;
    let projects: Vec<serde_json::Value> = proj_stmt
        .query_map([], |r| {
            Ok(serde_json::json!({
                "name": r.get::<_, String>(0)?,
                "count": r.get::<_, i64>(1)?,
            }))
        })?
        .flatten()
        .collect();

    let mut shot_stmt = conn.prepare(
        "SELECT shot_id, MAX(COALESCE(project_name, '')), COUNT(*) FROM assets WHERE is_removed = 0 AND COALESCE(on_disk, 1) = 1 AND COALESCE(shot_id, '') != '' GROUP BY shot_id ORDER BY shot_id ASC",
    )?;
    let shots: Vec<serde_json::Value> = shot_stmt
        .query_map([], |r| {
            Ok(serde_json::json!({
                "shot_id": r.get::<_, String>(0)?,
                "project_name": r.get::<_, String>(1)?,
                "count": r.get::<_, i64>(2)?,
            }))
        })?
        .flatten()
        .collect();

    let canonical_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND COALESCE(on_disk, 1) = 1 AND COALESCE(is_canonical, 0) = 1",
        [],
        |r| r.get(0),
    )?;
    let missing_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM assets WHERE is_removed = 0 AND COALESCE(on_disk, 1) = 0",
        [],
        |r| r.get(0),
    )?;

    Ok(serde_json::json!({
        "projects": projects,
        "shots": shots,
        "canonical_count": canonical_count,
        "missing_count": missing_count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fresh_init_db_incremental_fts_and_paged_query() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        // Must NOT crash on fresh DB (previously failed with `no such column: media_kind`)
        init_db_on_conn(&conn).expect("init_db_on_conn on fresh DB");

        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO assets (sha256, primary_path, filename, folder_name, media_kind, status, rating, color_label, created_at, updated_at)
             VALUES ('sha_test_1', '/tmp/hero_01.png', 'hero_01.png', 'shots', 'image', 'final', 5, 'green', ?1, ?1)",
            [&now],
        )
        .expect("insert asset");
        let aid = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO asset_ai_tags (asset_id, name, confidence, status, model_name, created_at)
             VALUES (?1, 'cyberpunk_neon', 0.95, 'verified', 'test', ?2)",
            params![aid, &now],
        )
        .expect("insert ai tag");

        // O(1) incremental FTS sync
        sync_fts_for_asset(&conn, aid).expect("sync_fts_for_asset");

        // Query by FTS + color_label using paged hydration
        let filter = AssetFilter {
            q: Some("cyberpunk_neon".to_string()),
            color_label: Some("green".to_string()),
            limit: 20,
            offset: 0,
            ..Default::default()
        };
        let (items, total) = query_assets(&conn, &filter).expect("query_assets");
        assert_eq!(total, 1);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].filename, "hero_01.png");
        assert_eq!(items[0].color_label, "green");
        assert_eq!(items[0].ai_tags.len(), 1);
        assert_eq!(items[0].ai_tags[0].name, "cyberpunk_neon");
    }

    #[test]
    fn test_canonical_set_and_rollback_with_shot_id() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        init_db_on_conn(&conn).expect("init_db_on_conn");
        let now = utc_now_iso();

        conn.execute(
            "INSERT INTO assets (sha256, primary_path, filename, folder_name, media_kind, asset_type, stack_key, shot_id, project_name, version_num, created_at, updated_at)
             VALUES ('sha_v1', '/tmp/s01_v1.wav', 's01_v1.wav', 'voice', 'audio', 'voice', 'shot:S01-03:voice', 'S01-03', 'Moonlit_Cloud_Agency', 1, ?1, ?1)",
            [&now],
        ).unwrap();
        let v1 = conn.last_insert_rowid();

        conn.execute(
            "INSERT INTO assets (sha256, primary_path, filename, folder_name, media_kind, asset_type, stack_key, shot_id, project_name, version_num, created_at, updated_at)
             VALUES ('sha_v2', '/tmp/s01_v2.wav', 's01_v2.wav', 'voice', 'audio', 'voice', 'shot:S01-03:voice', 'S01-03', 'Moonlit_Cloud_Agency', 2, ?1, ?1)",
            [&now],
        ).unwrap();
        let v2 = conn.last_insert_rowid();

        set_canonical_asset(&conn, v1).unwrap();
        let r2 = set_canonical_asset(&conn, v2).unwrap();
        assert_eq!(r2["prev_canonical_asset_id"].as_i64(), Some(v1));

        let (canon_items, total) = query_assets(&conn, &AssetFilter {
            shot_id: Some("S01-03".to_string()),
            project_name: Some("Moonlit_Cloud_Agency".to_string()),
            is_canonical: Some(true),
            limit: 10,
            offset: 0,
            ..Default::default()
        }).unwrap();
        assert_eq!(total, 1);
        assert_eq!(canon_items[0].id, v2);
        assert!(canon_items[0].is_canonical);
        assert_eq!(canon_items[0].prev_canonical_asset_id, Some(v1));

        // Rollback v2 -> v1
        let rb = rollback_canonical_asset(&conn, v2).unwrap();
        assert_eq!(rb["restored_canonical_asset_id"].as_i64(), Some(v1));
        let (canon_after, _) = query_assets(&conn, &AssetFilter {
            shot_id: Some("S01-03".to_string()),
            is_canonical: Some(true),
            limit: 10,
            offset: 0,
            ..Default::default()
        }).unwrap();
        assert_eq!(canon_after.len(), 1);
        assert_eq!(canon_after[0].id, v1);
    }
}
