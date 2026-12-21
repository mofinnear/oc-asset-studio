use anyhow::{bail, Result};
use base64::Engine as _;
use rusqlite::params;
use serde_json::{json, Value};
use std::path::PathBuf;

use crate::config::thumb_dir;
use crate::db::{
    get_provider_with_secret, get_summary, list_characters, list_collections, list_tags, open_conn,
    query_assets, sync_fts_for_asset, sync_fts_for_assets, utc_now_iso, AssetFilter,
};
use crate::models::{AgentChatMessage, AgentChatResp, AgentToolTrace};
use crate::path_utils::{normalize_stored_path, path_key};
use crate::trash;

/// Hard safety gate: moves assets to a reviewable quarantine and records restore metadata.
pub fn stage_assets_for_deletion(
    asset_ids: &[i64],
    reason: &str,
    requested_by: &str,
) -> Result<Value> {
    stage_assets_for_deletion_with_options(asset_ids, reason, requested_by, false)
}

pub fn stage_assets_for_deletion_with_options(
    asset_ids: &[i64],
    reason: &str,
    requested_by: &str,
    remove_all_aliases: bool,
) -> Result<Value> {
    let conn = open_conn()?;
    let now = utc_now_iso();
    let safe_reason = format!(
        "[{}] {}",
        requested_by,
        if reason.trim().is_empty() {
            "Agent 标记待删，等待用户确认"
        } else {
            reason.trim()
        }
    );

    let mut staged = Vec::new();
    let mut staged_ids = Vec::new();
    let mut errors = Vec::new();

    for &asset_id in asset_ids {
        let primary_path: Option<String> = conn
            .query_row(
                "SELECT primary_path FROM assets WHERE id = ?1 AND is_removed = 0",
                [asset_id],
                |r| r.get(0),
            )
            .ok();
        let Some(raw_path) = primary_path else {
            errors.push(format!("资产 #{} 不存在或已在待删队列", asset_id));
            continue;
        };
        let primary_normalized = normalize_stored_path(&raw_path);

        let aliases: Vec<(i64, String, i64)> = {
            let mut stmt = conn.prepare(
                "SELECT id, file_path, exists_on_disk FROM asset_aliases WHERE asset_id = ?1",
            )?;
            let rows = stmt
                .query_map([asset_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .filter_map(|row| row.ok())
                .collect();
            rows
        };

        let mut target_paths: Vec<String> = Vec::new();
        if remove_all_aliases {
            let mut seen_keys = std::collections::HashSet::new();
            for (_alias_id, file_path, exists_on_disk) in &aliases {
                if *exists_on_disk != 0 {
                    let norm = normalize_stored_path(file_path);
                    if seen_keys.insert(path_key(&norm)) {
                        target_paths.push(norm);
                    }
                }
            }
            if seen_keys.insert(path_key(&primary_normalized)) {
                target_paths.push(primary_normalized.clone());
            }
        } else {
            target_paths.push(primary_normalized.clone());
        }

        let mut asset_staged_any = false;
        for original_path in target_paths {
            let trash_path = match trash::move_to_trash(&PathBuf::from(&original_path), &safe_reason) {
                Ok(path) => normalize_stored_path(&path),
                Err(error) => {
                    errors.push(format!("资产 #{} 移入待删除区失败: {}", asset_id, error));
                    continue;
                }
            };

            let target_key = path_key(&original_path);
            for (alias_id, file_path, _) in &aliases {
                if path_key(file_path) == target_key {
                    conn.execute(
                        "UPDATE asset_aliases SET exists_on_disk = 0 WHERE id = ?1",
                        [*alias_id],
                    )?;
                }
            }
            conn.execute(
                "INSERT INTO pending_deletes (asset_id, original_path, trash_path, reason, requested_by, restored, created_at) VALUES (?1,?2,?3,?4,?5,0,?6)",
                params![asset_id, original_path, trash_path, reason.trim(), requested_by, now],
            )?;

            asset_staged_any = true;
            staged.push(json!({
                "asset_id": asset_id,
                "original_path": original_path,
                "trash_path": trash_path
            }));
        }

        if !asset_staged_any {
            continue;
        }

        let remaining: i64 = conn.query_row(
            "SELECT COUNT(*) FROM asset_aliases WHERE asset_id = ?1 AND exists_on_disk = 1",
            [asset_id],
            |r| r.get(0),
        )?;
        if remaining == 0 {
            conn.execute(
                "UPDATE assets SET is_removed = 1, on_disk = 0, updated_at = ?1 WHERE id = ?2",
                params![now, asset_id],
            )?;
        } else if let Ok(next_primary) = conn.query_row::<String, _, _>(
            "SELECT file_path FROM asset_aliases WHERE asset_id = ?1 AND exists_on_disk = 1 LIMIT 1",
            [asset_id],
            |r| r.get(0),
        ) {
            let path = PathBuf::from(&next_primary);
            let filename = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let folder_name = path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            conn.execute(
                "UPDATE assets SET primary_path = ?1, filename = ?2, folder_name = ?3, is_removed = 0, on_disk = 1, updated_at = ?4 WHERE id = ?5",
                params![normalize_stored_path(&next_primary), filename, folder_name, now, asset_id],
            )?;
        }

        staged_ids.push(asset_id);
    }

    sync_fts_for_assets(&conn, &staged_ids)?;
    Ok(json!({
        "ok": true,
        "staged_count": staged.len(),
        "staged": staged,
        "errors": errors,
        "notice": format!(
            "已安全移入待删除区（{}），未经用户亲自确认不会真删除，可在待删除审阅中一键还原。",
            trash::quarantine_root().display()
        )
    }))
}

pub fn restore_pending_delete(pending_id: i64) -> Result<Value> {
    let (asset_id, raw_original_path, trash_path): (i64, String, String) = {
        let conn = open_conn()?;
        conn.query_row(
            "SELECT asset_id, original_path, trash_path FROM pending_deletes WHERE id = ?1 AND restored = 0",
            [pending_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?
    };
    let original_path = normalize_stored_path(&raw_original_path);
    trash::restore_from_trash(&trash_path, &original_path)?;

    let mut conn = open_conn()?;
    let tx = conn.transaction()?;
    let now = utc_now_iso();
    let existing_alias: Option<i64> = {
        let mut stmt = tx.prepare("SELECT id, file_path FROM asset_aliases WHERE asset_id = ?1")?;
        let rows = stmt
            .query_map([asset_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
            .filter_map(|row| row.ok())
            .find(|(_, path)| path_key(path) == path_key(&original_path))
            .map(|(id, _)| id);
        rows
    };
    if let Some(alias_id) = existing_alias {
        tx.execute(
            "UPDATE asset_aliases SET file_path = ?1, folder_name = ?2, exists_on_disk = 1 WHERE id = ?3",
            params![
                original_path,
                PathBuf::from(&original_path).parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                alias_id
            ],
        )?;
    } else {
        let path = PathBuf::from(&original_path);
        let folder_name = path.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        tx.execute(
            "INSERT OR IGNORE INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at) VALUES (?1,?2,?3,0,1,?4)",
            params![asset_id, original_path, folder_name, now],
        )?;
    }
    tx.execute(
        "UPDATE assets SET is_removed = 0, on_disk = 1, primary_path = ?1, filename = ?2, folder_name = ?3, updated_at = ?4 WHERE id = ?5",
        params![
            original_path,
            PathBuf::from(&original_path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            PathBuf::from(&original_path).parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            now,
            asset_id
        ],
    )?;
    tx.execute("UPDATE pending_deletes SET restored = 1 WHERE id = ?1", [pending_id])?;
    sync_fts_for_asset(&tx, asset_id)?;
    tx.commit()?;

    Ok(json!({
        "ok": true,
        "asset_id": asset_id,
        "restored_path": original_path
    }))
}

pub fn tool_definitions_openai() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "get_library_overview",
                "description": "获取素材库总览：资产数、17位主角ID与名称、现有标签列表、现有合集列表",
                "parameters": { "type": "object", "properties": {} }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "search_assets",
                "description": "按关键词、角色ID、类型、状态、智能视图检索素材，返回精简列表（含 asset_id、文件名、角色、标签、副本数）",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "q": { "type": "string", "description": "关键词（文件名/角色/标签/Prompt）" },
                        "character_id": { "type": "integer" },
                        "asset_type": { "type": "string", "enum": ["sheet", "wallpaper", "pilot", "concept"] },
                        "status": { "type": "string", "enum": ["final", "candidate", "draft", "rejected"] },
                        "smart_view": { "type": "string", "enum": ["all", "finals", "untagged", "unclaimed", "duplicates", "top_rated", "unreviewed", "reviewed", "rejected"] },
                        "limit": { "type": "integer", "default": 30 }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "tag_assets",
                "description": "为一批资产打上或移除标签（若标签名不存在会自动创建）",
                "parameters": {
                    "type": "object",
                    "required": ["asset_ids", "tag_names"],
                    "properties": {
                        "asset_ids": { "type": "array", "items": { "type": "integer" } },
                        "tag_names": { "type": "array", "items": { "type": "string" } },
                        "action": { "type": "string", "enum": ["add", "remove"], "default": "add" }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "manage_collection",
                "description": "创建或查找合集，并将一批资产加入或移出该合集",
                "parameters": {
                    "type": "object",
                    "required": ["collection_name", "asset_ids"],
                    "properties": {
                        "collection_name": { "type": "string" },
                        "description": { "type": "string" },
                        "asset_ids": { "type": "array", "items": { "type": "integer" } },
                        "action": { "type": "string", "enum": ["add", "remove"], "default": "add" }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "update_assets_meta",
                "description": "批量修改资产的状态(final/candidate/draft/rejected)、星级(0-5)、类型、关联角色ID或迭代备注",
                "parameters": {
                    "type": "object",
                    "required": ["asset_ids"],
                    "properties": {
                        "asset_ids": { "type": "array", "items": { "type": "integer" } },
                        "status": { "type": "string", "enum": ["final", "candidate", "draft", "rejected"] },
                        "rating": { "type": "integer", "minimum": 0, "maximum": 5 },
                        "asset_type": { "type": "string", "enum": ["sheet", "wallpaper", "pilot", "concept"] },
                        "add_character_ids": { "type": "array", "items": { "type": "integer" } },
                        "iteration_note": { "type": "string" }
                    }
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "stage_for_deletion",
                "description": "安全移入待删除文件夹（99_待删除/）。严格禁止真删除！所有需要清理/淘汰的图片必须调用此工具移入待删区，由用户亲自审查确认或一键还原。",
                "parameters": {
                    "type": "object",
                    "required": ["asset_ids", "reason"],
                    "properties": {
                        "asset_ids": { "type": "array", "items": { "type": "integer" } },
                        "reason": { "type": "string", "description": "清晰的移入待删理由，供用户审查" }
                    }
                }
            }
        }
    ])
}

fn tool_definitions_anthropic() -> Value {
    let openai = tool_definitions_openai();
    let arr = openai.as_array().cloned().unwrap_or_default();
    let mapped: Vec<Value> = arr
        .into_iter()
        .map(|item| {
            let f = &item["function"];
            json!({
                "name": f["name"],
                "description": f["description"],
                "input_schema": f["parameters"]
            })
        })
        .collect();
    Value::Array(mapped)
}

pub fn execute_tool(name: &str, args: &Value, actor: &str) -> Result<(Value, String)> {
    match name {
        "get_library_overview" => {
            let conn = open_conn()?;
            let summary = get_summary(&conn)?;
            let chars: Vec<Value> = list_characters(&conn)?
                .into_iter()
                .map(|c| json!({ "id": c.id, "code": c.code, "name_zh": c.name_zh, "slug": c.slug, "total_assets": c.total_assets }))
                .collect();
            let tags: Vec<Value> = list_tags(&conn)?
                .into_iter()
                .map(|t| json!({ "id": t.id, "name": t.name, "count": t.asset_count }))
                .collect();
            let cols: Vec<Value> = list_collections(&conn)?
                .into_iter()
                .map(|c| json!({ "id": c.id, "name": c.name, "count": c.asset_count }))
                .collect();
            let res = json!({ "summary": summary, "characters": chars, "tags": tags, "collections": cols });
            Ok((res, format!("读取总览：{} 资产，{} 主角，{} 标签，{} 合集", summary.total_assets, chars.len(), tags.len(), cols.len())))
        }
        "search_assets" => {
            let conn = open_conn()?;
            let filter = AssetFilter {
                q: args.get("q").and_then(|v| v.as_str()).map(|s| s.to_string()),
                character_id: args.get("character_id").and_then(|v| v.as_i64()),
                asset_type: args.get("asset_type").and_then(|v| v.as_str()).map(|s| s.to_string()),
                status: args.get("status").and_then(|v| v.as_str()).map(|s| s.to_string()),
                smart_view: args.get("smart_view").and_then(|v| v.as_str()).map(|s| s.to_string()),
                limit: args.get("limit").and_then(|v| v.as_i64()).unwrap_or(30).min(60),
                ..Default::default()
            };
            let (items, total) = query_assets(&conn, &filter)?;
            let brief: Vec<Value> = items
                .into_iter()
                .map(|a| {
                    json!({
                        "id": a.id,
                        "filename": a.filename,
                        "folder": a.folder_name,
                        "type": a.asset_type,
                        "status": a.status,
                        "rating": a.rating,
                        "version": a.version_num,
                        "stack": a.stack_key,
                        "alias_count": a.alias_count,
                        "characters": a.characters.into_iter().map(|c| c.name_zh).collect::<Vec<_>>(),
                        "tags": a.tags.into_iter().map(|t| t.name).collect::<Vec<_>>()
                    })
                })
                .collect();
            let shown = brief.len();
            Ok((json!({ "total": total, "items": brief }), format!("命中 {} 项（返回前 {} 项）", total, shown)))
        }
        "tag_assets" => {
            let conn = open_conn()?;
            let now = utc_now_iso();
            let asset_ids: Vec<i64> = args["asset_ids"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                .unwrap_or_default();
            let tag_names: Vec<String> = args["tag_names"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect())
                .unwrap_or_default();
            let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("add");

            let mut tag_ids = Vec::new();
            for tn in &tag_names {
                conn.execute(
                    "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1, '#67E8F9', 'AI标签', ?2)",
                    params![tn, now],
                )?;
                let tid: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [tn], |r| r.get(0))?;
                tag_ids.push(tid);
            }
            for aid in &asset_ids {
                for tid in &tag_ids {
                    if action == "remove" {
                        conn.execute("DELETE FROM asset_tags WHERE asset_id = ?1 AND tag_id = ?2", params![aid, tid])?;
                    } else {
                        conn.execute("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)", params![aid, tid])?;
                    }
                }
            }
            sync_fts_for_assets(&conn, &asset_ids)?;
            let summary = format!("对 {} 项资产{}标签 [{}]", asset_ids.len(), if action == "remove" { "移除" } else { "添加" }, tag_names.join(", "));
            Ok((json!({ "ok": true, "updated_assets": asset_ids.len(), "tags": tag_names }), summary))
        }
        "manage_collection" => {
            let conn = open_conn()?;
            let now = utc_now_iso();
            let cname = args["collection_name"].as_str().unwrap_or("").trim().to_string();
            if cname.is_empty() {
                bail!("collection_name 不能为空");
            }
            let desc = args.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let action = args.get("action").and_then(|v| v.as_str()).unwrap_or("add");
            let asset_ids: Vec<i64> = args["asset_ids"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                .unwrap_or_default();

            conn.execute(
                "INSERT OR IGNORE INTO collections (name, description, color, created_at) VALUES (?1,?2,'#A78BFA',?3)",
                params![cname, desc, now],
            )?;
            let col_id: i64 = conn.query_row("SELECT id FROM collections WHERE name = ?1", [&cname], |r| r.get(0))?;
            for aid in &asset_ids {
                if action == "remove" {
                    conn.execute("DELETE FROM collection_assets WHERE collection_id = ?1 AND asset_id = ?2", params![col_id, aid])?;
                } else {
                    conn.execute(
                        "INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, sort_order, added_at) VALUES (?1,?2,0,?3)",
                        params![col_id, aid, now],
                    )?;
                }
            }
            let summary = format!("合集「{}」{} {} 项资产", cname, if action == "remove" { "移出" } else { "加入" }, asset_ids.len());
            Ok((json!({ "ok": true, "collection_id": col_id, "collection_name": cname, "count": asset_ids.len() }), summary))
        }
        "update_assets_meta" => {
            let conn = open_conn()?;
            let now = utc_now_iso();
            let asset_ids: Vec<i64> = args["asset_ids"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                .unwrap_or_default();
            for aid in &asset_ids {
                if let Some(st) = args.get("status").and_then(|v| v.as_str()) {
                    conn.execute("UPDATE assets SET status=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![st, now, aid])?;
                }
                if let Some(r) = args.get("rating").and_then(|v| v.as_i64()) {
                    conn.execute("UPDATE assets SET rating=?1, updated_at=?2 WHERE id=?3", params![r.clamp(0, 5), now, aid])?;
                }
                if let Some(at) = args.get("asset_type").and_then(|v| v.as_str()) {
                    conn.execute("UPDATE assets SET asset_type=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![at, now, aid])?;
                }
                if let Some(note) = args.get("iteration_note").and_then(|v| v.as_str()) {
                    conn.execute("UPDATE assets SET iteration_note=?1, updated_at=?2 WHERE id=?3", params![note, now, aid])?;
                }
                if let Some(cids) = args.get("add_character_ids").and_then(|v| v.as_array()) {
                    for cid in cids.iter().filter_map(|x| x.as_i64()) {
                        conn.execute("INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1,?2)", params![aid, cid])?;
                    }
                }
            }
            sync_fts_for_assets(&conn, &asset_ids)?;
            let summary = format!("批量更新 {} 项资产属性", asset_ids.len());
            Ok((json!({ "ok": true, "updated": asset_ids.len() }), summary))
        }
        "stage_for_deletion" => {
            let asset_ids: Vec<i64> = args["asset_ids"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                .unwrap_or_default();
            let reason = args.get("reason").and_then(|v| v.as_str()).unwrap_or("Agent 建议淘汰");
            let res = stage_assets_for_deletion(&asset_ids, reason, actor)?;
            let cnt = res["staged_count"].as_u64().unwrap_or(0);
            let summary = format!("安全移入待删除文件夹（99_待删除）{} 项，待用户亲自审阅", cnt);
            Ok((res, summary))
        }
        _ => bail!("未知工具: {}", name),
    }
}

fn build_system_prompt(lang: &str, preset: &str) -> String {
    let lang_instr = match lang {
        "en" => "Reply concisely in English.",
        "ja" => "簡潔な日本語で回答してください。",
        _ => "回复用简洁中文。",
    };
    let domain_ctx = match preset {
        "fashion" => "当前工作区模式为「服装设计」：关注服装品类、版型廓形、面料肌理、季节、配色与工艺标签。",
        "product" => "当前工作区模式为「产品/工业设计」：关注产品形态、CMF 材质工艺、渲染稿/结构稿与竞品参考。",
        "architecture" => "当前工作区模式为「建筑/室内设计」：关注空间类型、设计风格、软装/硬装、光影与材质贴图。",
        "level_design" => "当前工作区模式为「游戏地编/关卡美术」：关注生态群落、场景氛围、光照参考、白盒与精模资产。",
        "universal" => "当前工作区模式为「通用多媒体资产库」：覆盖图片、视频、音频、文档、矢量与 3D 资产的整理归类。",
        _ => "当前工作区模式为「动漫/OC 创作」：关注角色设定表、场景壁纸、V1→V5 演进版本与 Prompt 溯源。",
    };
    format!(
        "你是 Asset Studio 的本地多媒体资产库 AI 管家。\n{}\n硬性规则：\n1. 先查询再操作：批量修改或清理前，务必先调用 get_library_overview 或 search_assets 确认准确 ID。\n2. 安全删除铁律：你绝对没有真删除权限；若用户要求删除/清理废稿或冗余文件，只能调用 stage_for_deletion 将文件移入待删除隔离区（99_待删除 / .studio-trash），绝不执行真删除，并在回复中明确告知用户可随时一键还原。\n3. {} 清晰列出执行的操作与涉及的资产数量。",
        domain_ctx, lang_instr
    )
}

pub async fn run_agent_chat(
    message: String,
    provider_id: Option<i64>,
    history: Vec<AgentChatMessage>,
    lang: String,
    workspace_preset: String,
) -> Result<AgentChatResp> {
    let prov = tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        get_provider_with_secret(&conn, provider_id)
    })
    .await??;

    let Some((_pid, prov_name, api_format, base_url, model, api_key)) = prov else {
        bail!("尚未配置激活的 AI 模型提供商，请先在「API 配置」中填入 API Key");
    };
    if api_key.trim().is_empty() && !base_url.contains("127.0.0.1") && !base_url.contains("localhost") {
        bail!("当前模型「{}」尚未填写 API Key，请点击右上角齿轮先填入 Key", prov_name);
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .build()?;
    let mut traces: Vec<AgentToolTrace> = Vec::new();
    let actor = format!("AI:{}", prov_name);
    let sys_prompt = build_system_prompt(&lang, &workspace_preset);

    if api_format == "anthropic" {
        let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
        let mut msgs: Vec<Value> = history
            .into_iter()
            .filter(|m| m.role == "user" || m.role == "assistant")
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect();
        msgs.push(json!({ "role": "user", "content": message }));

        for _step in 0..6 {
            let body = json!({
                "model": model,
                "max_tokens": 2048,
                "system": sys_prompt,
                "tools": tool_definitions_anthropic(),
                "messages": msgs
            });
            let resp = client
                .post(&url)
                .header("x-api-key", api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .json(&body)
                .send()
                .await?;
            let status = resp.status();
            let data: Value = resp.json().await?;
            if !status.is_success() {
                bail!("Anthropic API 错误 ({}): {}", status, data);
            }

            let blocks = data["content"].as_array().cloned().unwrap_or_default();
            let mut text_parts = Vec::new();
            let mut tool_uses = Vec::new();
            for b in &blocks {
                match b["type"].as_str() {
                    Some("text") => {
                        if let Some(t) = b["text"].as_str() {
                            text_parts.push(t.to_string());
                        }
                    }
                    Some("tool_use") => tool_uses.push(b.clone()),
                    _ => {}
                }
            }

            if tool_uses.is_empty() {
                return Ok(AgentChatResp {
                    reply: text_parts.join("\n"),
                    provider_name: prov_name,
                    model,
                    tool_traces: traces,
                });
            }

            msgs.push(json!({ "role": "assistant", "content": blocks }));
            let mut tool_results = Vec::new();
            for tu in tool_uses {
                let tid = tu["id"].as_str().unwrap_or("").to_string();
                let tname = tu["name"].as_str().unwrap_or("").to_string();
                let targs = tu["input"].clone();
                let actor_c = actor.clone();
                let tname_c = tname.clone();
                let targs_c = targs.clone();
                let exec = tokio::task::spawn_blocking(move || execute_tool(&tname_c, &targs_c, &actor_c)).await?;
                let (val, summary) = match exec {
                    Ok(v) => v,
                    Err(e) => (json!({ "error": e.to_string() }), format!("失败: {}", e)),
                };
                traces.push(AgentToolTrace {
                    tool: tname,
                    args: targs,
                    result_summary: summary,
                });
                tool_results.push(json!({
                    "type": "tool_result",
                    "tool_use_id": tid,
                    "content": val.to_string()
                }));
            }
            msgs.push(json!({ "role": "user", "content": tool_results }));
        }

        return Ok(AgentChatResp {
            reply: "已达到最大工具调用轮次，操作记录见上方轨迹。".to_string(),
            provider_name: prov_name,
            model,
            tool_traces: traces,
        });
    }

    // OpenAI-compatible protocol (GPT, Gemini, DeepSeek, Kimi, GLM, MiniMax, OpenCode/OpenRouter)
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let mut msgs: Vec<Value> = vec![json!({ "role": "system", "content": sys_prompt })];
    for m in history {
        if m.role == "user" || m.role == "assistant" {
            msgs.push(json!({ "role": m.role, "content": m.content }));
        }
    }
    msgs.push(json!({ "role": "user", "content": message }));

    for _step in 0..6 {
        let body = json!({
            "model": model,
            "messages": msgs,
            "tools": tool_definitions_openai(),
            "tool_choice": "auto"
        });
        let mut req_builder = client.post(&url).json(&body);
        if !api_key.trim().is_empty() {
            req_builder = req_builder.bearer_auth(api_key.trim());
        }
        let resp = req_builder.send().await?;
        let status = resp.status();
        let data: Value = resp.json().await?;
        if !status.is_success() {
            bail!("API 错误 ({}): {}", status, data);
        }

        let choice_msg = data["choices"][0]["message"].clone();
        let tool_calls = choice_msg["tool_calls"].as_array().cloned().unwrap_or_default();
        if tool_calls.is_empty() {
            let reply = choice_msg["content"].as_str().unwrap_or("").to_string();
            return Ok(AgentChatResp {
                reply,
                provider_name: prov_name,
                model,
                tool_traces: traces,
            });
        }

        msgs.push(choice_msg);
        for tc in tool_calls {
            let cid = tc["id"].as_str().unwrap_or("").to_string();
            let tname = tc["function"]["name"].as_str().unwrap_or("").to_string();
            let raw_args = tc["function"]["arguments"].as_str().unwrap_or("{}");
            let targs: Value = serde_json::from_str(raw_args).unwrap_or_else(|_| json!({}));

            let actor_c = actor.clone();
            let tname_c = tname.clone();
            let targs_c = targs.clone();
            let exec = tokio::task::spawn_blocking(move || execute_tool(&tname_c, &targs_c, &actor_c)).await?;
            let (val, summary) = match exec {
                Ok(v) => v,
                Err(e) => (json!({ "error": e.to_string() }), format!("失败: {}", e)),
            };
            traces.push(AgentToolTrace {
                tool: tname,
                args: targs,
                result_summary: summary,
            });
            msgs.push(json!({
                "role": "tool",
                "tool_call_id": cid,
                "content": val.to_string()
            }));
        }
    }

    Ok(AgentChatResp {
        reply: "已完成多步工具调用，请查看上方执行记录。".to_string(),
        provider_name: prov_name,
        model,
        tool_traces: traces,
    })
}

/// Multimodal Vision Auto-Tagger: analyzes image visual elements and writes into the separated `asset_ai_tags` table.
pub async fn vision_tag_asset(
    asset_id: i64,
    provider_id: Option<i64>,
    lang: String,
    workspace_preset: String,
) -> Result<Value> {
    let (prov, thumb_rel, primary_path) = tokio::task::spawn_blocking(move || -> Result<_> {
        let conn = open_conn()?;
        let prov = get_provider_with_secret(&conn, provider_id)?;
        let (tr, pp): (String, String) = conn.query_row(
            "SELECT thumb_rel, primary_path FROM assets WHERE id = ?1 AND is_removed = 0",
            [asset_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok((prov, tr, pp))
    })
    .await??;

    let Some((_pid, prov_name, api_format, base_url, model, api_key)) = prov else {
        bail!("尚未配置激活的 AI 模型提供商，请先在「AI 管家 → 模型 API」中配置支持识图的模型");
    };
    if api_key.trim().is_empty() && !base_url.contains("127.0.0.1") && !base_url.contains("localhost") {
        bail!("当前模型「{}」尚未填写 API Key，请先在「AI 管家 → 模型 API」填写", prov_name);
    }

    let sharded = if thumb_rel.len() >= 4 {
        thumb_dir().join(&thumb_rel[0..2]).join(&thumb_rel[2..4]).join(&thumb_rel)
    } else {
        thumb_dir().join(&thumb_rel)
    };
    let flat = thumb_dir().join(&thumb_rel);
    let (img_bytes, mime) = if !thumb_rel.is_empty() && sharded.exists() {
        (std::fs::read(&sharded)?, "image/webp")
    } else if !thumb_rel.is_empty() && flat.exists() {
        (std::fs::read(&flat)?, "image/webp")
    } else {
        let p = PathBuf::from(&primary_path);
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("png").to_ascii_lowercase();
        let m = match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            _ => "image/png",
        };
        (std::fs::read(&p)?, m)
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&img_bytes);

    let lang_hint = match lang.as_str() {
        "en" => "Output concise English visual tags.",
        "ja" => "簡潔な日本語の視覚タグを出力してください。",
        _ => "请输出简洁的简体中文视觉元素标签。",
    };
    let domain_hint = match workspace_preset.as_str() {
        "fashion" => "重点识别：服装品类、廓形版型、面料材质、色彩搭配、季节风格、工艺细节。",
        "architecture" => "重点识别：空间类型、室内/建筑风格、主材饰面、家具软装、灯光氛围。",
        "product" => "重点识别：产品形态、CMF材质、表面工艺、使用场景、设计风格。",
        "level_design" => "重点识别：生态群落、地形建筑、光照时段、天气氛围、场景道具。",
        _ => "重点识别：画面主体、发型/服饰/道具、场景环境、光线氛围、画风构图。",
    };
    let prompt = format!(
        "请仔细观察这张图片，提取 5 到 10 个精准、简短（2~6字）的视觉元素标签。{} {}\n严格只输出一个 JSON 字符串数组，例如 [\"海边\", \"逆光\", \"复古相机\"]，不要输出任何解释或代码块标记。",
        domain_hint, lang_hint
    );

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()?;

    let raw_text = if api_format == "anthropic" {
        let url = format!("{}/v1/messages", base_url.trim_end_matches('/'));
        let body = json!({
            "model": model,
            "max_tokens": 512,
            "messages": [{
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": { "type": "base64", "media_type": mime, "data": b64 }
                    },
                    { "type": "text", "text": prompt }
                ]
            }]
        });
        let resp = client
            .post(&url)
            .header("x-api-key", api_key.trim())
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await?;
        let st = resp.status();
        let data: Value = resp.json().await?;
        if !st.is_success() {
            bail!("Anthropic 识图错误 ({}): {}", st, data);
        }
        data["content"][0]["text"].as_str().unwrap_or("[]").to_string()
    } else {
        let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
        let data_url = format!("data:{};base64,{}", mime, b64);
        let body = json!({
            "model": model,
            "messages": [{
                "role": "user",
                "content": [
                    { "type": "text", "text": prompt },
                    { "type": "image_url", "image_url": { "url": data_url } }
                ]
            }],
            "max_tokens": 512
        });
        let mut rb = client.post(&url).json(&body);
        if !api_key.trim().is_empty() {
            rb = rb.bearer_auth(api_key.trim());
        }
        let resp = rb.send().await?;
        let st = resp.status();
        let data: Value = resp.json().await?;
        if !st.is_success() {
            bail!("Vision API 错误 ({}): {}", st, data);
        }
        data["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("[]")
            .to_string()
    };

    let cleaned = raw_text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let parsed_tags: Vec<String> = serde_json::from_str::<Vec<String>>(cleaned).unwrap_or_else(|_| {
        cleaned
            .trim_matches(|c| c == '[' || c == ']')
            .split([',', '，', '\n'])
            .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
            .filter(|s| !s.is_empty() && s.len() <= 32)
            .collect()
    });

    let model_label = format!("{}:{}", prov_name, model);
    let saved_tags = tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let mut inserted = Vec::new();
        for tn in parsed_tags.into_iter().take(12) {
            let clean = tn.trim().to_string();
            if clean.is_empty() {
                continue;
            }
            conn.execute(
                "INSERT OR IGNORE INTO asset_ai_tags (asset_id, name, confidence, status, model_name, created_at) VALUES (?1,?2,0.9,'pending',?3,?4)",
                params![asset_id, clean, model_label, now],
            )?;
            inserted.push(clean);
        }
        sync_fts_for_asset(&conn, asset_id)?;
        Ok(inserted)
    })
    .await??;

    Ok(json!({
        "ok": true,
        "asset_id": asset_id,
        "tags": saved_tags
    }))
}
