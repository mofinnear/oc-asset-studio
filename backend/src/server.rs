use axum::{
    extract::{Path as AxumPath, Query, Request, State},
    http::{header, HeaderName, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, delete, get, patch, post},
    Json, Router,
};
use crate::agent::{
    execute_tool, restore_pending_delete, run_agent_chat, stage_assets_for_deletion,
    stage_assets_for_deletion_with_options, tool_definitions_openai, vision_tag_asset,
};
use crate::config::{
    build_pack_script, dist_dir, find_python, host, is_document_ext, output_root, port, thumb_dir,
};
use crate::db::{
    delete_scan_root, extension_counts, get_asset_detail, get_lineage_graph, get_summary, init_db,
    list_agent_providers, list_ai_tags_summary, list_characters, list_collections, list_packs,
    list_pending_deletes, list_scan_roots, list_tags, list_template_entities,
    list_asset_facets, list_workspace_templates, open_conn, query_assets, rollback_canonical_asset,
    scan_root_asset_stats, scan_roots_asset_stats, set_canonical_asset, sync_fts_for_asset,
    sync_fts_for_assets, toggle_workspace_template, update_scan_root, utc_now_iso, AssetFilter,
};
use crate::document_text::extract_document_text;
use crate::drag_import::import_paths;
use crate::fs_browser::{
    add_folder_to_library, annotate_fs_file, batch_rename_fs_entries, browse_directory_with_options,
    copy_fs_entries, duplicate_fs_entry, export_directory_manifest, get_or_create_fs_thumb,
    list_os_roots, move_fs_entries, open_path_with_os, rename_fs_entry, reveal_path_in_os,
    stage_delete_fs_file, validate_safe_filename, BatchRenameItem, FsAnnotateReq,
};
use crate::models::{
    AddAiTagReq, AddLineageReq, AddPromptReq, AddScanRootReq, AgentChatReq, BatchAiTagReq,
    BatchClaimReq, BatchUpdateReq, BuildPackReq, CollectionAssetsReq, CreateCollectionReq,
    CreateTagReq, EntityAssetsReq, ExportCollectionReq, SafeRemoveReq, SaveAgentProviderReq,
    SaveAssetCustomFieldsReq, SaveEntityReq, SaveTemplateReq, StageDeleteReq, ToggleTemplateReq,
    TriggerAiTagReq, TriggerScanReq, UpdateAiTagReq, UpdateAssetReq, UpdateScanRootReq,
};
use crate::provenance;
use crate::provenance_html;
use crate::path_utils::{canonicalize_clean, path_key};
use crate::reconcile::{
    reconcile_disk_state, spawn_startup_reconcile, DEFAULT_TIMEOUT, SCAN_HOOK_TIMEOUT,
};
use crate::scanner::{auto_classify_character_assets, run_scan};
use crate::sync::{
    delete_sync_profile, get_nas_backup_state, list_sync_profiles, pull_encrypted_sync,
    push_encrypted_sync, run_nas_backup_now, save_nas_backup_config, save_sync_profile,
    NasBackupConfig, RunSyncReq, SaveSyncProfileReq,
};
use crate::trash;
use crate::worlds::{
    add_character_relation, add_world_location, delete_character_relation, delete_world,
    delete_world_location, get_character_world_context, get_world_detail, list_all_world_locations,
    list_worlds, save_world, update_world_member, SaveLocationReq, SaveRelationReq, SaveWorldReq,
    WorldMemberReq,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::process::Command;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};

fn err_resp(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}

fn db_err_resp(err: impl ToString) -> Response {
    let raw = err.to_string();
    if raw.contains("UNIQUE constraint failed") {
        err_resp(StatusCode::CONFLICT, "资源已存在或存在唯一约束冲突")
    } else if raw.contains("FOREIGN KEY constraint failed")
        || raw.contains("NOT NULL constraint failed")
        || raw.contains("CHECK constraint failed")
    {
        err_resp(
            StatusCode::BAD_REQUEST,
            "请求参数不满足数据约束或关联对象不存在",
        )
    } else if raw.contains("Query returned no rows") {
        err_resp(StatusCode::NOT_FOUND, "请求的资源不存在")
    } else {
        err_resp(StatusCode::INTERNAL_SERVER_ERROR, raw)
    }
}

fn row_exists(conn: &rusqlite::Connection, table: &str, id: i64) -> anyhow::Result<bool> {
    let sql = format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)");
    Ok(conn.query_row(&sql, [id], |r| r.get::<_, i64>(0))? != 0)
}

async fn api_summary() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        get_summary(&conn)
    })
    .await
    {
        Ok(Ok(s)) => Json(s).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_characters() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_characters(&conn)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct SetCharacterCoverBody {
    asset_id: i64,
}

async fn api_set_character_cover(
    AxumPath(id): AxumPath<i64>,
    Json(body): Json<SetCharacterCoverBody>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<String>> {
        let conn = open_conn()?;
        let character_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM characters WHERE id = ?1)",
            [id],
            |r| r.get::<_, i64>(0),
        )? != 0;
        if !character_exists {
            return Ok(Some("角色不存在".to_string()));
        }
        let asset_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = ?1)",
            [body.asset_id],
            |r| r.get::<_, i64>(0),
        )? != 0;
        if !asset_exists {
            return Ok(Some("资产不存在".to_string()));
        }
        conn.execute(
            "UPDATE characters SET canonical_asset_id = ?1 WHERE id = ?2",
            params![body.asset_id, id],
        )?;
        Ok(None)
    })
    .await
    {
        Ok(Ok(None)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(Some(message))) => err_resp(StatusCode::NOT_FOUND, message),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_auto_classify_character(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || auto_classify_character_assets(id)).await {
        Ok(Ok((checked, updated))) => {
            Json(json!({ "ok": true, "checked": checked, "updated": updated })).into_response()
        }
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct CreateTopicBody {
    name: String,
    description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdateTopicBody {
    name: Option<String>,
    description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TopicAddAssetsBody {
    asset_ids: Vec<i64>,
}

#[derive(Debug, Deserialize)]
struct UpdateTopicAssetBody {
    version_num: Option<i64>,
    note: Option<String>,
}

async fn api_list_character_topics(AxumPath(char_id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<Value>> {
        let conn = open_conn()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT t.id, t.character_id, t.name, t.description, t.created_at, t.updated_at,
                   (SELECT COUNT(*) FROM topic_assets ta JOIN assets a ON a.id = ta.asset_id
                    WHERE ta.topic_id = t.id AND a.is_removed = 0 AND a.on_disk = 1) AS cnt,
                   (SELECT a.thumb_rel FROM topic_assets ta JOIN assets a ON a.id = ta.asset_id
                    WHERE ta.topic_id = t.id AND a.is_removed = 0 AND a.on_disk = 1
                    ORDER BY ta.version_num DESC, ta.added_at DESC LIMIT 1) AS cover_thumb
            FROM topics t
            WHERE t.character_id = ?1
            ORDER BY t.updated_at DESC, t.id DESC
            "#,
        )?;
        let mut rows = stmt.query([char_id])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            let cover_rel: Option<String> = r.get(7)?;
            let cover_url = cover_rel
                .filter(|s| !s.is_empty())
                .map(|s| format!("/media/thumb/{}", s));
            out.push(json!({
                "id": r.get::<_, i64>(0)?,
                "character_id": r.get::<_, i64>(1)?,
                "name": r.get::<_, String>(2)?,
                "description": r.get::<_, String>(3)?,
                "created_at": r.get::<_, String>(4)?,
                "updated_at": r.get::<_, String>(5)?,
                "asset_count": r.get::<_, i64>(6)?,
                "cover_thumb": cover_url,
            }));
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_create_character_topic(
    AxumPath(char_id): AxumPath<i64>,
    Json(body): Json<CreateTopicBody>,
) -> Response {
    let name = body.name.trim().to_string();
    if name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "题材名称不能为空");
    }
    let desc = body.description.unwrap_or_default().trim().to_string();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<i64> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO topics (character_id, name, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![char_id, name, desc, now, now],
        )?;
        Ok(conn.last_insert_rowid())
    })
    .await
    {
        Ok(Ok(id)) => Json(json!({ "ok": true, "id": id })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_update_topic(AxumPath(id): AxumPath<i64>, Json(body): Json<UpdateTopicBody>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        if let Some(ref name) = body.name {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                conn.execute("UPDATE topics SET name = ?1, updated_at = ?2 WHERE id = ?3", params![trimmed, now, id])?;
            }
        }
        if let Some(ref desc) = body.description {
            conn.execute(
                "UPDATE topics SET description = ?1, updated_at = ?2 WHERE id = ?3",
                params![desc.trim(), now, id],
            )?;
        }
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_topic(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected = conn.execute("DELETE FROM topics WHERE id = ?1", [id])?;
        Ok(affected > 0)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_asset_topics(AxumPath(asset_id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<Value>> {
        let conn = open_conn()?;
        let mut t_stmt = conn.prepare(
            r#"
            SELECT t.id, t.character_id, t.name, t.description, t.created_at, t.updated_at
            FROM topic_assets ta
            JOIN topics t ON t.id = ta.topic_id
            WHERE ta.asset_id = ?1
            ORDER BY t.updated_at DESC, t.id DESC
            "#,
        )?;
        let mut t_rows = t_stmt.query([asset_id])?;
        let mut topic_list: Vec<(i64, i64, String, String, String, String)> = Vec::new();
        while let Some(r) = t_rows.next()? {
            topic_list.push((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ));
        }

        let mut e_stmt = conn.prepare(
            r#"
            SELECT ta.asset_id, ta.version_num, ta.note, ta.added_at,
                   a.filename, a.primary_path, a.thumb_rel, a.width, a.height,
                   COALESCE(a.sha256, ''), COALESCE(a.created_at, '')
            FROM topic_assets ta
            JOIN assets a ON a.id = ta.asset_id
            WHERE ta.topic_id = ?1 AND a.is_removed = 0 AND a.on_disk = 1
            ORDER BY ta.version_num ASC, ta.added_at ASC, ta.asset_id ASC
            "#,
        )?;

        let mut out = Vec::new();
        for (tid, cid, name, desc, created_at, updated_at) in topic_list {
            let mut e_rows = e_stmt.query([tid])?;
            let mut entries = Vec::new();
            while let Some(er) = e_rows.next()? {
                let aid: i64 = er.get(0)?;
                let thumb_rel: String = er.get::<_, Option<String>>(6)?.unwrap_or_default();
                entries.push(json!({
                    "asset_id": aid,
                    "version_num": er.get::<_, i64>(1)?,
                    "note": er.get::<_, String>(2)?,
                    "added_at": er.get::<_, String>(3)?,
                    "filename": er.get::<_, String>(4)?,
                    "primary_path": er.get::<_, String>(5)?,
                    "thumb_url": if thumb_rel.is_empty() { format!("/media/raw/{}", aid) } else { format!("/media/thumb/{}", thumb_rel) },
                    "raw_url": format!("/media/raw/{}", aid),
                    "width": er.get::<_, i64>(7)?,
                    "height": er.get::<_, i64>(8)?,
                    "sha256": er.get::<_, String>(9)?,
                    "created_at": er.get::<_, String>(10)?,
                }));
            }
            out.push(json!({
                "id": tid,
                "character_id": cid,
                "name": name,
                "description": desc,
                "created_at": created_at,
                "updated_at": updated_at,
                "entries": entries,
            }));
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_topic_assets(AxumPath(topic_id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<Value>> {
        let conn = open_conn()?;
        let mut stmt = conn.prepare(
            r#"
            SELECT ta.asset_id, ta.version_num, ta.note, ta.added_at,
                   a.filename, a.primary_path, a.thumb_rel, a.width, a.height,
                   COALESCE(a.sha256, ''), COALESCE(a.created_at, '')
            FROM topic_assets ta
            JOIN assets a ON a.id = ta.asset_id
            WHERE ta.topic_id = ?1 AND a.is_removed = 0 AND a.on_disk = 1
            ORDER BY ta.version_num ASC, ta.added_at ASC, ta.asset_id ASC
            "#,
        )?;
        let mut rows = stmt.query([topic_id])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            let aid: i64 = r.get(0)?;
            let thumb_rel: String = r.get::<_, Option<String>>(6)?.unwrap_or_default();
            out.push(json!({
                "asset_id": aid,
                "version_num": r.get::<_, i64>(1)?,
                "note": r.get::<_, String>(2)?,
                "added_at": r.get::<_, String>(3)?,
                "filename": r.get::<_, String>(4)?,
                "primary_path": r.get::<_, String>(5)?,
                "thumb_url": if thumb_rel.is_empty() { format!("/media/raw/{}", aid) } else { format!("/media/thumb/{}", thumb_rel) },
                "raw_url": format!("/media/raw/{}", aid),
                "width": r.get::<_, i64>(7)?,
                "height": r.get::<_, i64>(8)?,
                "sha256": r.get::<_, String>(9)?,
                "created_at": r.get::<_, String>(10)?,
            }));
        }
        Ok(out)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn html_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn api_export_topic_report(AxumPath(topic_id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<(String, String)> {
        use base64::Engine as _;
        let conn = open_conn()?;
        let (topic_name, topic_desc, created_at, char_code, char_name): (String, String, String, String, String) = conn
            .query_row(
                r#"
                SELECT t.name, t.description, t.created_at, COALESCE(c.code, ''), COALESCE(c.name_zh, '')
                FROM topics t
                LEFT JOIN characters c ON c.id = t.character_id
                WHERE t.id = ?1
                "#,
                [topic_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;

        let mut stmt = conn.prepare(
            r#"
            SELECT ta.asset_id, ta.version_num, ta.note, ta.added_at,
                   a.filename, a.primary_path, a.thumb_rel, a.width, a.height,
                   COALESCE(a.sha256, ''), COALESCE(a.created_at, '')
            FROM topic_assets ta
            JOIN assets a ON a.id = ta.asset_id
            WHERE ta.topic_id = ?1 AND a.is_removed = 0 AND a.on_disk = 1
            ORDER BY ta.version_num ASC, ta.added_at ASC, ta.asset_id ASC
            "#,
        )?;
        let mut rows = stmt.query([topic_id])?;
        let mut cards_html = String::new();
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            count += 1;
            let version_num: i64 = r.get(1)?;
            let note: String = r.get(2)?;
            let filename: String = r.get(4)?;
            let primary_path: String = r.get(5)?;
            let thumb_rel: String = r.get::<_, Option<String>>(6)?.unwrap_or_default();
            let width: i64 = r.get(7)?;
            let height: i64 = r.get(8)?;
            let sha256: String = r.get(9)?;
            let file_created: String = r.get(10)?;

            // 嵌入内联图片（优先已生成的缩略图保证体积适中且离网永不裂图）
            let mut data_uri = String::new();
            let mut try_paths: Vec<(PathBuf, &str)> = Vec::new();
            if !thumb_rel.is_empty() {
                if thumb_rel.len() >= 4 {
                    try_paths.push((
                        thumb_dir().join(&thumb_rel[0..2]).join(&thumb_rel[2..4]).join(&thumb_rel),
                        "image/webp",
                    ));
                }
                try_paths.push((thumb_dir().join(&thumb_rel), "image/webp"));
            }
            let raw_p = PathBuf::from(&primary_path);
            let raw_mime = match raw_p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                _ => "image/png",
            };
            try_paths.push((raw_p, raw_mime));
            for (p, mime) in try_paths {
                if let Ok(bytes) = std::fs::read(&p) {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                    data_uri = format!("data:{};base64,{}", mime, b64);
                    break;
                }
            }

            let note_block = if note.trim().is_empty() {
                "<span class=\"muted\">（本版未填写修改说明）</span>".to_string()
            } else {
                html_esc(&note).replace('\n', "<br/>")
            };

            cards_html.push_str(&format!(
                r#"<section class="step">
  <div class="step-head">
    <span class="ver">V{ver}</span>
    <span class="fname">{fname}</span>
    <span class="meta">{w}×{h} · 创建时间 {ctime}</span>
  </div>
  <div class="step-body">
    <div class="img-box">{img}</div>
    <div class="info-box">
      <div class="label">修改思路与改动记录</div>
      <div class="note">{note}</div>
      <div class="hash">SHA-256 指纹：<code>{sha}</code></div>
    </div>
  </div>
</section>"#,
                ver = version_num,
                fname = html_esc(&filename),
                w = width,
                h = height,
                ctime = html_esc(&file_created),
                img = if data_uri.is_empty() {
                    "<div class=\"muted\">（图片文件不可读）</div>".to_string()
                } else {
                    format!("<img src=\"{}\" alt=\"{}\" />", data_uri, html_esc(&filename))
                },
                note = note_block,
                sha = html_esc(&sha256),
            ));
        }

        let exported_at = utc_now_iso();
        let html = format!(
            r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>创作过程原创证明 · {tname}</title>
<style>
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; padding: 28px; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.6; }}
  .wrap {{ max-width: 960px; margin: 0 auto; background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px 32px; box-shadow: 0 8px 30px rgba(15,23,42,0.06); }}
  .top-actions {{ display: flex; justify-content: flex-end; gap: 10px; margin-bottom: 16px; }}
  .print-btn {{ padding: 8px 16px; border-radius: 8px; border: none; background: #0284c7; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }}
  .print-btn:hover {{ background: #0369a1; }}
  h1 {{ margin: 0 0 6px; font-size: 22px; }}
  .sub {{ font-size: 13px; color: #475569; margin-bottom: 14px; }}
  .desc {{ background: #f1f5f9; border-left: 4px solid #0284c7; padding: 12px 14px; border-radius: 6px; font-size: 13.5px; margin-bottom: 22px; }}
  .step {{ border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 16px; break-inside: avoid; page-break-inside: avoid; }}
  .step-head {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid #f1f5f9; }}
  .ver {{ background: #0f172a; color: #38bdf8; font-weight: 700; font-size: 12px; padding: 2px 9px; border-radius: 999px; font-family: monospace; }}
  .fname {{ font-weight: 600; font-size: 13.5px; }}
  .meta {{ margin-left: auto; font-size: 12px; color: #64748b; }}
  .step-body {{ display: flex; gap: 16px; align-items: flex-start; }}
  .img-box {{ width: 320px; flex-shrink: 0; background: #f1f5f9; border-radius: 8px; overflow: hidden; border: 1px solid #e2e8f0; }}
  .img-box img {{ width: 100%; display: block; object-fit: contain; }}
  .info-box {{ flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }}
  .label {{ font-size: 12px; font-weight: 700; color: #334155; }}
  .note {{ font-size: 13.5px; color: #1e293b; white-space: pre-wrap; }}
  .hash {{ margin-top: 8px; font-size: 11px; color: #64748b; word-break: break-all; }}
  .hash code {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #f1f5f9; padding: 2px 5px; border-radius: 4px; color: #334155; }}
  .muted {{ color: #94a3b8; font-style: italic; }}
  .foot {{ margin-top: 20px; padding-top: 12px; border-top: 1px solid #e2e8f0; font-size: 11.5px; color: #64748b; display: flex; justify-content: space-between; }}
  @media print {{
    body {{ background: #fff; padding: 0; }}
    .wrap {{ border: none; box-shadow: none; padding: 0; }}
    .top-actions {{ display: none; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <div class="top-actions">
    <button class="print-btn" onclick="window.print()">🖨️ 打印 / 保存为 PDF</button>
  </div>
  <h1>创作过程原创证明 · {tname}</h1>
  <div class="sub">所属角色：#{ccode} {cname} · 共 {cnt} 个演进版本 · 题材创建于 {tcreated}</div>
  {desc_html}
  {cards}
  <div class="foot">
    <span>由 OC Asset Studio 本地资产库生成（所有图片与 SHA-256 指纹均已内嵌）</span>
    <span>导出时间：{exported}</span>
  </div>
</div>
</body>
</html>"#,
            tname = html_esc(&topic_name),
            ccode = html_esc(&char_code),
            cname = html_esc(&char_name),
            cnt = count,
            tcreated = html_esc(&created_at),
            desc_html = if topic_desc.trim().is_empty() {
                String::new()
            } else {
                format!(
                    "<div class=\"desc\"><b>总体创作思路：</b>{}</div>",
                    html_esc(&topic_desc).replace('\n', "<br/>")
                )
            },
            cards = cards_html,
            exported = html_esc(&exported_at),
        );
        let safe_name = topic_name
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c > '\u{7f}' { c } else { '_' })
            .collect::<String>();
        Ok((html, format!("创作过程证明-{}.html", safe_name)))
    })
    .await
    {
        Ok(Ok((html, _fname))) => html_response(html, None),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_topic_assets(
    AxumPath(topic_id): AxumPath<i64>,
    Json(body): Json<TopicAddAssetsBody>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let mut next_ver: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version_num), 0) FROM topic_assets WHERE topic_id = ?1",
                [topic_id],
                |r| r.get(0),
            )
            .unwrap_or(0)
            + 1;
        let mut added = 0usize;
        for aid in body.asset_ids {
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM topic_assets WHERE topic_id = ?1 AND asset_id = ?2",
                    params![topic_id, aid],
                    |r| r.get(0),
                )
                .ok();
            if existing.is_some() {
                continue;
            }
            let init_note: String = conn
                .query_row(
                    "SELECT COALESCE(iteration_note, '') FROM assets WHERE id = ?1",
                    [aid],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            conn.execute(
                "INSERT INTO topic_assets (topic_id, asset_id, version_num, note, added_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![topic_id, aid, next_ver, init_note, now],
            )?;
            next_ver += 1;
            added += 1;
        }
        if added > 0 {
            conn.execute("UPDATE topics SET updated_at = ?1 WHERE id = ?2", params![now, topic_id])?;
        }
        Ok(added)
    })
    .await
    {
        Ok(Ok(added)) => Json(json!({ "ok": true, "added": added })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_update_topic_asset(
    AxumPath((topic_id, asset_id)): AxumPath<(i64, i64)>,
    Json(body): Json<UpdateTopicAssetBody>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        if let Some(v) = body.version_num {
            conn.execute(
                "UPDATE topic_assets SET version_num = ?1 WHERE topic_id = ?2 AND asset_id = ?3",
                params![v.max(1), topic_id, asset_id],
            )?;
        }
        if let Some(ref note) = body.note {
            let trimmed = note.trim();
            conn.execute(
                "UPDATE topic_assets SET note = ?1 WHERE topic_id = ?2 AND asset_id = ?3",
                params![trimmed, topic_id, asset_id],
            )?;
            conn.execute(
                "UPDATE assets SET iteration_note = ?1, updated_at = ?2 WHERE id = ?3",
                params![trimmed, now, asset_id],
            )?;
        }
        conn.execute("UPDATE topics SET updated_at = ?1 WHERE id = ?2", params![now, topic_id])?;
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct AgentTagSpec {
    name: String,
    group: Option<String>,
    color: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AgentIngestItem {
    path: String,
    version_num: Option<i64>,
    note: Option<String>,
    tags: Option<Vec<AgentTagSpec>>,
    prompt: Option<String>,
    shot_id: Option<String>,
    project_name: Option<String>,
    asset_type: Option<String>,
    stack_key: Option<String>,
    set_canonical: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct AgentIngestTopicBody {
    character_id: Option<i64>,
    character_code: Option<String>,
    character_name: Option<String>,
    topic_name: Option<String>,
    topic_description: Option<String>,
    project_name: Option<String>,
    shot_id: Option<String>,
    set_cover_path: Option<String>,
    items: Vec<AgentIngestItem>,
}

/// 面向外部 AI（Antigravity / Codex / Claude 等）的一站式归档接口：
/// 一次调用完成「图片入库 + 关联角色 + 自动建标签/打标签 + 自动建题材 + 按 V1..Vn 写入每版修改思路 + 可选设封面」。
async fn api_agent_ingest_topic(Json(body): Json<AgentIngestTopicBody>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();

        // 1. 解析目标角色（支持 character_id / character_code / character_name）
        let mut char_id: Option<i64> = body.character_id;
        if char_id.is_none() {
            if let Some(ref code) = body.character_code {
                let c = code.trim().trim_start_matches('#');
                if !c.is_empty() {
                    char_id = conn
                        .query_row(
                            "SELECT id FROM characters WHERE LOWER(code) = LOWER(?1) LIMIT 1",
                            [c],
                            |r| r.get(0),
                        )
                        .ok();
                }
            }
        }
        if char_id.is_none() {
            if let Some(ref cname) = body.character_name {
                let n = cname.trim();
                if !n.is_empty() {
                    char_id = conn
                        .query_row(
                            "SELECT id FROM characters WHERE name_zh = ?1 OR name_en = ?1 OR name_zh LIKE ?2 LIMIT 1",
                            params![n, format!("%{}%", n)],
                            |r| r.get(0),
                        )
                        .ok();
                }
            }
        }

        // 2. 若指定了 topic_name 且有目标角色，则查找或新建题材
        let mut topic_id: Option<i64> = None;
        if let (Some(cid), Some(ref tname)) = (char_id, &body.topic_name) {
            let trimmed = tname.trim();
            if !trimmed.is_empty() {
                let existing_tid: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM topics WHERE character_id = ?1 AND name = ?2 LIMIT 1",
                        params![cid, trimmed],
                        |r| r.get(0),
                    )
                    .ok();
                let tid = if let Some(id) = existing_tid {
                    if let Some(ref desc) = body.topic_description {
                        if !desc.trim().is_empty() {
                            conn.execute(
                                "UPDATE topics SET description = ?1, updated_at = ?2 WHERE id = ?3",
                                params![desc.trim(), now, id],
                            )?;
                        }
                    }
                    id
                } else {
                    conn.execute(
                        "INSERT INTO topics (character_id, name, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![cid, trimmed, body.topic_description.as_deref().unwrap_or("").trim(), now, now],
                    )?;
                    conn.last_insert_rowid()
                };
                topic_id = Some(tid);
            }
        }

        // 3. 逐条入库 + 绑定角色 + 打标签 + 归入题材与写入修改思路
        let mut processed = Vec::new();
        let mut affected_ids = Vec::new();
        for (idx, item) in body.items.iter().enumerate() {
            let p = PathBuf::from(item.path.trim());
            if !p.exists() {
                processed.push(json!({ "path": item.path, "ok": false, "error": "文件不存在" }));
                continue;
            }
            let aid = match crate::scanner::ensure_single_file_indexed(&p) {
                Ok(id) => id,
                Err(e) => {
                    processed.push(json!({ "path": item.path, "ok": false, "error": e.to_string() }));
                    continue;
                }
            };
            affected_ids.push(aid);

            if let Some(cid) = char_id {
                conn.execute(
                    "INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1, ?2)",
                    params![aid, cid],
                )?;
            }

            let ver = item.version_num.unwrap_or((idx + 1) as i64).max(1);
            let note = item.note.as_deref().unwrap_or("").trim();
            if !note.is_empty() {
                conn.execute(
                    "UPDATE assets SET iteration_note = ?1, version_num = ?2, updated_at = ?3 WHERE id = ?4",
                    params![note, ver, now, aid],
                )?;
            } else if item.version_num.is_some() {
                conn.execute(
                    "UPDATE assets SET version_num = ?1, updated_at = ?2 WHERE id = ?3",
                    params![ver, now, aid],
                )?;
            }
            let item_shot = item
                .shot_id
                .as_deref()
                .or(body.shot_id.as_deref())
                .unwrap_or("")
                .trim();
            if !item_shot.is_empty() {
                conn.execute(
                    "UPDATE assets SET shot_id = ?1, updated_at = ?2 WHERE id = ?3",
                    params![item_shot, now, aid],
                )?;
            }
            let item_proj = item
                .project_name
                .as_deref()
                .or(body.project_name.as_deref())
                .unwrap_or("")
                .trim();
            if !item_proj.is_empty() {
                conn.execute(
                    "UPDATE assets SET project_name = ?1, updated_at = ?2 WHERE id = ?3",
                    params![item_proj, now, aid],
                )?;
            }
            if let Some(ref atype) = item.asset_type {
                let at = atype.trim();
                if !at.is_empty() {
                    conn.execute(
                        "UPDATE assets SET asset_type = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
                        params![at, now, aid],
                    )?;
                }
            }
            if let Some(ref sk) = item.stack_key {
                let s = sk.trim();
                if !s.is_empty() {
                    conn.execute(
                        "UPDATE assets SET stack_key = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
                        params![s, now, aid],
                    )?;
                }
            }
            if item.set_canonical.unwrap_or(false) {
                let _ = set_canonical_asset(&conn, aid);
            }

            if let Some(ref pr) = item.prompt {
                let ptxt = pr.trim();
                if !ptxt.is_empty() {
                    let exists: Option<i64> = conn
                        .query_row(
                            "SELECT id FROM prompt_records WHERE asset_id = ?1 AND prompt_text = ?2 LIMIT 1",
                            params![aid, ptxt],
                            |r| r.get(0),
                        )
                        .ok();
                    if exists.is_none() {
                        conn.execute(
                            "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, seed, params_json, source_doc, created_at) VALUES (?1, ?2, '', 'ai-agent', '', '{}', 'agent-ingest', ?3)",
                            params![aid, ptxt, now],
                        )?;
                    }
                }
            }

            if let Some(ref tag_list) = item.tags {
                for ts in tag_list {
                    let tname = ts.name.trim();
                    if tname.is_empty() {
                        continue;
                    }
                    let grp = ts.group.as_deref().unwrap_or("通用").trim();
                    let grp = if grp.is_empty() { "通用" } else { grp };
                    let color = ts.color.as_deref().unwrap_or("#67E8F9").trim();
                    let tid: i64 = match conn.query_row(
                        "SELECT id FROM tags WHERE name = ?1 LIMIT 1",
                        [tname],
                        |r| r.get(0),
                    ) {
                        Ok(id) => id,
                        Err(_) => {
                            conn.execute(
                                "INSERT INTO tags (name, color, group_name, created_at) VALUES (?1, ?2, ?3, ?4)",
                                params![tname, color, grp, now],
                            )?;
                            conn.last_insert_rowid()
                        }
                    };
                    conn.execute(
                        "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                        params![aid, tid],
                    )?;
                }
            }

            if let Some(tid) = topic_id {
                conn.execute(
                    r#"
                    INSERT INTO topic_assets (topic_id, asset_id, version_num, note, added_at)
                    VALUES (?1, ?2, ?3, ?4, ?5)
                    ON CONFLICT(topic_id, asset_id) DO UPDATE SET
                        version_num = excluded.version_num,
                        note = CASE WHEN excluded.note != '' THEN excluded.note ELSE topic_assets.note END
                    "#,
                    params![tid, aid, ver, note, now],
                )?;
            }

            processed.push(json!({ "path": item.path, "ok": true, "asset_id": aid, "version_num": ver }));
        }

        // 4. 可选：设置角色封面首图
        if let (Some(cid), Some(ref cover_path)) = (char_id, &body.set_cover_path) {
            let cp = PathBuf::from(cover_path.trim());
            if cp.exists() {
                if let Ok(cover_aid) = crate::scanner::ensure_single_file_indexed(&cp) {
                    conn.execute(
                        "UPDATE characters SET canonical_asset_id = ?1, updated_at = ?2 WHERE id = ?3",
                        params![cover_aid, now, cid],
                    )?;
                }
            }
        }

        if !affected_ids.is_empty() {
            let _ = sync_fts_for_assets(&conn, &affected_ids);
        }

        Ok(json!({
            "ok": true,
            "character_id": char_id,
            "topic_id": topic_id,
            "processed_count": affected_ids.len(),
            "items": processed,
        }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_remove_topic_asset(AxumPath((topic_id, asset_id)): AxumPath<(i64, i64)>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "DELETE FROM topic_assets WHERE topic_id = ?1 AND asset_id = ?2",
            params![topic_id, asset_id],
        )?;
        conn.execute("UPDATE topics SET updated_at = ?1 WHERE id = ?2", params![now, topic_id])?;
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------- 创作过程档案（原创证明）

fn html_response(html: String, filename: Option<&str>) -> Response {
    let mut resp = html.into_response();
    let headers = resp.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    if let Some(name) = filename {
        if let Ok(v) = HeaderValue::from_str(&format!("attachment; filename=\"{}\"", name)) {
            headers.insert(header::CONTENT_DISPOSITION, v);
        }
    }
    resp
}

async fn api_provenance_overview() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        provenance::library_overview(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_sessions() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        provenance::list_sessions(&conn)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_characters() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        provenance::character_summaries(&conn)
    })
    .await
    {
        Ok(Ok(list)) => Json(list).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_character(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        provenance::character_detail(&conn, id)
    })
    .await
    {
        Ok(Ok(Some(detail))) => Json(detail).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, format!("角色 {} 不存在", id)),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_character_export(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        let detail = provenance::character_detail(&conn, id)?;
        let html = provenance_html::character_html(&conn, id)?;
        Ok::<(provenance::CharacterProvenanceDetail, String), anyhow::Error>(match (
            detail,
            html,
        ) {
            (Some(d), Some(h)) => (d, h),
            _ => {
                return Err(anyhow::anyhow!("角色 {} 不存在", id));
            }
        })
    })
    .await
    {
        Ok(Ok((detail, html))) => {
            let name = format!(
                "provenance-{}-{}.html",
                detail.summary.code.replace('/', "-"),
                detail.summary.slug.replace('/', "-")
            );
            html_response(html, Some(&name))
        }
        Ok(Err(e)) => err_resp(StatusCode::NOT_FOUND, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_export() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        provenance_html::library_html(&conn)
    })
    .await
    {
        Ok(Ok(html)) => {
            let stamp = chrono::Utc::now().format("%Y%m%d").to_string();
            html_response(html, Some(&format!("provenance-library-{}.html", stamp)))
        }
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_backfill() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        provenance::backfill(&conn, false)
    })
    .await
    {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_attach(Json(req): Json<provenance::AttachProcessReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        provenance::attach_process_entries(&conn, &req)
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_provenance_update_entry(
    AxumPath(asset_id): AxumPath<i64>,
    Json(req): Json<provenance::UpdateProcessEntryReq>,
) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        provenance::update_process_entry(&conn, asset_id, &req)
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_copy_asset_image(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let path: String = conn.query_row("SELECT primary_path FROM assets WHERE id = ?1", [id], |r| r.get(0))?;
        let p = std::path::Path::new(&path);
        if !p.exists() {
            return Err(anyhow::anyhow!("原图文件不存在: {}", path));
        }
        #[cfg(target_os = "macos")]
        {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            let (png_path, temp_created) = if ext == "png" {
                (path.clone(), false)
            } else {
                let img = image::open(p)?;
                let tmp = std::env::temp_dir().join(format!("oc-clip-{}-{}.png", id, chrono::Utc::now().timestamp_millis()));
                img.save_with_format(&tmp, image::ImageFormat::Png)?;
                (tmp.to_string_lossy().to_string(), true)
            };
            let escaped = png_path.replace('\\', "\\\\").replace('"', "\\\"");
            let script = format!("set the clipboard to (read (POSIX file \"{}\") as «class PNGf»)", escaped);
            let out = std::process::Command::new("osascript").args(["-e", &script]).output()?;
            if temp_created {
                let _ = std::fs::remove_file(&png_path);
            }
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                return Err(anyhow::anyhow!("写入剪贴板失败: {}", stderr.trim()));
            }
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        {
            Err(anyhow::anyhow!("当前系统暂不支持后端直接复制位图到剪贴板"))
        }
    })
    .await
    {
        Ok(Ok(())) => Json(serde_json::json!({"ok": true})).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct AssetsQuery {
    q: Option<String>,
    character_id: Option<i64>,
    tag_id: Option<i64>,
    ai_tag: Option<String>,
    collection_id: Option<i64>,
    smart_view: Option<String>,
    color: Option<String>,
    color_label: Option<String>,
    sort: Option<String>,
    entity_id: Option<i64>,
    media_kind: Option<String>,
    asset_type: Option<String>,
    style_line: Option<String>,
    engine: Option<String>,
    status: Option<String>,
    aspect_ratio: Option<String>,
    shot_id: Option<String>,
    project_name: Option<String>,
    is_canonical: Option<bool>,
    missing_only: Option<bool>,
    unclaimed_only: Option<bool>,
    collapse_stacks: Option<bool>,
    reviewed: Option<i64>,
    /// v1.10：业主取消勾选的扩展名，逗号分隔（例：txt,md）。
    ext_exclude: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

async fn api_assets(Query(q): Query<AssetsQuery>) -> Response {
    let filter = AssetFilter {
        q: q.q,
        character_id: q.character_id,
        tag_id: q.tag_id,
        ai_tag: q.ai_tag,
        collection_id: q.collection_id,
        smart_view: q.smart_view,
        color: q.color,
        color_label: q.color_label,
        sort: q.sort,
        entity_id: q.entity_id,
        media_kind: q.media_kind,
        asset_type: q.asset_type,
        style_line: q.style_line,
        engine: q.engine,
        status: q.status,
        aspect_ratio: q.aspect_ratio,
        shot_id: q.shot_id,
        project_name: q.project_name,
        is_canonical: q.is_canonical,
        missing_only: q.missing_only.unwrap_or(false),
        unclaimed_only: q.unclaimed_only.unwrap_or(false),
        collapse_stacks: q.collapse_stacks.unwrap_or(false),
        reviewed: q.reviewed,
        // v1.10：空串 = 什么都没排除（等价于不筛选）
        ext_exclude: q
            .ext_exclude
            .map(|s| {
                s.split(',')
                    .map(|x| x.trim().to_string())
                    .filter(|x| !x.is_empty())
                    .collect::<Vec<String>>()
            })
            .filter(|v: &Vec<String>| !v.is_empty()),
        limit: q.limit.unwrap_or(180),
        offset: q.offset.unwrap_or(0),
    };
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        query_assets(&conn, &filter)
    })
    .await
    {
        Ok(Ok((items, total))) => Json(json!({ "items": items, "total": total })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_asset_detail(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        get_asset_detail(&conn, id)
    })
    .await
    {
        Ok(Ok(Some(detail))) => Json(detail).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "资产不存在"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_asset_facets() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_asset_facets(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_set_canonical(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        set_canonical_asset(&conn, id)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_rollback_canonical(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        rollback_canonical_asset(&conn, id)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_update_asset(AxumPath(id): AxumPath<i64>, Json(req): Json<UpdateAssetReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<crate::models::AssetDetail>> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        if let Some(v) = req.asset_type {
            conn.execute("UPDATE assets SET asset_type=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        if let Some(v) = req.style_line {
            conn.execute("UPDATE assets SET style_line=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        if let Some(v) = req.engine {
            conn.execute("UPDATE assets SET engine=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        if let Some(v) = req.status {
            conn.execute("UPDATE assets SET status=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        if let Some(v) = req.rating {
            conn.execute("UPDATE assets SET rating=?1, updated_at=?2 WHERE id=?3", params![v.clamp(0, 5), now, id])?;
        }
        if let Some(v) = req.color_label {
            conn.execute("UPDATE assets SET color_label=?1, updated_at=?2 WHERE id=?3", params![v.trim(), now, id])?;
        }
        if let Some(v) = req.stack_key {
            conn.execute("UPDATE assets SET stack_key=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        if let Some(v) = req.shot_id {
            conn.execute("UPDATE assets SET shot_id=?1, updated_at=?2 WHERE id=?3", params![v.trim(), now, id])?;
        }
        if let Some(v) = req.project_name {
            conn.execute("UPDATE assets SET project_name=?1, updated_at=?2 WHERE id=?3", params![v.trim(), now, id])?;
        }
        if let Some(canon) = req.is_canonical {
            if canon {
                let _ = set_canonical_asset(&conn, id);
            } else {
                conn.execute("UPDATE assets SET is_canonical=0, updated_at=?1 WHERE id=?2", params![now, id])?;
            }
        }
        if let Some(v) = req.version_num {
            conn.execute("UPDATE assets SET version_num=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![v.max(1), now, id])?;
        }
        if let Some(v) = req.iteration_note {
            conn.execute("UPDATE assets SET iteration_note=?1, updated_at=?2 WHERE id=?3", params![v, now, id])?;
        }
        // v1.8 审阅标记：业主显式判定「保留 / 废弃」时置 1；撤销判定置 0。
        // 这里刻意不写 manual_locked：审阅标记与素材定稿状态互相独立。
        if let Some(v) = req.reviewed {
            conn.execute("UPDATE assets SET reviewed=?1, updated_at=?2 WHERE id=?3", params![v.clamp(0, 1), now, id])?;
        }
        if let Some(cids) = req.character_ids {
            conn.execute("DELETE FROM asset_characters WHERE asset_id = ?1", [id])?;
            for cid in cids {
                conn.execute("INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1, ?2)", params![id, cid])?;
            }
        }
        if let Some(tids) = req.tag_ids {
            conn.execute("DELETE FROM asset_tags WHERE asset_id = ?1", [id])?;
            for tid in tids {
                conn.execute("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)", params![id, tid])?;
            }
        }
        if let Some(col_ids) = req.collection_ids {
            conn.execute("DELETE FROM collection_assets WHERE asset_id = ?1", [id])?;
            for cid in col_ids {
                conn.execute("INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, sort_order, added_at) VALUES (?1, ?2, 0, ?3)", params![cid, id, now])?;
            }
        }
        sync_fts_for_asset(&conn, id)?;
        get_asset_detail(&conn, id)
    })
    .await
    {
        Ok(Ok(Some(detail))) => Json(detail).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "资产不存在"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_prompt(AxumPath(id): AxumPath<i64>, Json(req): Json<AddPromptReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<crate::models::AssetDetail>> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, seed, source_doc, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                id,
                req.prompt_text.trim(),
                req.negative_prompt.unwrap_or_default().trim(),
                req.model_name.unwrap_or_else(|| "manual".to_string()),
                req.seed.unwrap_or_default(),
                req.source_doc.unwrap_or_else(|| "ui-manual".to_string()),
                now
            ],
        )?;
        sync_fts_for_asset(&conn, id)?;
        get_asset_detail(&conn, id)
    })
    .await
    {
        Ok(Ok(Some(detail))) => Json(detail).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "资产不存在"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_safe_remove(AxumPath(id): AxumPath<i64>, Json(req): Json<SafeRemoveReq>) -> Response {
    let reason = if req.reason.trim().is_empty() {
        "OC Asset Studio 清理废稿".to_string()
    } else {
        req.reason.trim().to_string()
    };
    let remove_all_aliases = req.remove_all_aliases.unwrap_or(false);

    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<Value>> {
        let conn = open_conn()?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM assets WHERE id = ?1)",
            [id],
            |r| r.get::<_, i64>(0),
        )? != 0;
        if !exists {
            return Ok(None);
        }
        drop(conn);
        let staged = stage_assets_for_deletion_with_options(&[id], &reason, "user", remove_all_aliases)?;
        let staged_count = staged["staged_count"].as_u64().unwrap_or(0);
        Ok(Some(json!({
            "ok": true,
            "moved_files": staged_count,
            "safe_rm_output": "",
            "staged_count": staged_count,
            "staged": staged["staged"].clone(),
            "errors": staged["errors"].clone(),
            "notice": staged["notice"].clone()
        })))
    })
    .await
    {
        Ok(Ok(Some(result))) => Json(result).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "资产不存在"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_lineage(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        get_lineage_graph(&conn, id)
    })
    .await
    {
        Ok(Ok(g)) => Json(g).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_lineage(Json(req): Json<AddLineageReq>) -> Response {
    if req.parent_asset_id == req.child_asset_id {
        return err_resp(StatusCode::BAD_REQUEST, "不能将资产指向自身");
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,?3,?4,?5)",
            params![
                req.parent_asset_id,
                req.child_asset_id,
                req.relation_type,
                req.note.unwrap_or_default(),
                now
            ],
        )?;
        Ok(json!({ "ok": true }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_lineage(AxumPath(edge_id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected = conn.execute("DELETE FROM lineage_edges WHERE id = ?1", [edge_id])?;
        Ok(affected > 0)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_batch_claim(Json(req): Json<BatchClaimReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let count = req.asset_ids.len();
        for &aid in &req.asset_ids {
            if let Some(ref cids) = req.character_ids {
                for cid in cids {
                    conn.execute(
                        "INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1, ?2)",
                        params![aid, cid],
                    )?;
                }
            }
            if let Some(pid) = req.parent_asset_id {
                if pid != aid {
                    let rtype = req
                        .relation_type
                        .clone()
                        .unwrap_or_else(|| "ref_character".to_string());
                    conn.execute(
                        "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,?3,'批量认领',?4)",
                        params![pid, aid, rtype, now],
                    )?;
                }
            }
            if let Some(ref at) = req.asset_type {
                if !at.is_empty() {
                    conn.execute("UPDATE assets SET asset_type=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![at, now, aid])?;
                }
            }
            if let Some(ref st) = req.status {
                if !st.is_empty() {
                    conn.execute("UPDATE assets SET status=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![st, now, aid])?;
                }
            }
            if let Some(ref sk) = req.stack_key {
                if !sk.is_empty() {
                    conn.execute("UPDATE assets SET stack_key=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![sk, now, aid])?;
                }
            }
            if let Some(ref pt) = req.prompt_text {
                if !pt.trim().is_empty() {
                    conn.execute(
                        "INSERT INTO prompt_records (asset_id, prompt_text, model_name, source_doc, created_at) VALUES (?1,?2,'batch-claim','ui-batch-claim',?3)",
                        params![aid, pt.trim(), now],
                    )?;
                }
            }
        }
        sync_fts_for_assets(&conn, &req.asset_ids)?;
        Ok(count)
    })
    .await
    {
        Ok(Ok(updated)) => Json(json!({ "ok": true, "updated": updated })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_scan_roots() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_scan_roots(&conn)
    })
    .await
    {
        Ok(Ok(roots)) => Json(roots).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_scan_root(Json(req): Json<AddScanRootReq>) -> Response {
    let path = match canonicalize_clean(std::path::Path::new(req.path.trim())) {
        Ok(path) if path.is_dir() => path,
        _ => return err_resp(StatusCode::BAD_REQUEST, "目录不存在或不可读"),
    };
    let label = req
        .label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            path.file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "自定义目录".to_string())
        });
    let path_str = path.to_string_lossy().to_string();
    let wanted_key = path_key(&path_str);
    let recursive = req.recursive.unwrap_or(true);
    match tokio::task::spawn_blocking(move || -> anyhow::Result<(bool, i64)> {
        let conn = open_conn()?;
        let roots: Vec<(i64, String)> = {
            let mut stmt = conn.prepare("SELECT id, path FROM scan_roots ORDER BY id")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(|row| row.ok())
                .collect();
            rows
        };
        if let Some((id, _)) = roots.into_iter().find(|(_, existing)| path_key(existing) == wanted_key) {
            return Ok((false, id));
        }
        conn.execute(
            "INSERT INTO scan_roots (path, label, enabled, recursive) VALUES (?1, ?2, 1, ?3)",
            params![path_str, label, if recursive { 1 } else { 0 }],
        )?;
        Ok((true, conn.last_insert_rowid()))
    })
    .await
    {
        Ok(Ok((created, id))) => Json(json!({
            "ok": true,
            "created": created,
            "id": id,
            "message": if created { "已添加路径" } else { "这个路径已经在列表里了，没有重复添加" },
        }))
        .into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.10 路径设置：改启用状态 / 是否穿透子文件夹 / 显示名。
async fn api_update_scan_root(
    AxumPath(id): AxumPath<i64>,
    Json(req): Json<UpdateScanRootReq>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        update_scan_root(&conn, id, req.enabled, req.recursive, req.label)
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.10 路径设置：移除扫描根（只删扫描配置，已索引的素材不动）。
async fn api_delete_scan_root(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        if !row_exists(&conn, "scan_roots", id)? {
            return Ok(false);
        }
        delete_scan_root(&conn, id)?;
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.10 路径设置：这个扫描根下面已经索引了多少素材、按类型怎么分布。
async fn api_scan_root_stats(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<(i64, Vec<(String, i64)>)> {
        let conn = open_conn()?;
        let roots = list_scan_roots(&conn)?;
        let root = roots
            .into_iter()
            .find(|r| r.id == id)
            .ok_or_else(|| anyhow::anyhow!("扫描根不存在"))?;
        scan_root_asset_stats(&conn, &root.path)
    })
    .await
    {
        Ok(Ok((total, by_kind))) => {
            let items: Vec<serde_json::Value> = by_kind
                .into_iter()
                .map(|(k, n)| json!({ "media_kind": k, "count": n }))
                .collect();
            Json(json!({ "total": total, "by_kind": items })).into_response()
        }
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.12 路径设置：一次拿到所有扫描根的已索引统计。
///
/// v1.11 的路径面板打开时会为每个根各发一次 /api/scan-roots/{id}/stats，
/// 七十三条路径就是七十三个请求。这里合并成一次，统计口径与单根接口一致。
async fn api_scan_roots_stats() -> Response {
    match tokio::task::spawn_blocking(
        move || -> anyhow::Result<Vec<(i64, i64, Vec<(String, i64)>)>> {
            let conn = open_conn()?;
            let roots = list_scan_roots(&conn)?;
            let pairs: Vec<(i64, String)> = roots.into_iter().map(|r| (r.id, r.path)).collect();
            scan_roots_asset_stats(&conn, &pairs)
        },
    )
    .await
    {
        Ok(Ok(list)) => {
            let items: Vec<serde_json::Value> = list
                .into_iter()
                .map(|(id, total, by_kind)| {
                    let kinds: Vec<serde_json::Value> = by_kind
                        .into_iter()
                        .map(|(k, n)| json!({ "media_kind": k, "count": n }))
                        .collect();
                    json!({ "id": id, "total": total, "by_kind": kinds })
                })
                .collect();
            Json(json!({ "items": items })).into_response()
        }
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.10：素材库里到底有哪些扩展名、各有多少条（供筛选弹层勾选）。
async fn api_asset_extensions() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        extension_counts(&conn)
    })
    .await
    {
        Ok(Ok(list)) => {
            let items: Vec<serde_json::Value> = list
                .into_iter()
                .map(|(ext, n)| json!({ "ext": ext, "count": n }))
                .collect();
            Json(json!({ "items": items })).into_response()
        }
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_trigger_scan(body: Option<Json<TriggerScanReq>>) -> Response {
    // v1.10：可只扫某一个扫描根；不传 body 时扫全部启用的根（与旧行为一致）。
    let root_id = body.and_then(|Json(req)| req.root_id);
    match tokio::task::spawn_blocking(move || run_scan(root_id)).await {
        Ok(Ok(stats)) => {
            // v1.14：扫完立刻对账一次，把「磁盘上已经删掉、库里还留着」的素材隐藏掉。
            // 对账失败不影响扫描结果（扫描本身已经落库）。
            match tokio::task::spawn_blocking(|| reconcile_disk_state(SCAN_HOOK_TIMEOUT)).await {
                Ok(Ok(report)) => eprintln!(
                    "[reconcile] 扫描后对账：隐藏 {} 条，恢复 {} 条，可见 {} 项",
                    report.hidden, report.restored, report.visible_after
                ),
                Ok(Err(e)) => eprintln!("[reconcile] 扫描后对账未完成：{}", e),
                Err(e) => eprintln!("[reconcile] 扫描后对账任务异常：{}", e),
            }
            Json(stats).into_response()
        }
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// v1.14：手动「核对磁盘」——按磁盘上的真实情况，隐藏已经被删掉的素材。
async fn api_reconcile_assets() -> Response {
    match tokio::task::spawn_blocking(|| reconcile_disk_state(DEFAULT_TIMEOUT)).await {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_packs() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_packs(&conn)
    })
    .await
    {
        Ok(Ok(packs)) => Json(packs).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_build_pack(Json(req): Json<BuildPackReq>) -> Response {
    let clean_slug: String = req
        .slug
        .trim()
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    if clean_slug.is_empty() || req.title.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "标题和 slug 不能为空");
    }

    let title = req.title.trim().to_string();
    let brand = req.brand.unwrap_or_else(|| "NOCTURNE".to_string());
    let store_url = req.store_url.unwrap_or_default();
    let master_asset_id = req.master_asset_id;
    let iphone_asset_id = req.iphone_asset_id;
    let ultrawide_asset_id = req.ultrawide_asset_id;
    let title_for_db = title.clone();

    // 启动前预检：脚本与 Python 任一缺失时直接返回可读错误，避免先报 running 再静默失败。
    let script = build_pack_script();
    if !script.is_file() {
        return err_resp(
            StatusCode::BAD_REQUEST,
            format!(
                "未找到打包脚本 build_pack.py：{}。请把脚本放到该位置，或设置环境变量 OC_STUDIO_BUILD_PACK_SCRIPT / OC_STUDIO_DIR。",
                script.display()
            ),
        );
    }
    let Some((python_bin, python_args)) = find_python() else {
        return err_resp(
            StatusCode::BAD_REQUEST,
            "未找到可用的 Python 解释器（已尝试 py -3 / python / python3）。请安装 Python，或设置环境变量 OC_STUDIO_PYTHON。",
        );
    };

    let slug = clean_slug.clone();
    let lookup = tokio::task::spawn_blocking(move || -> anyhow::Result<(String, Option<String>, Option<String>, i64, String)> {
        let conn = open_conn()?;
        let master_path: String = conn.query_row(
            "SELECT primary_path FROM assets WHERE id = ?1 AND is_removed = 0",
            [master_asset_id],
            |r| r.get(0),
        )?;
        let iphone_path = iphone_asset_id.and_then(|aid| {
            conn.query_row("SELECT primary_path FROM assets WHERE id = ?1", [aid], |r| r.get::<_, String>(0)).ok()
        });
        let ultra_path = ultrawide_asset_id.and_then(|aid| {
            conn.query_row("SELECT primary_path FROM assets WHERE id = ?1", [aid], |r| r.get::<_, String>(0)).ok()
        });
        let date_str = chrono::Local::now().format("%Y-%m-%d").to_string();
        let out_path = output_root().join(format!("{}-pack-{}", date_str, clean_slug));
        std::fs::create_dir_all(&out_path)?;
        let out_dir = out_path.to_string_lossy().to_string();
        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO packs (master_asset_id, title, slug, output_dir, status, log_text, created_at) VALUES (?1,?2,?3,?4,'running','',?5)",
            params![master_asset_id, title_for_db, clean_slug, out_dir, now],
        )?;
        let pack_id = conn.last_insert_rowid();
        Ok((master_path, iphone_path, ultra_path, pack_id, out_dir))
    })
    .await;

    let (master_path, iphone_path, ultra_path, pack_id, out_dir) = match lookup {
        Ok(Ok(v)) => v,
        Ok(Err(e)) => return err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    let out_dir_clone = out_dir.clone();

    tokio::spawn(async move {
        let mut cmd = Command::new(&python_bin);
        cmd.args(&python_args);
        cmd.arg(&script)
            .arg("--input")
            .arg(&master_path)
            .arg("--title")
            .arg(&title)
            .arg("--slug")
            .arg(&slug)
            .arg("--output-dir")
            .arg(&out_dir_clone)
            .arg("--brand")
            .arg(&brand);
        if let Some(ip) = iphone_path {
            cmd.arg("--iphone-input").arg(ip);
        }
        if let Some(up) = ultra_path {
            cmd.arg("--ultrawide-input").arg(up);
        }
        if !store_url.trim().is_empty() {
            cmd.arg("--store-url").arg(store_url.trim());
        }

        let (status, log_text) = match cmd.output().await {
            Ok(out) => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if out.status.success() {
                    ("done".to_string(), text)
                } else {
                    ("failed".to_string(), text)
                }
            }
            Err(e) => ("failed".to_string(), format!("启动 build_pack.py 失败: {}", e)),
        };

        let _ = tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
            let conn = open_conn()?;
            conn.execute(
                "UPDATE packs SET status = ?1, log_text = ?2 WHERE id = ?3",
                params![status, log_text, pack_id],
            )?;
            Ok(())
        })
        .await;
    });

    Json(json!({ "ok": true, "pack_id": pack_id, "output_dir": out_dir, "status": "running" }))
        .into_response()
}

async fn media_thumb(AxumPath(name): AxumPath<String>) -> Response {
    if name.contains("..") || name.contains('/') || name.contains('\\') {
        return err_resp(StatusCode::BAD_REQUEST, "非法路径");
    }
    let sharded = if name.is_ascii() && name.len() >= 4 {
        thumb_dir().join(&name[0..2]).join(&name[2..4]).join(&name)
    } else {
        thumb_dir().join(&name)
    };
    let path = if sharded.exists() { sharded } else { thumb_dir().join(&name) };
    match tokio::fs::read(&path).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, "image/webp"),
                (header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => err_resp(StatusCode::NOT_FOUND, "缩略图不存在"),
    }
}

async fn media_raw(AxumPath(id): AxumPath<i64>, req: Request) -> Response {
    let path_res = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        let conn = open_conn()?;
        let p: String = conn.query_row("SELECT primary_path FROM assets WHERE id = ?1", [id], |r| r.get(0))?;
        Ok(p)
    })
    .await;

    let path_str = match path_res {
        Ok(Ok(p)) => p,
        _ => return err_resp(StatusCode::NOT_FOUND, "资产不存在"),
    };
    let path = PathBuf::from(&path_str);
    if !path.is_file() {
        return err_resp(StatusCode::NOT_FOUND, "原图文件已不存在");
    }
    match ServeFile::new(&path).try_call(req).await {
        Ok(resp) => harden_raw_file_response(resp.into_response(), &path),
        Err(_) => err_resp(StatusCode::NOT_FOUND, "原图文件已不存在"),
    }
}

async fn api_list_tags() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_tags(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_create_tag(Json(req): Json<CreateTagReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "标签名不能为空");
    }
    let color = req.color.unwrap_or_else(|| "#67E8F9".to_string());
    let group_name = req.group_name.unwrap_or_else(|| "自定义".to_string());
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1,?2,?3,?4)",
            params![name, color, group_name, now],
        )?;
        let id: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [&name], |r| r.get(0))?;
        Ok(json!({ "ok": true, "id": id, "name": name }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct UpdateTagBody {
    name: Option<String>,
    color: Option<String>,
    group_name: Option<String>,
}

async fn api_update_tag(AxumPath(id): AxumPath<i64>, Json(body): Json<UpdateTagBody>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        if let Some(ref g) = body.group_name {
            let trimmed = g.trim();
            if !trimmed.is_empty() {
                conn.execute("UPDATE tags SET group_name = ?1 WHERE id = ?2", params![trimmed, id])?;
            }
        }
        if let Some(ref n) = body.name {
            let trimmed = n.trim();
            if !trimmed.is_empty() {
                conn.execute("UPDATE tags SET name = ?1 WHERE id = ?2", params![trimmed, id])?;
            }
        }
        if let Some(ref c) = body.color {
            let trimmed = c.trim();
            if !trimmed.is_empty() {
                conn.execute("UPDATE tags SET color = ?1 WHERE id = ?2", params![trimmed, id])?;
            }
        }
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct RenameTagGroupBody {
    old_name: String,
    new_name: String,
}

async fn api_rename_tag_group(Json(body): Json<RenameTagGroupBody>) -> Response {
    let old_name = body.old_name.trim().to_string();
    let new_name = body.new_name.trim().to_string();
    if old_name.is_empty() || new_name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "标签组名称不能为空");
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let n = conn.execute(
            "UPDATE tags SET group_name = ?1 WHERE group_name = ?2",
            params![new_name, old_name],
        )?;
        Ok(n)
    })
    .await
    {
        Ok(Ok(updated)) => Json(json!({ "ok": true, "updated": updated })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_tag_group(AxumPath(name): AxumPath<String>) -> Response {
    let group_name = name.trim().to_string();
    if group_name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "标签组名称不能为空");
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let affected_ids: Vec<i64> = {
            let mut st = conn.prepare(
                "SELECT DISTINCT at.asset_id FROM asset_tags at JOIN tags t ON t.id = at.tag_id WHERE t.group_name = ?1",
            )?;
            let ids = st
                .query_map([&group_name], |r| r.get::<_, i64>(0))?
                .filter_map(|x| x.ok())
                .collect();
            ids
        };
        let deleted = conn.execute("DELETE FROM tags WHERE group_name = ?1", [&group_name])?;
        sync_fts_for_assets(&conn, &affected_ids)?;
        Ok(deleted)
    })
    .await
    {
        Ok(Ok(deleted)) => Json(json!({ "ok": true, "deleted": deleted })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_tag(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected_ids: Vec<i64> = {
            let mut st = conn.prepare("SELECT asset_id FROM asset_tags WHERE tag_id = ?1")?;
            let ids = st.query_map([id], |r| r.get::<_, i64>(0))?.filter_map(|x| x.ok()).collect();
            ids
        };
        let affected = conn.execute("DELETE FROM tags WHERE id = ?1", [id])?;
        if affected == 0 {
            return Ok(false);
        }
        sync_fts_for_assets(&conn, &affected_ids)?;
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_collections() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_collections(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_create_collection(Json(req): Json<CreateCollectionReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "合集名称不能为空");
    }
    let desc = req.description.unwrap_or_default();
    let color = req.color.unwrap_or_else(|| "#A78BFA".to_string());
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT OR IGNORE INTO collections (name, description, color, created_at) VALUES (?1,?2,?3,?4)",
            params![name, desc, color, now],
        )?;
        let id: i64 = conn.query_row("SELECT id FROM collections WHERE name = ?1", [&name], |r| r.get(0))?;
        Ok(json!({ "ok": true, "id": id, "name": name }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_collection(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected = conn.execute("DELETE FROM collections WHERE id = ?1", [id])?;
        Ok(affected > 0)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_collection_assets(AxumPath(col_id): AxumPath<i64>, Json(req): Json<CollectionAssetsReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let n = req.asset_ids.len();
        for aid in req.asset_ids {
            if req.action == "remove" {
                conn.execute(
                    "DELETE FROM collection_assets WHERE collection_id = ?1 AND asset_id = ?2",
                    params![col_id, aid],
                )?;
            } else {
                conn.execute(
                    "INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, sort_order, added_at) VALUES (?1,?2,0,?3)",
                    params![col_id, aid, now],
                )?;
            }
        }
        Ok(n)
    })
    .await
    {
        Ok(Ok(n)) => Json(json!({ "ok": true, "count": n })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_export_collection(AxumPath(col_id): AxumPath<i64>, Json(req): Json<ExportCollectionReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Option<std::result::Result<Value, String>>> {
        let conn = open_conn()?;
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM collections WHERE id = ?1)",
            [col_id],
            |r| r.get::<_, i64>(0),
        )? != 0;
        if !exists {
            return Ok(None);
        }
        let (col_name, col_desc): (String, String) = conn.query_row(
            "SELECT name, description FROM collections WHERE id = ?1",
            [col_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut stmt = conn.prepare(
            r#"
            SELECT a.id, a.primary_path, a.filename, a.width, a.height, a.asset_type, a.engine, a.status
            FROM collection_assets ca
            JOIN assets a ON a.id = ca.asset_id
            WHERE ca.collection_id = ?1 AND a.is_removed = 0 AND a.on_disk = 1
            ORDER BY ca.sort_order ASC, ca.added_at ASC, a.id ASC
            "#,
        )?;
        let rows: Vec<(i64, String, String, i64, i64, String, String, String)> = stmt
            .query_map([col_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
            })?
            .filter_map(|x| x.ok())
            .collect();

        let slug_source = req.folder_slug.filter(|s| !s.trim().is_empty()).unwrap_or(col_name.clone());
        let mut safe_slug = String::new();
        let mut in_invalid_run = false;
        for ch in slug_source.trim().chars() {
            if ch.is_control() || ch.is_whitespace() || matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                if !in_invalid_run {
                    safe_slug.push('-');
                    in_invalid_run = true;
                }
            } else {
                safe_slug.push(ch);
                in_invalid_run = false;
            }
        }
        let safe_slug = safe_slug.trim_matches('-').to_string();
        if safe_slug.is_empty() || safe_slug == "." || safe_slug == ".." {
            return Ok(Some(Err("合集文件夹名不能为空，也不能是 . 或 ..".to_string())));
        }

        let raw_prefix = req.rename_prefix.unwrap_or_default();
        if raw_prefix.contains("..") {
            return Ok(Some(Err("文件名前缀不能包含 ..".to_string())));
        }
        let safe_prefix: String = raw_prefix
            .chars()
            .filter(|ch| !ch.is_control() && !matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
            .collect::<String>()
            .trim()
            .to_string();
        if safe_prefix.contains("..") {
            return Ok(Some(Err("文件名前缀不能包含 ..".to_string())));
        }

        let date_str = chrono::Local::now().format("%Y-%m-%d").to_string();
        let output_root = output_root();
        let requested_dir = output_root.join(format!("{}-合集-{}", date_str, safe_slug));
        std::fs::create_dir_all(&requested_dir)?;
        let out_dir = canonicalize_clean(&requested_dir)?;
        let mut manifest_lines = vec![
            format!("# 合集规整导出：{}", col_name),
            String::new(),
            if col_desc.is_empty() {
                format!("> 导出日期：{} · 共 {} 张图片（原文件保留不动）", date_str, rows.len())
            } else {
                format!("> {} · 导出日期：{} · 共 {} 张图片", col_desc, date_str, rows.len())
            },
            String::new(),
            "| 序号 | 导出文件名 | 分辨率 | 类型 | 引擎 | 来源路径 |".to_string(),
            "| :--- | :--- | :--- | :--- | :--- | :--- |".to_string(),
        ];

        let mut exported = 0usize;
        for (idx, (_aid, src_path, orig_name, w, h, atype, eng, _st)) in rows.iter().enumerate() {
            let src = PathBuf::from(src_path);
            if !src.exists() {
                continue;
            }
            let source_name = src
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| orig_name.clone());
            let out_name = if safe_prefix.is_empty() {
                format!("{:02}-{}", idx + 1, source_name)
            } else {
                let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("png");
                format!("{}-{:02}.{}", safe_prefix, idx + 1, ext)
            };
            let dst = out_dir.join(&out_name);
            if !dst.starts_with(&out_dir) {
                return Ok(Some(Err("导出文件路径超出目标目录".to_string())));
            }
            std::fs::copy(&src, &dst)?;
            exported += 1;
            manifest_lines.push(format!(
                "| {:02} | `{}` | {}×{} | {} | {} | `{}` |",
                idx + 1,
                out_name,
                w,
                h,
                atype,
                eng,
                src_path
            ));
        }

        std::fs::write(out_dir.join("README.md"), manifest_lines.join("\n"))?;
        Ok(Some(Ok(json!({
            "ok": true,
            "exported": exported,
            "output_dir": out_dir.to_string_lossy()
        }))))
    })
    .await
    {
        Ok(Ok(Some(Ok(value)))) => Json(value).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "合集不存在"),
        Ok(Ok(Some(Err(message)))) => err_resp(StatusCode::BAD_REQUEST, message),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_batch_update(Json(req): Json<BatchUpdateReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let n = req.asset_ids.len();
        let synced_ids = req.asset_ids.clone();
        for aid in req.asset_ids {
            if let Some(ref tids) = req.add_tag_ids {
                for tid in tids {
                    conn.execute("INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)", params![aid, tid])?;
                }
            }
            if let Some(ref tids) = req.remove_tag_ids {
                for tid in tids {
                    conn.execute("DELETE FROM asset_tags WHERE asset_id = ?1 AND tag_id = ?2", params![aid, tid])?;
                }
            }
            if let Some(col_id) = req.add_collection_id {
                conn.execute(
                    "INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, sort_order, added_at) VALUES (?1,?2,0,?3)",
                    params![col_id, aid, now],
                )?;
            }
            if let Some(col_id) = req.remove_collection_id {
                conn.execute(
                    "DELETE FROM collection_assets WHERE collection_id = ?1 AND asset_id = ?2",
                    params![col_id, aid],
                )?;
            }
            if let Some(ref cids) = req.add_character_ids {
                for cid in cids {
                    conn.execute("INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1, ?2)", params![aid, cid])?;
                }
            }
            if let Some(ref st) = req.status {
                if !st.is_empty() {
                    conn.execute("UPDATE assets SET status=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![st, now, aid])?;
                }
            }
            if let Some(r) = req.rating {
                conn.execute("UPDATE assets SET rating=?1, updated_at=?2 WHERE id=?3", params![r.clamp(0, 5), now, aid])?;
            }
            if let Some(ref cl) = req.color_label {
                conn.execute("UPDATE assets SET color_label=?1, updated_at=?2 WHERE id=?3", params![cl.trim(), now, aid])?;
            }
            if let Some(ref at) = req.asset_type {
                if !at.is_empty() {
                    conn.execute("UPDATE assets SET asset_type=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![at, now, aid])?;
                }
            }
            if let Some(ref sk) = req.stack_key {
                if !sk.is_empty() {
                    conn.execute("UPDATE assets SET stack_key=?1, manual_locked=1, updated_at=?2 WHERE id=?3", params![sk, now, aid])?;
                }
            }
            // v1.8 批量审阅标记
            if let Some(rv) = req.reviewed {
                conn.execute("UPDATE assets SET reviewed=?1, updated_at=?2 WHERE id=?3", params![rv.clamp(0, 1), now, aid])?;
            }
        }
        sync_fts_for_assets(&conn, &synced_ids)?;
        Ok(n)
    })
    .await
    {
        Ok(Ok(n)) => Json(json!({ "ok": true, "updated": n })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_reveal_in_finder(AxumPath(id): AxumPath<i64>) -> Response {
    let path_res = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        let conn = open_conn()?;
        let p: String = conn.query_row("SELECT primary_path FROM assets WHERE id = ?1", [id], |r| r.get(0))?;
        Ok(p)
    })
    .await;
    let path_str = match path_res {
        Ok(Ok(p)) => p,
        _ => return err_resp(StatusCode::NOT_FOUND, "资产不存在"),
    };
    reveal_path_in_os(&path_str);
    Json(json!({ "ok": true, "path": path_str })).into_response()
}

#[derive(Debug, Deserialize)]
struct FsPathQuery {
    path: String,
    show_hidden: Option<bool>,
    /// v1.10 路径设置：是否连子文件夹一起统计（默认 false = 只看这一层）。
    recursive: Option<bool>,
    /// v0.1.46：穿透子文件夹平铺浏览（类似 Adobe Bridge「显示子文件夹中的项目」）
    flatten: Option<bool>,
    /// v0.1.46：可选媒体类型过滤（"image" | "video" | "document" | "all"）
    media_kind: Option<String>,
    /// v0.1.46：平铺模式单次最大返回数（默认 5000，上限 20000）
    max_items: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct FsPathBody {
    path: String,
    name: Option<String>,
}

async fn api_fs_roots() -> Response {
    match tokio::task::spawn_blocking(list_os_roots).await {
        Ok(roots) => Json(roots).into_response(),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_browse(Query(q): Query<FsPathQuery>) -> Response {
    let recursive = q.recursive.unwrap_or(false);
    let flatten = q.flatten.unwrap_or(false);
    let max_items = q.max_items.unwrap_or(5000);
    let media_kind = q.media_kind;
    match tokio::task::spawn_blocking(move || {
        browse_directory_with_options(
            &q.path,
            q.show_hidden.unwrap_or(false),
            recursive,
            flatten,
            media_kind.as_deref(),
            max_items,
        )
    })
    .await
    {
        Ok(Ok(res)) => Json(res).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_thumb(Query(q): Query<FsPathQuery>) -> Response {
    match tokio::task::spawn_blocking(move || get_or_create_fs_thumb(&q.path)).await {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, "image/webp"),
                (header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(e)) => err_resp(StatusCode::NOT_FOUND, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_raw(Query(q): Query<FsPathQuery>, req: Request) -> Response {
    let path = PathBuf::from(&q.path);
    if !path.is_file() {
        return err_resp(StatusCode::NOT_FOUND, "文件不存在");
    }
    match ServeFile::new(&path).try_call(req).await {
        Ok(resp) => harden_raw_file_response(resp.into_response(), &path),
        Err(_) => err_resp(StatusCode::NOT_FOUND, "无法读取文件"),
    }
}

#[derive(Debug, Deserialize)]
struct FsDocumentTextQuery {
    path: String,
}

/// 文档正文抽取接口：纯文本直读，`doc`/`docx`/`rtf`/`odt` 走 macOS `textutil` 转换。
/// 只接受文档类扩展名；返回正文、是否截断、字节数与转换方式。
async fn api_fs_document_text(Query(q): Query<FsDocumentTextQuery>) -> Response {
    let path = PathBuf::from(&q.path);
    if !path.is_file() {
        return err_resp(StatusCode::NOT_FOUND, "文件不存在");
    }
    if !is_document_ext(&path) {
        return err_resp(StatusCode::BAD_REQUEST, "该文件类型不支持正文预览");
    }
    match extract_document_text(&path).await {
        Ok(t) => Json(json!({
            "ok": true,
            "path": q.path,
            "text": t.text,
            "truncated": t.truncated,
            "bytes": t.bytes,
            "converter": t.converter,
        }))
        .into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn api_fs_open(Json(body): Json<FsPathBody>) -> Response {
    open_path_with_os(&body.path);
    Json(json!({ "ok": true })).into_response()
}

async fn api_fs_reveal(Json(body): Json<FsPathBody>) -> Response {
    reveal_path_in_os(&body.path);
    Json(json!({ "ok": true })).into_response()
}

async fn api_fs_mkdir(Json(body): Json<FsPathBody>) -> Response {
    let Some(raw_name) = body.name.filter(|n| !n.trim().is_empty()) else {
        return err_resp(StatusCode::BAD_REQUEST, "文件夹名称不能为空");
    };
    let clean_name = match validate_safe_filename(&raw_name) {
        Ok(n) => n,
        Err(e) => return err_resp(StatusCode::BAD_REQUEST, e),
    };
    let target = PathBuf::from(body.path.trim()).join(&clean_name);
    match tokio::fs::create_dir_all(&target).await {
        Ok(()) => Json(json!({ "ok": true, "path": target.to_string_lossy() })).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn api_fs_sync_manifest(Json(body): Json<FsPathBody>) -> Response {
    match tokio::task::spawn_blocking(move || export_directory_manifest(&body.path)).await {
        Ok(Ok((manifest_path, count))) => {
            Json(json!({ "ok": true, "manifest_path": manifest_path, "count": count })).into_response()
        }
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_quick_index(Json(body): Json<FsPathBody>) -> Response {
    let dir_str = body.path.clone();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let rid = add_folder_to_library(&dir_str)?;
        let stats = run_scan(Some(rid))?;
        Ok(json!({ "ok": true, "root_id": rid, "stats": stats }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct FsImportFilesBody {
    paths: Vec<String>,
}

/// 拖放导入：把从访达拖进来的文件 / 文件夹登记进素材库。
async fn api_fs_import_files(Json(body): Json<FsImportFilesBody>) -> Response {
    match tokio::task::spawn_blocking(move || import_paths(&body.paths)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_annotate(Json(req): Json<FsAnnotateReq>) -> Response {
    match tokio::task::spawn_blocking(move || annotate_fs_file(req)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct FsStageDeleteBody {
    path: String,
    reason: Option<String>,
}

async fn api_fs_stage_delete(Json(body): Json<FsStageDeleteBody>) -> Response {
    let reason = body.reason.unwrap_or_else(|| "Bridge 文件浏览移入待删".to_string());
    match tokio::task::spawn_blocking(move || stage_delete_fs_file(&body.path, &reason)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct FsRenameBody {
    path: String,
    new_name: String,
}

async fn api_fs_rename(Json(body): Json<FsRenameBody>) -> Response {
    match tokio::task::spawn_blocking(move || rename_fs_entry(&body.path, &body.new_name)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_duplicate(Json(body): Json<FsPathBody>) -> Response {
    match tokio::task::spawn_blocking(move || duplicate_fs_entry(&body.path)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct FsTransferBody {
    paths: Vec<String>,
    dest_dir: String,
}

async fn api_fs_copy(Json(body): Json<FsTransferBody>) -> Response {
    match tokio::task::spawn_blocking(move || copy_fs_entries(&body.paths, &body.dest_dir)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_fs_move(Json(body): Json<FsTransferBody>) -> Response {
    match tokio::task::spawn_blocking(move || move_fs_entries(&body.paths, &body.dest_dir)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct FsBatchRenameBody {
    items: Vec<BatchRenameItem>,
}

async fn api_fs_batch_rename(Json(body): Json<FsBatchRenameBody>) -> Response {
    match tokio::task::spawn_blocking(move || batch_rename_fs_entries(&body.items)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_agent_providers() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_agent_providers(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_agent_provider(Json(req): Json<SaveAgentProviderReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() || req.base_url.trim().is_empty() || req.model.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "名称、Base URL 和模型名不能为空");
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let make_active = req.is_active.unwrap_or(false);
        if make_active {
            conn.execute("UPDATE agent_providers SET is_active = 0", [])?;
        }
        if let Some(pid) = req.id {
            if let Some(ref key) = req.api_key {
                if !key.trim().is_empty() {
                    conn.execute(
                        "UPDATE agent_providers SET name=?1, provider_kind=?2, api_format=?3, base_url=?4, model=?5, api_key=?6, is_active=CASE WHEN ?7 THEN 1 ELSE is_active END WHERE id=?8",
                        params![name, req.provider_kind, req.api_format, req.base_url.trim(), req.model.trim(), key.trim(), make_active, pid],
                    )?;
                } else {
                    conn.execute(
                        "UPDATE agent_providers SET name=?1, provider_kind=?2, api_format=?3, base_url=?4, model=?5, is_active=CASE WHEN ?6 THEN 1 ELSE is_active END WHERE id=?7",
                        params![name, req.provider_kind, req.api_format, req.base_url.trim(), req.model.trim(), make_active, pid],
                    )?;
                }
            } else {
                conn.execute(
                    "UPDATE agent_providers SET name=?1, provider_kind=?2, api_format=?3, base_url=?4, model=?5, is_active=CASE WHEN ?6 THEN 1 ELSE is_active END WHERE id=?7",
                    params![name, req.provider_kind, req.api_format, req.base_url.trim(), req.model.trim(), make_active, pid],
                )?;
            }
            Ok(json!({ "ok": true, "id": pid }))
        } else {
            conn.execute(
                "INSERT INTO agent_providers (name, provider_kind, api_format, base_url, model, api_key, is_active, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    name,
                    req.provider_kind,
                    req.api_format,
                    req.base_url.trim(),
                    req.model.trim(),
                    req.api_key.unwrap_or_default().trim(),
                    if make_active { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(json!({ "ok": true, "id": conn.last_insert_rowid() }))
        }
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_agent_provider(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected = conn.execute("DELETE FROM agent_providers WHERE id = ?1", [id])?;
        Ok(affected > 0)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_agent_chat(Json(req): Json<AgentChatReq>) -> Response {
    if req.message.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "指令不能为空");
    }
    match run_agent_chat(
        req.message.trim().to_string(),
        req.provider_id,
        req.history.unwrap_or_default(),
        req.lang.unwrap_or_else(|| "zh-CN".to_string()),
        req.workspace_preset.unwrap_or_else(|| "anime_oc".to_string()),
    )
    .await
    {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Debug, Deserialize)]
struct ApplyPresetTagsReq {
    preset: String,
}

async fn api_apply_preset_tags(Json(req): Json<ApplyPresetTagsReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let tags: Vec<(&str, &str, &str)> = match req.preset.as_str() {
            "fashion" => vec![
                ("外套/大衣", "#38BDF8", "品类"),
                ("连衣裙", "#F472B6", "品类"),
                ("针织/毛衣", "#FBBF24", "面料"),
                ("丝绸/薄纱", "#A78BFA", "面料"),
                ("春夏款", "#34D399", "季节"),
                ("秋冬款", "#FB923C", "季节"),
            ],
            "product" => vec![
                ("CMF材质", "#38BDF8", "工艺"),
                ("渲染效果图", "#A78BFA", "阶段"),
                ("结构草图", "#FBBF24", "阶段"),
                ("竞品参考", "#F472B6", "调研"),
                ("金属拉丝", "#94A3B8", "材质"),
            ],
            "architecture" => vec![
                ("客厅/公区", "#38BDF8", "空间"),
                ("卧室/私密", "#A78BFA", "空间"),
                ("现代极简", "#34D399", "风格"),
                ("原木侘寂", "#FB923C", "风格"),
                ("软装参考", "#F472B6", "分类"),
                ("灯光氛围", "#FBBF24", "氛围"),
            ],
            "level_design" => vec![
                ("自然地貌", "#34D399", "群落"),
                ("城市建筑", "#38BDF8", "群落"),
                ("白盒参考", "#94A3B8", "阶段"),
                ("精模资产", "#A78BFA", "阶段"),
                ("光照氛围", "#FBBF24", "氛围"),
            ],
            _ => vec![
                ("精选参考", "#34D399", "通用"),
                ("视频素材", "#A78BFA", "媒体"),
                ("音频素材", "#38BDF8", "媒体"),
                ("待整理", "#FBBF24", "工作流"),
            ],
        };
        let mut inserted = 0usize;
        for (name, color, grp) in tags {
            inserted += conn.execute(
                "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1,?2,?3,?4)",
                params![name, color, grp, now],
            )?;
        }
        Ok(inserted)
    })
    .await
    {
        Ok(Ok(inserted)) => Json(json!({ "ok": true, "inserted": inserted })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_agent_tools() -> Response {
    Json(json!({
        "service": "OC Asset Studio Agent API",
        "safety_policy": "HARD_DELETE_FORBIDDEN: 任何 Agent 均不可真删除文件，仅可调用 stage_for_deletion 将资产移入 99_待删除/ 等待用户亲自审查或还原。",
        "execute_endpoint": "POST /api/agent/execute-tool",
        "tools": tool_definitions_openai()
    }))
    .into_response()
}

#[derive(Debug, Deserialize)]
struct ExecuteToolReq {
    tool: String,
    args: Option<Value>,
    actor: Option<String>,
}

async fn api_agent_execute_tool(Json(req): Json<ExecuteToolReq>) -> Response {
    let tool = req.tool.trim().to_string();
    let args = req.args.unwrap_or_else(|| json!({}));
    let actor = req.actor.unwrap_or_else(|| "external-agent".to_string());
    match tokio::task::spawn_blocking(move || execute_tool(&tool, &args, &actor)).await {
        Ok(Ok((result, summary))) => Json(json!({ "ok": true, "summary": summary, "result": result })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_pending_deletes() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_pending_deletes(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_stage_pending_deletes(Json(req): Json<StageDeleteReq>) -> Response {
    let actor = req.requested_by.unwrap_or_else(|| "user".to_string());
    match tokio::task::spawn_blocking(move || {
        stage_assets_for_deletion(&req.asset_ids, &req.reason, &actor)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_restore_pending_delete(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || restore_pending_delete(id)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_open_trash_folder() -> Response {
    let trash_dir = match trash::open_trash_dir() {
        Ok(path) => path,
        Err(error) => return err_resp(StatusCode::INTERNAL_SERVER_ERROR, error),
    };

    #[cfg(target_os = "windows")]
    {
        open_path_with_os(&trash_dir.to_string_lossy());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(&trash_dir).spawn();
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = Command::new("xdg-open").arg(&trash_dir).spawn();
    }
    Json(json!({ "ok": true, "path": trash_dir.to_string_lossy() })).into_response()
}

async fn api_list_templates() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_workspace_templates(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_template(Json(req): Json<SaveTemplateReq>) -> Response {
    let name = req.name.trim().to_string();
    let hub_title = req.hub_title.trim().to_string();
    let entity_label = req.entity_label.trim().to_string();
    if name.is_empty() || hub_title.is_empty() || entity_label.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "模板名称、图鉴标题和分类对象名不能为空");
    }
    let compare_title = req.compare_title.unwrap_or_else(|| "方案对比台".to_string());
    let default_view = req.default_view.unwrap_or_else(|| "masonry".to_string());
    let fields_json = serde_json::to_string(&req.fields).unwrap_or_else(|_| "[]".to_string());

    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        if let Some(tid) = req.id {
            conn.execute(
                "UPDATE workspace_templates SET name=?1, hub_title=?2, entity_label=?3, compare_title=?4, default_view=?5, fields_json=?6 WHERE id=?7",
                params![name, hub_title, entity_label, compare_title, default_view, fields_json, tid],
            )?;
            let slug: String = conn.query_row("SELECT slug FROM workspace_templates WHERE id=?1", [tid], |r| r.get(0))?;
            Ok(json!({ "ok": true, "id": tid, "slug": slug }))
        } else {
            let raw_slug = req.slug.unwrap_or_else(|| format!("custom-{}", chrono::Utc::now().timestamp_millis()));
            let clean_slug: String = raw_slug
                .trim()
                .to_ascii_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' })
                .collect();
            conn.execute(
                "INSERT INTO workspace_templates (slug, name, hub_title, entity_label, compare_title, default_view, is_builtin, fields_json, created_at) VALUES (?1,?2,?3,?4,?5,?6,0,?7,?8)",
                params![clean_slug, name, hub_title, entity_label, compare_title, default_view, fields_json, now],
            )?;
            Ok(json!({ "ok": true, "id": conn.last_insert_rowid(), "slug": clean_slug }))
        }
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_template(AxumPath(id): AxumPath<i64>) -> Response {
    enum DeleteTemplateResult {
        Deleted,
        Builtin,
        NotFound,
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<DeleteTemplateResult> {
        let conn = open_conn()?;
        let is_builtin: Option<i64> = conn
            .query_row("SELECT is_builtin FROM workspace_templates WHERE id=?1", [id], |r| r.get(0))
            .ok();
        let Some(is_builtin) = is_builtin else {
            return Ok(DeleteTemplateResult::NotFound);
        };
        if is_builtin != 0 {
            return Ok(DeleteTemplateResult::Builtin);
        }
        let affected = conn.execute("DELETE FROM workspace_templates WHERE id=?1", [id])?;
        if affected == 0 {
            return Ok(DeleteTemplateResult::NotFound);
        }
        Ok(DeleteTemplateResult::Deleted)
    })
    .await
    {
        Ok(Ok(DeleteTemplateResult::Deleted)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(DeleteTemplateResult::Builtin)) => {
            err_resp(StatusCode::BAD_REQUEST, "官方内置模块不可删除，可直接拨动开关拔出隐藏")
        }
        Ok(Ok(DeleteTemplateResult::NotFound)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_toggle_template(AxumPath(id): AxumPath<i64>, Json(req): Json<ToggleTemplateReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        toggle_workspace_template(&conn, id, req.enabled)
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true, "enabled": req.enabled })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_template_entities(AxumPath(slug): AxumPath<String>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        list_template_entities(&conn, &slug)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_template_entity(AxumPath(slug): AxumPath<String>, Json(req): Json<SaveEntityReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "名称不能为空");
    }
    let code = req.code.unwrap_or_default();
    let subtitle = req.subtitle.unwrap_or_default();
    let attrs_str = req.attrs.map(|v| v.to_string()).unwrap_or_else(|| "{}".to_string());
    let notes = req.notes.unwrap_or_default();
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        if let Some(eid) = req.id {
            conn.execute(
                "UPDATE template_entities SET code=?1, name=?2, subtitle=?3, cover_asset_id=?4, attrs_json=?5, notes=?6 WHERE id=?7",
                params![code, name, subtitle, req.cover_asset_id, attrs_str, notes, eid],
            )?;
            Ok(json!({ "ok": true, "id": eid }))
        } else {
            conn.execute(
                "INSERT INTO template_entities (template_slug, code, name, subtitle, cover_asset_id, attrs_json, notes, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![slug, code, name, subtitle, req.cover_asset_id, attrs_str, notes, now],
            )?;
            Ok(json!({ "ok": true, "id": conn.last_insert_rowid() }))
        }
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_template_entity(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let affected = conn.execute("DELETE FROM template_entities WHERE id=?1", [id])?;
        Ok(affected > 0)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_entity_assets(AxumPath(entity_id): AxumPath<i64>, Json(req): Json<EntityAssetsReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<usize> {
        let conn = open_conn()?;
        let n = req.asset_ids.len();
        for aid in req.asset_ids {
            if req.action == "remove" {
                conn.execute("DELETE FROM asset_entities WHERE asset_id=?1 AND entity_id=?2", params![aid, entity_id])?;
            } else {
                conn.execute("INSERT OR IGNORE INTO asset_entities (asset_id, entity_id) VALUES (?1,?2)", params![aid, entity_id])?;
            }
        }
        Ok(n)
    })
    .await
    {
        Ok(Ok(n)) => Json(json!({ "ok": true, "count": n })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Debug, Deserialize)]
struct CustomFieldsQuery {
    template_slug: String,
}

async fn api_get_asset_custom_fields(
    AxumPath(asset_id): AxumPath<i64>,
    Query(q): Query<CustomFieldsQuery>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let fields_str: String = conn
            .query_row(
                "SELECT fields_json FROM asset_custom_fields WHERE asset_id=?1 AND template_slug=?2",
                params![asset_id, q.template_slug],
                |r| r.get(0),
            )
            .unwrap_or_else(|_| "{}".to_string());
        let mut s = conn.prepare("SELECT entity_id FROM asset_entities WHERE asset_id=?1")?;
        let entity_ids: Vec<i64> = s.query_map([asset_id], |r| r.get(0))?.filter_map(|x| x.ok()).collect();
        let fields: Value = serde_json::from_str(&fields_str).unwrap_or_else(|_| json!({}));
        Ok(json!({ "fields": fields, "entity_ids": entity_ids }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_asset_custom_fields(
    AxumPath(asset_id): AxumPath<i64>,
    Json(req): Json<SaveAssetCustomFieldsReq>,
) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT INTO asset_custom_fields (asset_id, template_slug, fields_json, updated_at) VALUES (?1,?2,?3,?4) ON CONFLICT(asset_id, template_slug) DO UPDATE SET fields_json=excluded.fields_json, updated_at=excluded.updated_at",
            params![asset_id, req.template_slug, req.fields.to_string(), now],
        )?;
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_sync_profiles() -> Response {
    match tokio::task::spawn_blocking(list_sync_profiles).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_sync_profile(Json(req): Json<SaveSyncProfileReq>) -> Response {
    match tokio::task::spawn_blocking(move || save_sync_profile(req)).await {
        Ok(Ok(id)) => Json(json!({ "ok": true, "id": id })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_sync_profile(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || delete_sync_profile(id)).await {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_sync_push(Json(req): Json<RunSyncReq>) -> Response {
    match push_encrypted_sync(req.profile_id, req.passphrase).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn api_sync_pull(Json(req): Json<RunSyncReq>) -> Response {
    match pull_encrypted_sync(req.profile_id, req.passphrase).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

#[derive(Deserialize)]
struct RunNasBackupReq {
    target_dir: Option<String>,
}

async fn api_get_nas_backup() -> Response {
    match tokio::task::spawn_blocking(get_nas_backup_state).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_nas_backup(Json(cfg): Json<NasBackupConfig>) -> Response {
    match tokio::task::spawn_blocking(move || save_nas_backup_config(cfg)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_run_nas_backup(body: Option<Json<RunNasBackupReq>>) -> Response {
    let target = body.and_then(|Json(r)| r.target_dir);
    match tokio::task::spawn_blocking(move || run_nas_backup_now(target)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_ai_tags() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_ai_tags_summary(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_trigger_ai_tag(AxumPath(asset_id): AxumPath<i64>, Json(req): Json<TriggerAiTagReq>) -> Response {
    match vision_tag_asset(
        asset_id,
        req.provider_id,
        req.lang.unwrap_or_else(|| "zh-CN".to_string()),
        req.workspace_preset.unwrap_or_else(|| "anime_oc".to_string()),
    )
    .await
    {
        Ok(v) => Json(v).into_response(),
        Err(e) => err_resp(StatusCode::BAD_REQUEST, e),
    }
}

async fn api_batch_ai_tag(Json(req): Json<BatchAiTagReq>) -> Response {
    let lang = req.lang.unwrap_or_else(|| "zh-CN".to_string());
    let preset = req.workspace_preset.unwrap_or_else(|| "anime_oc".to_string());
    let mut done = 0usize;
    let mut errors = Vec::new();
    for aid in req.asset_ids.into_iter().take(20) {
        match vision_tag_asset(aid, req.provider_id, lang.clone(), preset.clone()).await {
            Ok(_) => done += 1,
            Err(e) => errors.push(format!("#{}: {}", aid, e)),
        }
    }
    Json(json!({ "ok": errors.is_empty() || done > 0, "tagged": done, "errors": errors })).into_response()
}

async fn api_add_ai_tag(AxumPath(asset_id): AxumPath<i64>, Json(req): Json<AddAiTagReq>) -> Response {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "AI 标签名不能为空");
    }
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        conn.execute(
            "INSERT OR IGNORE INTO asset_ai_tags (asset_id, name, confidence, status, model_name, created_at) VALUES (?1,?2,?3,'pending',?4,?5)",
            params![asset_id, name, req.confidence.unwrap_or(0.9), req.model_name.unwrap_or_else(|| "vision".to_string()), now],
        )?;
        let id: i64 = conn.query_row(
            "SELECT id FROM asset_ai_tags WHERE asset_id=?1 AND name=?2",
            params![asset_id, name],
            |r| r.get(0),
        )?;
        sync_fts_for_asset(&conn, asset_id)?;
        Ok(json!({ "ok": true, "id": id }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_update_ai_tag(AxumPath(id): AxumPath<i64>, Json(req): Json<UpdateAiTagReq>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let conn = open_conn()?;
        let asset_id: Option<i64> = conn
            .query_row("SELECT asset_id FROM asset_ai_tags WHERE id=?1", [id], |r| r.get(0))
            .ok();
        if let Some(ref name) = req.name {
            let clean = name.trim();
            if !clean.is_empty() {
                conn.execute("UPDATE asset_ai_tags SET name=?1, status='verified' WHERE id=?2", params![clean, id])?;
            }
        }
        if let Some(ref st) = req.status {
            if matches!(st.as_str(), "pending" | "verified") {
                conn.execute("UPDATE asset_ai_tags SET status=?1 WHERE id=?2", params![st, id])?;
            }
        }
        if let Some(aid) = asset_id {
            sync_fts_for_asset(&conn, aid)?;
        }
        Ok(())
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_ai_tag(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        let asset_id: Option<i64> = conn
            .query_row("SELECT asset_id FROM asset_ai_tags WHERE id=?1", [id], |r| r.get(0))
            .ok();
        let affected = conn.execute("DELETE FROM asset_ai_tags WHERE id=?1", [id])?;
        if affected == 0 {
            return Ok(false);
        }
        if let Some(aid) = asset_id {
            sync_fts_for_asset(&conn, aid)?;
        }
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_promote_ai_tag(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let conn = open_conn()?;
        let now = utc_now_iso();
        let (asset_id, name): (i64, String) = conn.query_row(
            "SELECT asset_id, name FROM asset_ai_tags WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1, '#67E8F9', 'AI转正', ?2)",
            params![name, now],
        )?;
        let tag_id: i64 = conn.query_row("SELECT id FROM tags WHERE name=?1", [&name], |r| r.get(0))?;
        conn.execute(
            "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
            params![asset_id, tag_id],
        )?;
        conn.execute("UPDATE asset_ai_tags SET status='verified' WHERE id=?1", [id])?;
        sync_fts_for_asset(&conn, asset_id)?;
        Ok(json!({ "ok": true, "tag_id": tag_id, "name": name }))
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_worlds() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_worlds(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_save_world(Json(req): Json<SaveWorldReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        save_world(&conn, req)
    })
    .await
    {
        Ok(Ok(id)) => Json(json!({ "ok": true, "id": id })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_get_world(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        get_world_detail(&conn, id)
    })
    .await
    {
        Ok(Ok(Some(v))) => Json(v).into_response(),
        Ok(Ok(None)) => err_resp(StatusCode::NOT_FOUND, "作品不存在"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_world(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        if !row_exists(&conn, "worlds", id)? {
            return Ok(false);
        }
        delete_world(&conn, id)?;
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_world_member(AxumPath(id): AxumPath<i64>, Json(req): Json<WorldMemberReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        update_world_member(&conn, id, req)
    })
    .await
    {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_list_all_locations() -> Response {
    match tokio::task::spawn_blocking(|| {
        let conn = open_conn()?;
        list_all_world_locations(&conn)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_world_location(AxumPath(id): AxumPath<i64>, Json(req): Json<SaveLocationReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        add_world_location(&conn, id, req)
    })
    .await
    {
        Ok(Ok(lid)) => Json(json!({ "ok": true, "id": lid })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_world_location(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        if !row_exists(&conn, "world_locations", id)? {
            return Ok(false);
        }
        delete_world_location(&conn, id)?;
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_add_world_relation(AxumPath(id): AxumPath<i64>, Json(req): Json<SaveRelationReq>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        add_character_relation(&conn, id, req)
    })
    .await
    {
        Ok(Ok(rid)) => Json(json!({ "ok": true, "id": rid })).into_response(),
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_delete_world_relation(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let conn = open_conn()?;
        if !row_exists(&conn, "character_relations", id)? {
            return Ok(false);
        }
        delete_character_relation(&conn, id)?;
        Ok(true)
    })
    .await
    {
        Ok(Ok(true)) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(false)) => err_resp(StatusCode::NOT_FOUND, "目标不存在或已删除"),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn api_character_world_context(AxumPath(id): AxumPath<i64>) -> Response {
    match tokio::task::spawn_blocking(move || {
        let conn = open_conn()?;
        get_character_world_context(&conn, id)
    })
    .await
    {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => db_err_resp(e),
        Err(e) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

fn local_host_allowed(host_header: &str, p: u16) -> bool {
    let h = host_header.trim().to_ascii_lowercase();
    let configured = host().trim().to_ascii_lowercase();
    let allowed = [
        format!("127.0.0.1:{}", p),
        format!("localhost:{}", p),
        format!("[::1]:{}", p),
        format!("{}:{}", configured, p),
    ];
    allowed.iter().any(|x| *x == h)
}

fn is_allowed_local_origin(origin: &str, p: u16) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    let allowed = [
        format!("http://127.0.0.1:{}", p),
        format!("http://localhost:{}", p),
        format!("http://[::1]:{}", p),
        "http://127.0.0.1:5173".to_string(),
        "http://localhost:5173".to_string(),
        "http://[::1]:5173".to_string(),
    ];
    allowed.iter().any(|x| *x == o)
}

fn percent_encode_utf8(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn harden_raw_file_response(resp: Response, path: &std::path::Path) -> Response {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let active = matches!(
        ext.as_str(),
        "html" | "htm" | "xhtml" | "svg" | "xml" | "js" | "mjs" | "css" | "wasm"
    );
    let mut resp = resp;
    let headers = resp.headers_mut();
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        HeaderName::from_static("x-frame-options"),
        HeaderValue::from_static("SAMEORIGIN"),
    );
    if active {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        let raw_fname = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "download.bin".to_string());
        let ascii_fallback: String = raw_fname
            .chars()
            .map(|c| {
                if c.is_ascii() && !matches!(c, '"' | '\r' | '\n' | '\\') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let ascii_fallback = if ascii_fallback.is_empty() {
            "download.bin".to_string()
        } else {
            ascii_fallback
        };
        let encoded_fname = percent_encode_utf8(&raw_fname);
        let disposition = format!(
            "attachment; filename=\"{}\"; filename*=UTF-8''{}",
            ascii_fallback, encoded_fname
        );
        let val = HeaderValue::from_str(&disposition)
            .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
        headers.insert(header::CONTENT_DISPOSITION, val);
    }
    resp
}

/// Security middleware: strict Host/Origin/Sec-Fetch checks for local-only API access,
/// plus defensive response headers against MIME sniffing and cross-site framing.
async fn local_origin_guard(State(actual_port): State<u16>, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let is_sensitive = path.starts_with("/api/") || path.starts_with("/media/");
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| local_host_allowed(h, actual_port))
        .unwrap_or(false);
    if !host_ok {
        return err_resp(StatusCode::FORBIDDEN, "安全拦截：Host 头不是本机服务地址");
    }

    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    if let Some(origin) = origin {
        if !is_allowed_local_origin(&origin, actual_port) {
            return err_resp(
                StatusCode::FORBIDDEN,
                format!("安全拦截：拒绝来自外部来源 ({}) 的跨域访问", origin),
            );
        }
    } else if is_sensitive {
        let sfs = req
            .headers()
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if sfs.eq_ignore_ascii_case("cross-site") || sfs.eq_ignore_ascii_case("same-site") {
            return err_resp(
                StatusCode::FORBIDDEN,
                "安全拦截：拒绝来自其他站点的跨站请求",
            );
        }
    }

    let mut resp = next.run(req).await;
    let headers = resp.headers_mut();
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        HeaderName::from_static("x-frame-options"),
        HeaderValue::from_static("SAMEORIGIN"),
    );
    headers.insert(
        HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("no-referrer"),
    );
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'self'"),
        );
    }
    resp
}

async fn api_not_found() -> Response {
    err_resp(StatusCode::NOT_FOUND, "接口不存在")
}

pub async fn serve_on_listener(
    listener: tokio::net::TcpListener,
    actual_port: u16,
) -> anyhow::Result<()> {
    init_db()?;
    // v1.14：启动后后台跑一次磁盘对账（不阻塞 HTTP 服务；失败只记日志，不影响启动）。
    spawn_startup_reconcile();

    let allowed_origins = [
        HeaderValue::from_str(&format!("http://127.0.0.1:{}", actual_port))?,
        HeaderValue::from_str(&format!("http://localhost:{}", actual_port))?,
        HeaderValue::from_str(&format!("http://[::1]:{}", actual_port))?,
        HeaderValue::from_static("http://127.0.0.1:5173"),
        HeaderValue::from_static("http://localhost:5173"),
        HeaderValue::from_static("http://[::1]:5173"),
    ];
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed_origins))
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION, header::ACCEPT]);

    let mut app = Router::new()
        .route("/api/summary", get(api_summary))
        .route("/api/characters", get(api_characters))
        .route("/api/characters/{id}/cover", patch(api_set_character_cover))
        .route("/api/characters/{id}/auto-classify", post(api_auto_classify_character))
        .route("/api/characters/{id}/topics", get(api_list_character_topics).post(api_create_character_topic))
        .route("/api/topics/{id}", patch(api_update_topic).delete(api_delete_topic))
        .route("/api/topics/{id}/assets", get(api_list_topic_assets).post(api_add_topic_assets))
        .route("/api/topics/{id}/export-report", get(api_export_topic_report))
        .route("/api/topics/{id}/assets/{asset_id}", patch(api_update_topic_asset).delete(api_remove_topic_asset))
        .route("/api/agent/ingest-topic", post(api_agent_ingest_topic))
        .route("/api/characters/{id}/world-context", get(api_character_world_context))
        .route("/api/worlds", get(api_list_worlds))
        .route("/api/worlds", post(api_save_world))
        .route("/api/worlds/{id}", get(api_get_world))
        .route("/api/worlds/{id}", delete(api_delete_world))
        .route("/api/worlds/{id}/members", post(api_world_member))
        .route("/api/worlds/locations", get(api_list_all_locations))
        .route("/api/worlds/{id}/locations", post(api_add_world_location))
        .route("/api/worlds/locations/{id}", delete(api_delete_world_location))
        .route("/api/worlds/{id}/relations", post(api_add_world_relation))
        .route("/api/worlds/relations/{id}", delete(api_delete_world_relation))
        .route("/api/tags", get(api_list_tags))
        .route("/api/tags", post(api_create_tag))
        .route("/api/tags/{id}", patch(api_update_tag).delete(api_delete_tag))
        .route("/api/tag-groups", patch(api_rename_tag_group))
        .route("/api/tag-groups/{name}", delete(api_delete_tag_group))
        .route("/api/ai-tags", get(api_list_ai_tags))
        .route("/api/ai-tags/{id}", patch(api_update_ai_tag))
        .route("/api/ai-tags/{id}", delete(api_delete_ai_tag))
        .route("/api/ai-tags/{id}/promote", post(api_promote_ai_tag))
        .route("/api/assets/{id}/ai-tag", post(api_trigger_ai_tag))
        .route("/api/assets/{id}/ai-tags", post(api_add_ai_tag))
        .route("/api/assets/batch-ai-tag", post(api_batch_ai_tag))
        .route("/api/presets/apply-tags", post(api_apply_preset_tags))
        .route("/api/templates", get(api_list_templates))
        .route("/api/templates", post(api_save_template))
        .route("/api/templates/{id}", delete(api_delete_template))
        .route("/api/templates/{id}/toggle", post(api_toggle_template))
        .route("/api/templates/{slug}/entities", get(api_list_template_entities))
        .route("/api/templates/{slug}/entities", post(api_save_template_entity))
        .route("/api/templates/entities/{id}", delete(api_delete_template_entity))
        .route("/api/templates/entities/{id}/assets", post(api_entity_assets))
        .route("/api/assets/{id}/custom-fields", get(api_get_asset_custom_fields))
        .route("/api/assets/{id}/custom-fields", post(api_save_asset_custom_fields))
        .route("/api/collections", get(api_list_collections))
        .route("/api/collections", post(api_create_collection))
        .route("/api/collections/{id}", delete(api_delete_collection))
        .route("/api/collections/{id}/assets", post(api_collection_assets))
        .route("/api/collections/{id}/export", post(api_export_collection))
        .route("/api/assets", get(api_assets))
        .route("/api/assets/facets", get(api_asset_facets))
        .route("/api/assets/batch-update", post(api_batch_update))
        // v1.14：静态段 reconcile 要排在 /api/assets/{id} 之前（axum 静态段优先匹配）
        .route("/api/assets/reconcile", post(api_reconcile_assets))
        .route("/api/assets/{id}", get(api_asset_detail))
        .route("/api/assets/{id}", patch(api_update_asset))
        .route("/api/assets/{id}/set-canonical", post(api_set_canonical))
        .route("/api/assets/{id}/rollback-canonical", post(api_rollback_canonical))
        .route("/api/assets/{id}/prompts", post(api_add_prompt))
        .route("/api/assets/{id}/safe-remove", post(api_safe_remove))
        .route("/api/assets/{id}/reveal", post(api_reveal_in_finder))
        .route("/api/assets/{id}/copy-image", post(api_copy_asset_image))
        .route("/api/assets/{id}/topics", get(api_asset_topics))
        .route("/api/agent/providers", get(api_list_agent_providers))
        .route("/api/agent/providers", post(api_save_agent_provider))
        .route("/api/agent/providers/{id}", delete(api_delete_agent_provider))
        .route("/api/agent/chat", post(api_agent_chat))
        .route("/api/agent/tools", get(api_agent_tools))
        .route("/api/agent/execute-tool", post(api_agent_execute_tool))
        .route("/api/pending-deletes", get(api_list_pending_deletes))
        .route("/api/pending-deletes/stage", post(api_stage_pending_deletes))
        .route("/api/pending-deletes/{id}/restore", post(api_restore_pending_delete))
        .route("/api/pending-deletes/open-trash", post(api_open_trash_folder))
        .route("/api/fs/roots", get(api_fs_roots))
        .route("/api/fs/browse", get(api_fs_browse))
        .route("/api/fs/thumb", get(api_fs_thumb))
        .route("/api/fs/raw", get(api_fs_raw))
        .route("/api/fs/document-text", get(api_fs_document_text))
        .route("/api/fs/open", post(api_fs_open))
        .route("/api/fs/reveal", post(api_fs_reveal))
        .route("/api/fs/mkdir", post(api_fs_mkdir))
        .route("/api/fs/sync-manifest", post(api_fs_sync_manifest))
        .route("/api/fs/quick-index", post(api_fs_quick_index))
        .route("/api/fs/import-files", post(api_fs_import_files))
        .route("/api/fs/annotate", post(api_fs_annotate))
        .route("/api/fs/stage-delete", post(api_fs_stage_delete))
        .route("/api/fs/rename", post(api_fs_rename))
        .route("/api/fs/duplicate", post(api_fs_duplicate))
        .route("/api/fs/copy", post(api_fs_copy))
        .route("/api/fs/move", post(api_fs_move))
        .route("/api/fs/batch-rename", post(api_fs_batch_rename))
        .route("/api/lineage/{id}", get(api_lineage))
        .route("/api/lineage", post(api_add_lineage))
        .route("/api/lineage/{id}", delete(api_delete_lineage))
        .route("/api/batch-claim", post(api_batch_claim))
        .route("/api/scan-roots", get(api_scan_roots))
        .route("/api/scan-roots", post(api_add_scan_root))
        // v1.12：静态段 stats 要排在 /api/scan-roots/{id} 之前（axum 静态段优先匹配）
        .route("/api/scan-roots/stats", get(api_scan_roots_stats))
        .route("/api/scan-roots/{id}", patch(api_update_scan_root))
        .route("/api/scan-roots/{id}", delete(api_delete_scan_root))
        .route("/api/scan-roots/{id}/stats", get(api_scan_root_stats))
        .route("/api/asset-extensions", get(api_asset_extensions))
        .route("/api/scan", post(api_trigger_scan))
        .route("/api/packs", get(api_list_packs))
        .route("/api/packs", post(api_build_pack))
        .route("/api/sync/profiles", get(api_list_sync_profiles))
        .route("/api/sync/profiles", post(api_save_sync_profile))
        .route("/api/sync/profiles/{id}", delete(api_delete_sync_profile))
        .route("/api/sync/push", post(api_sync_push))
        .route("/api/sync/pull", post(api_sync_pull))
        .route("/api/nas-backup/config", get(api_get_nas_backup))
        .route("/api/nas-backup/config", post(api_save_nas_backup))
        .route("/api/nas-backup/run", post(api_run_nas_backup))
        .route("/api/provenance/overview", get(api_provenance_overview))
        .route("/api/provenance/sessions", get(api_provenance_sessions))
        .route("/api/provenance/characters", get(api_provenance_characters))
        .route("/api/provenance/characters/{id}", get(api_provenance_character))
        .route(
            "/api/provenance/characters/{id}/export",
            get(api_provenance_character_export),
        )
        .route("/api/provenance/export", get(api_provenance_export))
        .route("/api/provenance/backfill", post(api_provenance_backfill))
        .route("/api/provenance/attach", post(api_provenance_attach))
        .route("/api/provenance/entries/{id}", patch(api_provenance_update_entry))
        .route("/media/thumb/{name}", get(media_thumb))
        .route("/media/raw/{id}", get(media_raw))
        .route("/api/{*rest}", any(api_not_found))
        .route("/media/{*rest}", any(api_not_found));

    let dist = dist_dir();
    if dist.join("index.html").exists() {
        let serve = ServeDir::new(&dist).not_found_service(ServeFile::new(dist.join("index.html")));
        app = app.fallback_service(serve);
    }
    // 安全层与 CORS 必须包住静态 fallback，避免 index.html / 前端资源绕过响应头加固。
    let app = app
        .layer(middleware::from_fn_with_state(actual_port, local_origin_guard))
        .layer(cors);

    axum::serve(listener, app).await?;
    Ok(())
}

pub async fn run_cli_server() -> anyhow::Result<()> {
    let p = port();
    let addr: SocketAddr = format!("{}:{}", host(), p).parse()?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let actual_port = listener.local_addr()?.port();
    println!(
        "OC Asset Studio (Rust/Axum) listening on http://{}:{}",
        host(),
        actual_port
    );
    serve_on_listener(listener, actual_port).await
}
