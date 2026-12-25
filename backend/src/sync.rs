use anyhow::{anyhow, bail, Result};
use argon2::Argon2;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use crate::db::{open_conn, rebuild_fts, utc_now_iso};

const MAGIC_HEADER: &[u8; 8] = b"ASENC001";
const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncProfile {
    pub id: i64,
    pub name: String,
    pub target_kind: String, // "folder" | "webdav" | "http_s3"
    pub endpoint: String,    // local sync folder path, WebDAV URL, or S3/HTTP object URL
    pub username: String,
    pub has_secret: bool,
    pub last_synced_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SaveSyncProfileReq {
    pub id: Option<i64>,
    pub name: String,
    pub target_kind: String,
    pub endpoint: String,
    pub username: Option<String>,
    pub secret: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RunSyncReq {
    pub profile_id: i64,
    pub passphrase: String,
}

pub fn ensure_sync_table() -> Result<()> {
    let conn = open_conn()?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS sync_profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            target_kind TEXT NOT NULL DEFAULT 'folder',
            endpoint TEXT NOT NULL,
            username TEXT NOT NULL DEFAULT '',
            secret TEXT NOT NULL DEFAULT '',
            last_synced_at TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    )?;
    Ok(())
}

pub fn list_sync_profiles() -> Result<Vec<SyncProfile>> {
    ensure_sync_table()?;
    let conn = open_conn()?;
    let mut stmt = conn.prepare(
        "SELECT id, name, target_kind, endpoint, username, secret, last_synced_at FROM sync_profiles ORDER BY id ASC",
    )?;
    let list = stmt
        .query_map([], |r| {
            let sec: String = r.get(5)?;
            Ok(SyncProfile {
                id: r.get(0)?,
                name: r.get(1)?,
                target_kind: r.get(2)?,
                endpoint: r.get(3)?,
                username: r.get(4)?,
                has_secret: !sec.trim().is_empty(),
                last_synced_at: r.get(6)?,
            })
        })?
        .filter_map(|x| x.ok())
        .collect();
    Ok(list)
}

pub fn save_sync_profile(req: SaveSyncProfileReq) -> Result<i64> {
    ensure_sync_table()?;
    let name = req.name.trim().to_string();
    let endpoint = req.endpoint.trim().to_string();
    if name.is_empty() || (endpoint.is_empty() && req.target_kind != "quark") {
        bail!("配置名称和同步目标路径/URL 不能为空");
    }
    let conn = open_conn()?;
    let now = utc_now_iso();
    if let Some(id) = req.id {
        if let Some(ref sec) = req.secret {
            if !sec.trim().is_empty() {
                conn.execute(
                    "UPDATE sync_profiles SET name=?1, target_kind=?2, endpoint=?3, username=?4, secret=?5 WHERE id=?6",
                    params![name, req.target_kind, endpoint, req.username.unwrap_or_default(), sec.trim(), id],
                )?;
                return Ok(id);
            }
        }
        conn.execute(
            "UPDATE sync_profiles SET name=?1, target_kind=?2, endpoint=?3, username=?4 WHERE id=?5",
            params![name, req.target_kind, endpoint, req.username.unwrap_or_default(), id],
        )?;
        Ok(id)
    } else {
        conn.execute(
            "INSERT INTO sync_profiles (name, target_kind, endpoint, username, secret, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![
                name,
                req.target_kind,
                endpoint,
                req.username.unwrap_or_default(),
                req.secret.unwrap_or_default().trim(),
                now
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete_sync_profile(id: i64) -> Result<()> {
    ensure_sync_table()?;
    let conn = open_conn()?;
    conn.execute("DELETE FROM sync_profiles WHERE id = ?1", [id])?;
    Ok(())
}

/// Derive a 256-bit key from passphrase + random 16-byte salt using Argon2id
fn derive_key(passphrase: &str, salt: &[u8]) -> Result<[u8; 32]> {
    if passphrase.len() < 4 {
        bail!("加密口令长度至少需要 4 位");
    }
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|e| anyhow!("Argon2id 密钥派生失败: {}", e))?;
    Ok(key)
}

/// Zero-knowledge E2EE encrypt: Magic(8) || Salt(16) || Nonce(24) || XChaCha20-Poly1305 Ciphertext
pub fn encrypt_blob(plaintext: &[u8], passphrase: &str) -> Result<Vec<u8>> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);

    let key = derive_key(passphrase, &salt)?;
    let cipher = XChaCha20Poly1305::new(&key.into());
    let nonce = XNonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|_| anyhow!("XChaCha20-Poly1305 加密失败"))?;

    let mut out = Vec::with_capacity(8 + SALT_LEN + NONCE_LEN + ciphertext.len());
    out.extend_from_slice(MAGIC_HEADER);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Zero-knowledge E2EE decrypt + AEAD tamper verification
pub fn decrypt_blob(blob: &[u8], passphrase: &str) -> Result<Vec<u8>> {
    let header_len = 8 + SALT_LEN + NONCE_LEN;
    if blob.len() < header_len + 16 || &blob[0..8] != MAGIC_HEADER {
        bail!("无效的加密同步包格式（魔数校验失败）");
    }
    let salt = &blob[8..8 + SALT_LEN];
    let nonce_bytes = &blob[8 + SALT_LEN..header_len];
    let ciphertext = &blob[header_len..];

    let key = derive_key(passphrase, salt)?;
    let cipher = XChaCha20Poly1305::new(&key.into());
    let nonce = XNonce::from_slice(nonce_bytes);
    cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| anyhow!("解密失败：口令错误或云端密文已被篡改（Poly1305 校验未通过）"))
}

/// Export cross-platform metadata snapshot keyed by asset SHA-256 (independent of OS file paths)
fn build_metadata_snapshot() -> Result<Value> {
    let conn = open_conn()?;

    let tags: Vec<Value> = {
        let mut s = conn.prepare("SELECT name, color, group_name FROM tags")?;
        let x = s
            .query_map([], |r| {
                Ok(json!({
                    "name": r.get::<_, String>(0)?,
                    "color": r.get::<_, String>(1)?,
                    "group_name": r.get::<_, String>(2)?
                }))
            })?
            .filter_map(|v| v.ok())
            .collect();
        x
    };

    let collections: Vec<Value> = {
        let mut s = conn.prepare("SELECT name, description, color FROM collections")?;
        let x = s
            .query_map([], |r| {
                Ok(json!({
                    "name": r.get::<_, String>(0)?,
                    "description": r.get::<_, String>(1)?,
                    "color": r.get::<_, String>(2)?
                }))
            })?
            .filter_map(|v| v.ok())
            .collect();
        x
    };

    let custom_templates: Vec<Value> = {
        let mut s = conn.prepare(
            "SELECT slug, name, hub_title, entity_label, compare_title, default_view, fields_json FROM workspace_templates WHERE is_builtin = 0",
        )?;
        let x = s
            .query_map([], |r| {
                Ok(json!({
                    "slug": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "hub_title": r.get::<_, String>(2)?,
                    "entity_label": r.get::<_, String>(3)?,
                    "compare_title": r.get::<_, String>(4)?,
                    "default_view": r.get::<_, String>(5)?,
                    "fields_json": r.get::<_, String>(6)?
                }))
            })?
            .filter_map(|v| v.ok())
            .collect();
        x
    };

    let asset_meta: Vec<Value> = {
        let mut s = conn.prepare(
            r#"
            SELECT a.sha256, a.status, a.rating, a.iteration_note, a.stack_key, a.version_num,
                   COALESCE(GROUP_CONCAT(DISTINCT t.name), ''),
                   COALESCE(GROUP_CONCAT(DISTINCT c.name), '')
            FROM assets a
            LEFT JOIN asset_tags atg ON atg.asset_id = a.id
            LEFT JOIN tags t ON t.id = atg.tag_id
            LEFT JOIN collection_assets ca ON ca.asset_id = a.id
            LEFT JOIN collections c ON c.id = ca.collection_id
            WHERE a.is_removed = 0 AND a.on_disk = 1 AND (a.rating > 0 OR a.status != 'draft' OR a.iteration_note != '' OR atg.tag_id IS NOT NULL OR ca.collection_id IS NOT NULL)
            GROUP BY a.id
            "#,
        )?;
        let x = s
            .query_map([], |r| {
                let tags_str: String = r.get(6)?;
                let cols_str: String = r.get(7)?;
                Ok(json!({
                    "sha256": r.get::<_, String>(0)?,
                    "status": r.get::<_, String>(1)?,
                    "rating": r.get::<_, i64>(2)?,
                    "iteration_note": r.get::<_, String>(3)?,
                    "stack_key": r.get::<_, String>(4)?,
                    "version_num": r.get::<_, i64>(5)?,
                    "tags": tags_str.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect::<Vec<_>>(),
                    "collections": cols_str.split(',').map(|x| x.trim()).filter(|x| !x.is_empty()).collect::<Vec<_>>()
                }))
            })?
            .filter_map(|v| v.ok())
            .collect();
        x
    };

    Ok(json!({
        "schema_version": 1,
        "exported_at": utc_now_iso(),
        "tags": tags,
        "collections": collections,
        "custom_templates": custom_templates,
        "assets": asset_meta
    }))
}

/// Merge decrypted snapshot into local SQLite by SHA-256 (cross-platform safe, non-destructive)
fn apply_metadata_snapshot(snap: &Value) -> Result<Value> {
    let conn = open_conn()?;
    let now = utc_now_iso();

    let mut merged_tags = 0usize;
    let mut merged_cols = 0usize;
    let mut merged_templates = 0usize;
    let mut merged_assets = 0usize;

    if let Some(arr) = snap["tags"].as_array() {
        for t in arr {
            if let Some(name) = t["name"].as_str() {
                merged_tags += conn.execute(
                    "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1,?2,?3,?4)",
                    params![
                        name,
                        t["color"].as_str().unwrap_or("#67E8F9"),
                        t["group_name"].as_str().unwrap_or("同步"),
                        now
                    ],
                )?;
            }
        }
    }

    if let Some(arr) = snap["collections"].as_array() {
        for c in arr {
            if let Some(name) = c["name"].as_str() {
                merged_cols += conn.execute(
                    "INSERT OR IGNORE INTO collections (name, description, color, created_at) VALUES (?1,?2,?3,?4)",
                    params![
                        name,
                        c["description"].as_str().unwrap_or(""),
                        c["color"].as_str().unwrap_or("#A78BFA"),
                        now
                    ],
                )?;
            }
        }
    }

    if let Some(arr) = snap["custom_templates"].as_array() {
        for tpl in arr {
            if let (Some(slug), Some(name)) = (tpl["slug"].as_str(), tpl["name"].as_str()) {
                merged_templates += conn.execute(
                    "INSERT OR IGNORE INTO workspace_templates (slug, name, hub_title, entity_label, compare_title, default_view, is_builtin, fields_json, created_at) VALUES (?1,?2,?3,?4,?5,?6,0,?7,?8)",
                    params![
                        slug,
                        name,
                        tpl["hub_title"].as_str().unwrap_or(name),
                        tpl["entity_label"].as_str().unwrap_or("项目"),
                        tpl["compare_title"].as_str().unwrap_or("对比台"),
                        tpl["default_view"].as_str().unwrap_or("masonry"),
                        tpl["fields_json"].as_str().unwrap_or("[]"),
                        now
                    ],
                )?;
            }
        }
    }

    let tag_map: HashMap<String, i64> = {
        let mut s = conn.prepare("SELECT name, id FROM tags")?;
        let x = s
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .filter_map(|v| v.ok())
            .collect();
        x
    };
    let col_map: HashMap<String, i64> = {
        let mut s = conn.prepare("SELECT name, id FROM collections")?;
        let x = s
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .filter_map(|v| v.ok())
            .collect();
        x
    };

    if let Some(arr) = snap["assets"].as_array() {
        for a in arr {
            let Some(sha) = a["sha256"].as_str() else {
                continue;
            };
            let Ok(aid) = conn.query_row::<i64, _, _>("SELECT id FROM assets WHERE sha256 = ?1", [sha], |r| r.get(0)) else {
                continue;
            };
            let rating = a["rating"].as_i64().unwrap_or(0);
            let status = a["status"].as_str().unwrap_or("draft");
            let note = a["iteration_note"].as_str().unwrap_or("");
            conn.execute(
                "UPDATE assets SET rating = MAX(rating, ?1), status = CASE WHEN ?2='final' THEN 'final' ELSE status END, iteration_note = CASE WHEN iteration_note='' THEN ?3 ELSE iteration_note END, updated_at = ?4 WHERE id = ?5",
                params![rating, status, note, now, aid],
            )?;
            if let Some(tlist) = a["tags"].as_array() {
                for tn in tlist.iter().filter_map(|x| x.as_str()) {
                    if let Some(&tid) = tag_map.get(tn) {
                        let _ = conn.execute(
                            "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                            params![aid, tid],
                        );
                    }
                }
            }
            if let Some(clist) = a["collections"].as_array() {
                for cn in clist.iter().filter_map(|x| x.as_str()) {
                    if let Some(&cid) = col_map.get(cn) {
                        let _ = conn.execute(
                            "INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, sort_order, added_at) VALUES (?1, ?2, 0, ?3)",
                            params![cid, aid, now],
                        );
                    }
                }
            }
            merged_assets += 1;
        }
    }

    rebuild_fts(&conn)?;
    Ok(json!({
        "ok": true,
        "merged_tags": merged_tags,
        "merged_collections": merged_cols,
        "merged_templates": merged_templates,
        "merged_assets": merged_assets
    }))
}

fn load_profile_secret(profile_id: i64) -> Result<(String, String, String, String, String)> {
    ensure_sync_table()?;
    let conn = open_conn()?;
    let row = conn.query_row(
        "SELECT name, target_kind, endpoint, username, secret FROM sync_profiles WHERE id = ?1",
        [profile_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    Ok(row)
}

pub async fn push_encrypted_sync(profile_id: i64, passphrase: String) -> Result<Value> {
    let (name, kind, endpoint, username, secret) =
        tokio::task::spawn_blocking(move || load_profile_secret(profile_id)).await??;
    let snap = tokio::task::spawn_blocking(build_metadata_snapshot).await??;
    let plaintext = serde_json::to_vec(&snap)?;
    let pass_enc = passphrase.clone();
    let encrypted = tokio::task::spawn_blocking(move || encrypt_blob(&plaintext, &pass_enc)).await??;
    let enc_bytes = encrypted.len();

    let target_desc = match kind.as_str() {
        "folder" => {
            let dir = PathBuf::from(&endpoint);
            fs::create_dir_all(&dir)?;
            let file_path = dir.join("asset-studio-vault.studio-sync.enc");
            let tmp_path = dir.join("asset-studio-vault.studio-sync.enc.tmp");
            fs::write(&tmp_path, &encrypted)?;
            fs::rename(&tmp_path, &file_path)?;
            file_path.to_string_lossy().to_string()
        }
        "quark" => {
            let cli_path = std::env::var("QUARK_DRIVE_CLI")
                .map(PathBuf::from)
                .unwrap_or_else(|_| {
                    let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/mac".to_string());
                    PathBuf::from(home).join(".codex/skills/quarkclouddrive/scripts/quark-drive.cjs")
                });
            if !cli_path.exists() {
                bail!("未找到夸克网盘 CLI: {}", cli_path.display());
            }
            let stage_dir = crate::config::cache_root().join("cloud-backups");
            fs::create_dir_all(&stage_dir)?;
            let day = chrono::Local::now().format("%Y-%m-%d").to_string();
            let file_path = stage_dir.join(format!("asset-studio-vault-{}.studio-sync.enc", day));
            let tmp_path = stage_dir.join(format!("asset-studio-vault-{}.studio-sync.enc.tmp", day));
            fs::write(&tmp_path, &encrypted)?;
            fs::rename(&tmp_path, &file_path)?;

            let mut cmd = tokio::process::Command::new("node");
            cmd.env("NO_PROXY", "*")
                .env("no_proxy", "*")
                .env("NODE_OPTIONS", "--dns-result-order=ipv4first")
                .arg(&cli_path)
                .arg("upload")
                .arg(&file_path);
            if !endpoint.trim().is_empty() {
                cmd.arg("--parent-fid").arg(endpoint.trim());
            }
            let out = cmd.output().await?;
            if !out.status.success() {
                bail!(
                    "夸克网盘上传失败: {}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
            }
            format!("夸克网盘 ({})", file_path.file_name().unwrap_or_default().to_string_lossy())
        }
        "webdav" | "http_s3" | "qiniu" => {
            let url = if endpoint.ends_with(".enc") {
                endpoint.clone()
            } else {
                format!("{}/asset-studio-vault.studio-sync.enc", endpoint.trim_end_matches('/'))
            };
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(60))
                .build()?;
            let mut rb = client.put(&url).body(encrypted);
            if !username.is_empty() {
                rb = rb.basic_auth(username, Some(secret));
            } else if !secret.is_empty() {
                rb = rb.bearer_auth(secret);
            }
            let resp = rb.send().await?;
            if !resp.status().is_success() {
                bail!("远端推送失败 ({}): {}", resp.status(), resp.text().await.unwrap_or_default());
            }
            url
        }
        _ => bail!("不支持的同步类型: {}", kind),
    };

    let _ = tokio::task::spawn_blocking(move || -> Result<()> {
        let conn = open_conn()?;
        conn.execute(
            "UPDATE sync_profiles SET last_synced_at = ?1 WHERE id = ?2",
            params![utc_now_iso(), profile_id],
        )?;
        Ok(())
    })
    .await;

    Ok(json!({
        "ok": true,
        "profile": name,
        "cipher": "Argon2id + XChaCha20-Poly1305",
        "encrypted_bytes": enc_bytes,
        "target": target_desc,
        "assets_in_snapshot": snap["assets"].as_array().map(|a| a.len()).unwrap_or(0)
    }))
}

pub async fn pull_encrypted_sync(profile_id: i64, passphrase: String) -> Result<Value> {
    let (_name, kind, endpoint, username, secret) =
        tokio::task::spawn_blocking(move || load_profile_secret(profile_id)).await??;

    let encrypted = match kind.as_str() {
        "folder" => {
            let file_path = PathBuf::from(&endpoint).join("asset-studio-vault.studio-sync.enc");
            if !file_path.exists() {
                bail!("目标目录中未找到加密同步包: {}", file_path.display());
            }
            fs::read(&file_path)?
        }
        "quark" => {
            let stage_dir = crate::config::cache_root().join("cloud-backups");
            let day = chrono::Local::now().format("%Y-%m-%d").to_string();
            let file_path = stage_dir.join(format!("asset-studio-vault-{}.studio-sync.enc", day));
            if !file_path.exists() {
                bail!("请先从夸克网盘下载 .studio-sync.enc 密文包到 {} 后再执行解密拉取", stage_dir.display());
            }
            fs::read(&file_path)?
        }
        "webdav" | "http_s3" | "qiniu" => {
            let url = if endpoint.ends_with(".enc") {
                endpoint.clone()
            } else {
                format!("{}/asset-studio-vault.studio-sync.enc", endpoint.trim_end_matches('/'))
            };
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(60))
                .build()?;
            let mut rb = client.get(&url);
            if !username.is_empty() {
                rb = rb.basic_auth(username, Some(secret));
            } else if !secret.is_empty() {
                rb = rb.bearer_auth(secret);
            }
            let resp = rb.send().await?;
            if !resp.status().is_success() {
                bail!("远端拉取失败 ({})", resp.status());
            }
            resp.bytes().await?.to_vec()
        }
        _ => bail!("不支持的同步类型: {}", kind),
    };

    let pass_dec = passphrase.clone();
    let plaintext = tokio::task::spawn_blocking(move || decrypt_blob(&encrypted, &pass_dec)).await??;
    let snap: Value = serde_json::from_slice(&plaintext)?;
    let merge_res = tokio::task::spawn_blocking(move || apply_metadata_snapshot(&snap)).await??;

    let _ = tokio::task::spawn_blocking(move || -> Result<()> {
        let conn = open_conn()?;
        conn.execute(
            "UPDATE sync_profiles SET last_synced_at = ?1 WHERE id = ?2",
            params![utc_now_iso(), profile_id],
        )?;
        Ok(())
    })
    .await;

    Ok(merge_res)
}

// ---------------------------------------------------------------------------
// 本地 NAS 定时增量备份（配置管理 + macOS LaunchAgent 调度 + 立即备份）
// ---------------------------------------------------------------------------

const NAS_LAUNCHD_LABEL: &str = "studio.local.oc-asset-studio.nas-backup";
#[cfg(not(target_os = "windows"))]
const NAS_DEFAULT_TARGET: &str = "/Volumes/NAS_4TB/OC-Asset-Studio-Backup";

fn nas_default_target() -> String {
    #[cfg(target_os = "windows")]
    {
        return crate::config::studio_dir()
            .join("nas-backup")
            .to_string_lossy()
            .to_string();
    }
    #[cfg(not(target_os = "windows"))]
    {
        NAS_DEFAULT_TARGET.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NasBackupConfig {
    pub enabled: bool,
    pub target_dir: String,
    /// "off" | "hourly" | "daily" | "weekly"
    pub schedule_kind: String,
    pub hour: u32,
    pub minute: u32,
    /// 0=Sunday .. 6=Saturday
    pub weekday: u32,
    pub include_images: bool,
    pub include_db: bool,
}

impl Default for NasBackupConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            target_dir: nas_default_target(),
            schedule_kind: "daily".to_string(),
            hour: 3,
            minute: 0,
            weekday: 0,
            include_images: true,
            include_db: true,
        }
    }
}

fn nas_config_path() -> PathBuf {
    crate::config::db_dir().join("nas-backup-config.json")
}

fn nas_status_path() -> PathBuf {
    crate::config::db_dir().join("nas-backup-status.json")
}

fn nas_plist_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        return crate::config::studio_dir().join(format!("{}.plist", NAS_LAUNCHD_LABEL));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/mac".to_string());
        PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{}.plist", NAS_LAUNCHD_LABEL))
    }
}

fn nas_script_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        return crate::config::studio_dir().join("scripts").join("oc-studio-nas-backup");
    }
    #[cfg(not(target_os = "windows"))]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/mac".to_string());
        PathBuf::from(home).join(".local/bin/oc-studio-nas-backup")
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn detect_nas_mount_info(target_dir: &str) -> Value {
    #[cfg(target_os = "windows")]
    {
        let tp = PathBuf::from(target_dir);
        let mounted = tp.exists() || tp.parent().map(|p| p.exists()).unwrap_or(false);
        let volume_name = tp
            .components()
            .next()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .unwrap_or_default();
        let mut volumes = Vec::new();
        for letter in b'C'..=b'Z' {
            let root = format!("{}:\\", letter as char);
            if PathBuf::from(&root).exists() {
                volumes.push(root);
            }
        }
        return json!({
            "mounted": mounted,
            "volume_name": volume_name,
            "avail_gb": 0.0,
            "total_gb": 0.0,
            "volumes": volumes,
        });
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut mounted = false;
        let mut volume_name = String::new();
        let mut avail_gb: f64 = 0.0;
        let mut total_gb: f64 = 0.0;

        let tp = PathBuf::from(target_dir);
        let comps: Vec<String> = tp
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        let check_path = if comps.len() >= 3 && comps[0] == "/" && comps[1] == "Volumes" {
            volume_name = comps[2].clone();
            PathBuf::from("/Volumes").join(&volume_name)
        } else {
            tp.parent().map(|p| p.to_path_buf()).unwrap_or(tp.clone())
        };

        if check_path.exists() {
            // 用 df -k 同时确认挂载与可用空间
            if let Ok(out) = std::process::Command::new("df")
                .arg("-k")
                .arg(&check_path)
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout);
                    if let Some(line) = s.lines().nth(1) {
                        let cols: Vec<&str> = line.split_whitespace().collect();
                        if cols.len() >= 6 {
                            let mount_point = cols[cols.len() - 1];
                            if volume_name.is_empty() || mount_point == check_path.to_string_lossy() {
                                mounted = true;
                                if let Ok(kb_tot) = cols[1].parse::<u64>() {
                                    total_gb = (kb_tot as f64) / (1024.0 * 1024.0);
                                }
                                if let Ok(kb_avail) = cols[3].parse::<u64>() {
                                    avail_gb = (kb_avail as f64) / (1024.0 * 1024.0);
                                }
                            }
                        }
                    }
                }
            }
        }

        // 枚举 /Volumes 下已挂载的外接/NAS 卷供参考
        let mut volumes = Vec::new();
        if let Ok(entries) = fs::read_dir("/Volumes") {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name == "Macintosh HD" || name == "Recovery" || name.starts_with('.') {
                    continue;
                }
                volumes.push(format!("/Volumes/{}", name));
            }
        }
        volumes.sort();

        json!({
            "mounted": mounted,
            "volume_name": volume_name,
            "avail_gb": (avail_gb * 10.0).round() / 10.0,
            "total_gb": (total_gb * 10.0).round() / 10.0,
            "volumes": volumes,
        })
    }
}

fn is_launchd_loaded() -> bool {
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
    #[cfg(target_os = "macos")]
    {
        let uid = std::process::Command::new("id")
            .arg("-u")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default();
        if uid.is_empty() {
            return false;
        }
        std::process::Command::new("launchctl")
            .args(["print", &format!("gui/{}/{}", uid, NAS_LAUNCHD_LABEL)])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

fn sync_launchd_agent(cfg: &NasBackupConfig) -> Result<bool> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = cfg;
        return Ok(false);
    }

    #[cfg(target_os = "macos")]
    {
        let plist_path = nas_plist_path();
        let uid = std::process::Command::new("id")
            .arg("-u")
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_else(|| "501".to_string());
        let domain = format!("gui/{}", uid);

        // 先卸载旧任务（若存在，忽略未加载错误）
        let _ = std::process::Command::new("launchctl")
            .args(["bootout", &format!("{}/{}", domain, NAS_LAUNCHD_LABEL)])
            .output();

        if !cfg.enabled || cfg.schedule_kind == "off" {
            return Ok(false);
        }

        let script = nas_script_path();
        if !script.exists() {
            bail!("未找到 NAS 备份脚本：{}", script.display());
        }

        if let Some(parent) = plist_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let log_dir = PathBuf::from("/Volumes/LQ1000/build-cache.noindex/logs");
        let _ = fs::create_dir_all(&log_dir);
        let log_file = if log_dir.exists() {
            log_dir.join("oc-studio-nas-backup.log")
        } else {
            PathBuf::from("/tmp/oc-studio-nas-backup.log")
        };

        let (python_bin, _python_args) = crate::config::find_python()
            .unwrap_or_else(|| ("/usr/bin/python3".to_string(), vec![]));
        let studio_dir = crate::config::studio_dir().to_string_lossy().to_string();
        let schedule_xml = match cfg.schedule_kind.as_str() {
            "hourly" => format!(
                "    <key>StartCalendarInterval</key>\n    <dict>\n        <key>Minute</key>\n        <integer>{}</integer>\n    </dict>",
                cfg.minute.min(59)
            ),
            "weekly" => format!(
                "    <key>StartCalendarInterval</key>\n    <dict>\n        <key>Weekday</key>\n        <integer>{}</integer>\n        <key>Hour</key>\n        <integer>{}</integer>\n        <key>Minute</key>\n        <integer>{}</integer>\n    </dict>",
                cfg.weekday.min(6),
                cfg.hour.min(23),
                cfg.minute.min(59)
            ),
            _ => format!(
                "    <key>StartCalendarInterval</key>\n    <dict>\n        <key>Hour</key>\n        <integer>{}</integer>\n        <key>Minute</key>\n        <integer>{}</integer>\n    </dict>",
                cfg.hour.min(23),
                cfg.minute.min(59)
            ),
        };

        let plist_xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{python_bin}</string>
        <string>{script}</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>OC_STUDIO_DIR</key>
        <string>{studio_dir}</string>
    </dict>
{schedule_xml}
    <key>StandardOutPath</key>
    <string>{log_file}</string>
    <key>StandardErrorPath</key>
    <string>{log_file}</string>
</dict>
</plist>
"#,
            label = xml_escape(NAS_LAUNCHD_LABEL),
            python_bin = xml_escape(&python_bin),
            script = xml_escape(&script.to_string_lossy()),
            studio_dir = xml_escape(&studio_dir),
            schedule_xml = schedule_xml,
            log_file = xml_escape(&log_file.to_string_lossy()),
        );

        fs::write(&plist_path, plist_xml)?;
        let out = std::process::Command::new("launchctl")
            .args(["bootstrap", &domain, &plist_path.to_string_lossy()])
            .output()?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            bail!("注册 macOS 定时任务失败: {}", err.trim());
        }
        Ok(true)
    }
}

pub fn get_nas_backup_state() -> Result<Value> {
    let cfg: NasBackupConfig = fs::read_to_string(nas_config_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let status: Option<Value> = fs::read_to_string(nas_status_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    let mount_info = detect_nas_mount_info(&cfg.target_dir);
    let launchd_loaded = is_launchd_loaded();
    Ok(json!({
        "config": cfg,
        "status": status,
        "mount_info": mount_info,
        "launchd_loaded": launchd_loaded,
        "plist_path": nas_plist_path().to_string_lossy(),
    }))
}

pub fn save_nas_backup_config(mut cfg: NasBackupConfig) -> Result<Value> {
    cfg.target_dir = cfg.target_dir.trim().to_string();
    if cfg.target_dir.is_empty() {
        bail!("NAS 目标路径不能为空");
    }
    cfg.hour = cfg.hour.min(23);
    cfg.minute = cfg.minute.min(59);
    cfg.weekday = cfg.weekday.min(6);
    if !matches!(cfg.schedule_kind.as_str(), "off" | "hourly" | "daily" | "weekly") {
        cfg.schedule_kind = "daily".to_string();
    }
    if cfg.schedule_kind == "off" {
        cfg.enabled = false;
    }

    // 先同步后台定时任务，成功后再落盘配置，避免失败时配置与真实调度状态不一致
    let loaded = sync_launchd_agent(&cfg)?;
    let p = nas_config_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&p, serde_json::to_string_pretty(&cfg)?)?;
    let mut state = get_nas_backup_state()?;
    if let Some(obj) = state.as_object_mut() {
        obj.insert("ok".to_string(), json!(true));
        obj.insert("launchd_loaded".to_string(), json!(loaded));
    }
    Ok(state)
}

pub fn run_nas_backup_now(target_override: Option<String>) -> Result<Value> {
    let script = nas_script_path();
    if !script.exists() {
        bail!("未找到 NAS 备份脚本：{}", script.display());
    }
    let (python_bin, python_args) = crate::config::find_python().unwrap_or_else(|| {
        if cfg!(target_os = "windows") {
            ("python".to_string(), vec![])
        } else {
            ("/usr/bin/python3".to_string(), vec![])
        }
    });
    let mut cmd = std::process::Command::new(python_bin);
    cmd.args(&python_args)
        .arg(&script)
        .arg("--run-now")
        .env("OC_STUDIO_DIR", crate::config::studio_dir());
    if let Some(t) = target_override {
        let trimmed = t.trim();
        if !trimmed.is_empty() {
            cmd.arg("--target").arg(trimmed);
        }
    }
    let out = cmd.output()?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if let Ok(val) = serde_json::from_str::<Value>(&stdout) {
        return Ok(val);
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    bail!(
        "NAS 备份执行失败 (exit={}): {} {}",
        out.status.code().unwrap_or(-1),
        stdout,
        stderr
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_e2ee_roundtrip_and_tamper_rejection() {
        let secret_msg = b"{\"assets\":[{\"sha256\":\"abc123\",\"rating\":5}]}";
        let blob = encrypt_blob(secret_msg, "StrongPassphrase!2026").expect("encrypt");
        assert_ne!(blob, secret_msg);

        // Correct passphrase decrypts identically
        let plain = decrypt_blob(&blob, "StrongPassphrase!2026").expect("decrypt");
        assert_eq!(plain, secret_msg);

        // Wrong passphrase must fail
        assert!(decrypt_blob(&blob, "WrongPassphrase!").is_err());

        // 1-byte tamper in ciphertext must fail AEAD authentication
        let mut tampered = blob.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0x01;
        assert!(decrypt_blob(&tampered, "StrongPassphrase!2026").is_err());
    }
}
