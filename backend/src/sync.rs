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
            let stage_dir = PathBuf::from(crate::config::CACHE_ROOT).join("cloud-backups");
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
            let stage_dir = PathBuf::from(crate::config::CACHE_ROOT).join("cloud-backups");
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
