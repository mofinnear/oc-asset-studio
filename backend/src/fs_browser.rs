use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use image::ImageFormat;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::stage_assets_for_deletion;
use crate::config::{is_document_ext_str, thumb_dir, SAFE_RM_BIN};
use crate::db::{open_conn, sync_fts_for_asset, sync_fts_for_assets, utc_now_iso};
use crate::scanner::ensure_single_file_indexed;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsRoot {
    pub name: String,
    pub path: String,
    pub kind: String, // "volume" | "quick" | "pinned"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_at: String,
    pub ext: String,
    pub media_kind: String, // "folder" | "image" | "video" | "audio" | "document" | "model3d" | "vector" | "other"
    pub thumb_url: Option<String>,
    pub raw_url: String,
    pub asset_id: Option<i64>,
    pub rating: i64,
    pub status: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsBrowseResp {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub breadcrumbs: Vec<(String, String)>,
    pub has_manifest: bool,
    pub folders: Vec<FsEntry>,
    pub files: Vec<FsEntry>,
    /// v1.10 路径设置：勾了「穿透子文件夹」时给出的整棵目录树汇总；
    /// 不递归浏览时为 None（省略不返回）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tree: Option<FsTreeSummary>,
}

/// v1.10 路径设置：目录树里的一层子文件夹。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsTreeFolder {
    pub path: String,
    pub name: String,
    /// 相对当前目录的层数：1 = 直接子文件夹，2 = 子文件夹的子文件夹…
    pub depth: usize,
    /// 这个文件夹下面（递归算）有多少个文件
    pub file_count: i64,
    /// 这个文件夹正下方一层有多少个文件
    pub direct_file_count: i64,
}

/// v1.10 路径设置：整个目录树的文件构成汇总。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsTreeSummary {
    pub folder_count: i64,
    pub file_count: i64,
    pub by_kind: Vec<(String, i64)>,
    pub folders: Vec<FsTreeFolder>,
    /// 目录太大 / 太深时只统计到上限，这里如实标 true
    pub truncated: bool,
    pub max_depth: usize,
}

pub fn classify_media_kind(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "tif" | "tiff" => "image",
        "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi" => "video",
        "mp3" | "wav" | "flac" | "m4a" | "ogg" | "aac" => "audio",
        "svg" | "ai" | "eps" | "psd" => "vector",
        "glb" | "gltf" | "obj" | "fbx" | "stl" | "blend" => "model3d",
        "dwg" | "dxf" => "cad",
        _ => {
            // 文档类型单一来源：config::DOCUMENT_PREVIEW_EXTS
            if is_document_ext_str(ext) {
                "document"
            } else {
                "other"
            }
        }
    }
}

pub fn list_os_roots() -> Vec<FsRoot> {
    let mut roots = Vec::new();

    // User home quick access (cross-platform)
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
        .map(PathBuf::from);

    if let Some(ref h) = home {
        if h.exists() {
            roots.push(FsRoot {
                name: "主目录 (Home)".to_string(),
                path: h.to_string_lossy().to_string(),
                kind: "quick".to_string(),
            });
            for (sub, label) in [
                ("Desktop", "桌面 (Desktop)"),
                ("Downloads", "下载 (Downloads)"),
                ("Documents", "文稿 (Documents)"),
                ("Pictures", "图片 (Pictures)"),
            ] {
                let p = h.join(sub);
                if p.is_dir() {
                    roots.push(FsRoot {
                        name: label.to_string(),
                        path: p.to_string_lossy().to_string(),
                        kind: "quick".to_string(),
                    });
                }
            }
        }
    }

    // Platform-specific drives / volumes
    #[cfg(target_os = "macos")]
    {
        if let Ok(entries) = fs::read_dir("/Volumes") {
            let mut vols: Vec<PathBuf> = entries
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.is_dir())
                .collect();
            vols.sort();
            for v in vols {
                let name = v
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Volume".to_string());
                roots.push(FsRoot {
                    name,
                    path: v.to_string_lossy().to_string(),
                    kind: "volume".to_string(),
                });
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for letter in b'A'..=b'Z' {
            let drive = format!("{}:\\", letter as char);
            if Path::new(&drive).exists() {
                roots.push(FsRoot {
                    name: format!("本地磁盘 ({}:)", letter as char),
                    path: drive,
                    kind: "volume".to_string(),
                });
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        roots.push(FsRoot {
            name: "根目录 (/)".to_string(),
            path: "/".to_string(),
            kind: "volume".to_string(),
        });
        for base in ["/mnt", "/media"] {
            if let Ok(entries) = fs::read_dir(base) {
                for e in entries.filter_map(|x| x.ok()) {
                    if e.path().is_dir() {
                        roots.push(FsRoot {
                            name: e.file_name().to_string_lossy().to_string(),
                            path: e.path().to_string_lossy().to_string(),
                            kind: "volume".to_string(),
                        });
                    }
                }
            }
        }
    }

    roots
}

fn build_breadcrumbs(path: &Path) -> Vec<(String, String)> {
    let mut crumbs = Vec::new();
    let mut acc = PathBuf::new();
    for comp in path.components() {
        acc.push(comp);
        let label = comp.as_os_str().to_string_lossy().to_string();
        crumbs.push((label, acc.to_string_lossy().to_string()));
    }
    crumbs
}

pub fn browse_directory(dir_str: &str, show_hidden: bool, recursive: bool) -> Result<FsBrowseResp> {
    let target = PathBuf::from(dir_str.trim());
    if !target.is_dir() {
        bail!("目录不存在或无访问权限: {}", dir_str);
    }
    let canon = fs::canonicalize(&target).unwrap_or(target);
    let current_path = canon.to_string_lossy().to_string();
    let parent_path = canon.parent().map(|p| p.to_string_lossy().to_string());
    let has_manifest = canon.join(".studio-index.md").exists();

    // Lookup any indexed metadata for files in this directory
    let mut path_meta: HashMap<String, (i64, i64, String, Vec<String>, String)> = HashMap::new();
    if let Ok(conn) = open_conn() {
        let prefix_like = format!("{}%", current_path);
        if let Ok(mut stmt) = conn.prepare(
            r#"
            SELECT aa.file_path, a.id, a.rating, a.status, a.thumb_rel,
                   COALESCE(GROUP_CONCAT(DISTINCT t.name), '')
            FROM asset_aliases aa
            JOIN assets a ON a.id = aa.asset_id
            LEFT JOIN asset_tags atg ON atg.asset_id = a.id
            LEFT JOIN tags t ON t.id = atg.tag_id
            WHERE aa.file_path LIKE ?1 AND a.is_removed = 0
            GROUP BY aa.file_path
            "#,
        ) {
            if let Ok(rows) = stmt.query_map([&prefix_like], |r| {
                let tags_str: String = r.get(5)?;
                let tags: Vec<String> = tags_str
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                Ok((
                    r.get::<_, String>(0)?,
                    (r.get(1)?, r.get(2)?, r.get(3)?, tags, r.get(4)?),
                ))
            }) {
                for (fp, info) in rows.flatten() {
                    path_meta.insert(fp, info);
                }
            }
        }
    }

    let mut folders = Vec::new();
    let mut files = Vec::new();

    for entry in fs::read_dir(&canon)?.filter_map(|e| e.ok()) {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !show_hidden && (name.starts_with('.') || name.starts_with("._")) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_at = meta
            .modified()
            .ok()
            .map(|st| {
                let dt: DateTime<Utc> = st.into();
                dt.format("%Y-%m-%d %H:%M").to_string()
            })
            .unwrap_or_default();

        let p_str = p.to_string_lossy().to_string();
        let encoded = urlencoding_path(&p_str);

        if meta.is_dir() {
            folders.push(FsEntry {
                name,
                path: p_str,
                is_dir: true,
                size: 0,
                modified_at,
                ext: String::new(),
                media_kind: "folder".to_string(),
                thumb_url: None,
                raw_url: String::new(),
                asset_id: None,
                rating: 0,
                status: String::new(),
                tags: vec![],
            });
        } else {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let media_kind = classify_media_kind(&ext).to_string();
            let indexed = path_meta.get(&p_str);

            let thumb_url = if media_kind == "image" {
                if let Some((_, _, _, _, thumb_rel)) = indexed {
                    Some(format!("/media/thumb/{}", thumb_rel))
                } else {
                    Some(format!("/api/fs/thumb?path={}", encoded))
                }
            } else {
                None
            };

            files.push(FsEntry {
                name,
                path: p_str,
                is_dir: false,
                size: meta.len(),
                modified_at,
                ext,
                media_kind,
                thumb_url,
                raw_url: format!("/api/fs/raw?path={}", encoded),
                asset_id: indexed.map(|x| x.0),
                rating: indexed.map(|x| x.1).unwrap_or(0),
                status: indexed.map(|x| x.2.clone()).unwrap_or_default(),
                tags: indexed.map(|x| x.3.clone()).unwrap_or_default(),
            });
        }
    }

    folders.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    // v1.10 路径设置：勾了「穿透子文件夹」时，把整棵目录树的文件构成也一并统计出来。
    let tree = if recursive {
        Some(build_tree_summary(&canon, show_hidden))
    } else {
        None
    };

    Ok(FsBrowseResp {
        current_path,
        parent_path,
        breadcrumbs: build_breadcrumbs(&canon),
        has_manifest,
        folders,
        files,
        tree,
    })
}

/// v1.10 路径设置：递归统计一个目录树里的文件夹与文件构成。
///
/// 统计口径：
///   - 文件夹数 = 树里所有子文件夹（不含根目录本身）
///   - 文件数 = 树里所有文件（不区分类型）
///   - by_kind = 按 media_kind 分组计数（图片 / 视频 / 音频 / 文档 / 矢量 / 3D / CAD / 其他）
/// 深度和数量都有上限，超了就如实标 truncated，不假装扫全了。
pub fn build_tree_summary(root: &Path, show_hidden: bool) -> FsTreeSummary {
    const MAX_DEPTH: usize = 8;
    const MAX_FOLDERS: usize = 800;
    const MAX_FILES: usize = 50000;

    let mut by_kind: HashMap<String, i64> = HashMap::new();
    let mut dir_paths: Vec<(String, String, usize)> = Vec::new(); // (path, name, depth)
    let mut file_paths: Vec<String> = Vec::new();
    let mut truncated = false;

    let walker = walkdir::WalkDir::new(root)
        .max_depth(MAX_DEPTH)
        .follow_links(false)
        .into_iter();
    for entry in walker {
        let Ok(entry) = entry else { continue };
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !show_hidden && (name.starts_with('.') || name.starts_with("._")) {
            continue;
        }
        if entry.file_type().is_dir() {
            if dir_paths.len() >= MAX_FOLDERS {
                truncated = true;
                continue;
            }
            let depth = entry.depth();
            if depth == 0 {
                continue; // 根目录本身不算子文件夹
            }
            dir_paths.push((p.to_string_lossy().to_string(), name, depth));
        } else if entry.file_type().is_file() {
            if file_paths.len() >= MAX_FILES {
                truncated = true;
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            *by_kind.entry(classify_media_kind(&ext).to_string()).or_insert(0) += 1;
            file_paths.push(p.to_string_lossy().to_string());
        }
    }

    let file_count = file_paths.len() as i64;
    let folders: Vec<FsTreeFolder> = dir_paths
        .iter()
        .map(|(path, name, depth)| {
            let prefix = format!("{}/", path);
            let recursive_count = file_paths.iter().filter(|f| f.starts_with(&prefix)).count() as i64;
            let direct_count = file_paths
                .iter()
                .filter(|f| {
                    f.starts_with(&prefix) && !f[prefix.len()..].contains('/')
                })
                .count() as i64;
            FsTreeFolder {
                path: path.clone(),
                name: name.clone(),
                depth: *depth,
                file_count: recursive_count,
                direct_file_count: direct_count,
            }
        })
        .collect();

    let mut kind_items: Vec<(String, i64)> = by_kind.into_iter().collect();
    kind_items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    FsTreeSummary {
        folder_count: folders.len() as i64,
        file_count,
        by_kind: kind_items,
        folders,
        truncated,
        max_depth: MAX_DEPTH,
    }
}

fn urlencoding_path(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

/// On-the-fly cached WebP thumbnail for ANY local image browsed via Bridge Explorer
pub fn get_or_create_fs_thumb(path_str: &str) -> Result<Vec<u8>> {
    let p = PathBuf::from(path_str);
    if !p.is_file() {
        bail!("文件不存在");
    }
    let meta = fs::metadata(&p)?;
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut hasher = Sha256::new();
    hasher.update(path_str.as_bytes());
    hasher.update(mtime_secs.to_le_bytes());
    let key = hex::encode(hasher.finalize());
    let cache_file = thumb_dir().join(format!("fs-{}.webp", &key[..16]));

    if cache_file.exists() {
        return Ok(fs::read(&cache_file)?);
    }
    let img = image::open(&p)?;
    let thumb = img.thumbnail(460, 460);
    let tmp = thumb_dir().join(format!(".tmp-fs-{}.webp", &key[..16]));
    thumb.save_with_format(&tmp, ImageFormat::WebP)?;
    let _ = fs::rename(&tmp, &cache_file);
    Ok(fs::read(&cache_file)?)
}

/// Write a human- and AI-readable `.studio-index.md` sidecar manifest inside a directory
/// without touching or renaming a single original file!
pub fn export_directory_manifest(dir_str: &str) -> Result<(String, usize)> {
    let canon = fs::canonicalize(PathBuf::from(dir_str.trim()))?;
    let dir_path = canon.to_string_lossy().to_string();
    let conn = open_conn()?;
    let prefix = format!("{}%", dir_path);
    let mut stmt = conn.prepare(
        r#"
        SELECT aa.file_path, a.filename, a.width, a.height, a.status, a.rating, a.iteration_note,
               COALESCE(GROUP_CONCAT(DISTINCT t.name), ''),
               COALESCE(GROUP_CONCAT(DISTINCT c.name_zh), '')
        FROM asset_aliases aa
        JOIN assets a ON a.id = aa.asset_id
        LEFT JOIN asset_tags atg ON atg.asset_id = a.id
        LEFT JOIN tags t ON t.id = atg.tag_id
        LEFT JOIN asset_characters ac ON ac.asset_id = a.id
        LEFT JOIN characters c ON c.id = ac.character_id
        WHERE aa.file_path LIKE ?1 AND a.is_removed = 0
        GROUP BY aa.file_path
        ORDER BY aa.file_path ASC
        "#,
    )?;

    let mut lines = vec![
        format!("# 目录资产元数据清单（`.studio-index.md`）"),
        String::new(),
        format!("> 自动同步时间：{} · 原文件未改名、未移动，元数据随目录携带。", utc_now_iso()),
        String::new(),
        "| 原文件名 | 尺寸 | 状态 | 星级 | 标签 | 关联实体 | 备注 |".to_string(),
        "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |".to_string(),
    ];

    let mut count = 0usize;
    let rows = stmt.query_map([&prefix], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, i64>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, String>(7)?,
            r.get::<_, String>(8)?,
        ))
    })?;

    for row in rows.flatten() {
        let p = Path::new(&row.0);
        if p.parent() != Some(canon.as_path()) {
            continue;
        }
        let fname = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(row.1);
        let stars = if row.5 > 0 { "★".repeat(row.5 as usize) } else { "-" .to_string() };
        let note = row.6.replace('|', "/");
        lines.push(format!(
            "| `{}` | {}×{} | {} | {} | {} | {} | {} |",
            fname,
            row.2,
            row.3,
            row.4,
            stars,
            if row.7.is_empty() { "-" } else { &row.7 },
            if row.8.is_empty() { "-" } else { &row.8 },
            if note.is_empty() { "-" } else { &note }
        ));
        count += 1;
    }

    let manifest_path = canon.join(".studio-index.md");
    fs::write(&manifest_path, lines.join("\n"))?;
    Ok((manifest_path.to_string_lossy().to_string(), count))
}

/// Cross-platform "Reveal in Finder / Explorer / Linux File Manager"
pub fn reveal_path_in_os(path_str: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-R").arg(path_str).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", path_str))
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let parent = Path::new(path_str)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| path_str.to_string());
        let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
    }
}

/// Cross-platform "Open file with system default application" (safe: no shell command interpolation!)
pub fn open_path_with_os(path_str: &str) {
    let target = PathBuf::from(path_str.trim());
    if !target.exists() {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&target).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        // Use explorer directly (never `cmd /C start`) to prevent shell metacharacter injection
        let _ = std::process::Command::new("explorer").arg(&target).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&target).spawn();
    }
}

/// Add a browsed directory to scan_roots so user can quickly index it
pub fn add_folder_to_library(dir_str: &str) -> Result<i64> {
    let canon = fs::canonicalize(PathBuf::from(dir_str.trim()))?;
    let p_str = canon.to_string_lossy().to_string();
    let label = canon
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| p_str.clone());
    let conn = open_conn()?;
    conn.execute(
        "INSERT OR IGNORE INTO scan_roots (path, label, enabled) VALUES (?1, ?2, 1)",
        params![p_str, label],
    )?;
    let id: i64 = conn.query_row("SELECT id FROM scan_roots WHERE path = ?1", [&p_str], |r| r.get(0))?;
    Ok(id)
}

#[derive(Debug, Deserialize)]
pub struct FsAnnotateReq {
    pub path: String,
    pub rating: Option<i64>,
    pub status: Option<String>,
    /// v1.8：显式判定「保留 / 废弃」时置 1；与素材制作状态互相独立。
    pub reviewed: Option<i64>,
    pub add_tag: Option<String>,
    pub remove_tag: Option<String>,
    pub iteration_note: Option<String>,
    pub sync_manifest: Option<bool>,
}

/// Annotate ANY file directly from Bridge Explorer without moving/renaming it.
/// Auto-registers the file in SQLite if not yet indexed, and updates `.studio-index.md` if present or requested.
pub fn annotate_fs_file(req: FsAnnotateReq) -> Result<serde_json::Value> {
    let target = fs::canonicalize(PathBuf::from(req.path.trim()))?;
    if !target.is_file() {
        bail!("文件不存在: {}", req.path);
    }
    let asset_id = ensure_single_file_indexed(&target)?;
    let conn = open_conn()?;
    let now = utc_now_iso();

    if let Some(r) = req.rating {
        conn.execute(
            "UPDATE assets SET rating = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
            params![r.clamp(0, 5), now, asset_id],
        )?;
    }
    if let Some(ref st) = req.status {
        if !st.trim().is_empty() {
            conn.execute(
                "UPDATE assets SET status = ?1, manual_locked = 1, updated_at = ?2 WHERE id = ?3",
                params![st.trim(), now, asset_id],
            )?;
        }
    }
    // v1.8：显式「保留 / 废弃」判定只写 reviewed，不写 manual_locked，
    // 避免把审阅标记和素材定稿锁定混为一谈。
    if let Some(rv) = req.reviewed {
        conn.execute(
            "UPDATE assets SET reviewed = ?1, updated_at = ?2 WHERE id = ?3",
            params![rv.clamp(0, 1), now, asset_id],
        )?;
    }
    if let Some(ref note) = req.iteration_note {
        conn.execute(
            "UPDATE assets SET iteration_note = ?1, updated_at = ?2 WHERE id = ?3",
            params![note.trim(), now, asset_id],
        )?;
    }
    if let Some(ref tn) = req.add_tag {
        let clean = tn.trim();
        if !clean.is_empty() {
            conn.execute(
                "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1, '#67E8F9', '自定义', ?2)",
                params![clean, now],
            )?;
            let tid: i64 = conn.query_row("SELECT id FROM tags WHERE name = ?1", [clean], |r| r.get(0))?;
            conn.execute(
                "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                params![asset_id, tid],
            )?;
        }
    }
    if let Some(ref tn) = req.remove_tag {
        let clean = tn.trim();
        if !clean.is_empty() {
            if let Ok(tid) = conn.query_row::<i64, _, _>("SELECT id FROM tags WHERE name = ?1", [clean], |r| r.get(0)) {
                conn.execute(
                    "DELETE FROM asset_tags WHERE asset_id = ?1 AND tag_id = ?2",
                    params![asset_id, tid],
                )?;
            }
        }
    }
    sync_fts_for_asset(&conn, asset_id)?;

    let mut manifest_updated = false;
    if let Some(parent) = target.parent() {
        if req.sync_manifest.unwrap_or(false) || parent.join(".studio-index.md").exists() {
            let _ = export_directory_manifest(&parent.to_string_lossy());
            manifest_updated = true;
        }
    }

    Ok(serde_json::json!({
        "ok": true,
        "asset_id": asset_id,
        "manifest_updated": manifest_updated
    }))
}

/// Safely move any browsed file OR folder into `99_待删除/` (or `.studio-trash/`) — NEVER hard-delete!
pub fn stage_delete_fs_file(path_str: &str, reason: &str) -> Result<serde_json::Value> {
    let target = fs::canonicalize(PathBuf::from(path_str.trim()))?;
    if target.is_file() {
        let asset_id = ensure_single_file_indexed(&target)?;
        return stage_assets_for_deletion(&[asset_id], reason, "Bridge文件浏览");
    }
    if target.is_dir() {
        let target_str = target.to_string_lossy().to_string();
        let safe_reason = format!(
            "[Bridge文件夹移入待删] {}",
            if reason.trim().is_empty() { "用户右键移入待删" } else { reason.trim() }
        );
        let trash_path = safe_move_to_trash(&target, &safe_reason)?;

        // Mark any indexed assets under this folder as removed (escaped LIKE prefix)
        let conn = open_conn()?;
        let escape_like = |s: &str| s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
        let like_unix = format!("{}%", escape_like(&format!("{}/", target_str.trim_end_matches('/'))));
        let like_win = format!("{}%", escape_like(&format!("{}\\", target_str.trim_end_matches('\\'))));
        let affected_ids: Vec<i64> = {
            let mut st = conn.prepare(
                "SELECT id FROM assets WHERE primary_path LIKE ?1 ESCAPE '\\' OR primary_path LIKE ?2 ESCAPE '\\'",
            )?;
            let ids = st
                .query_map(params![like_unix, like_win], |r| r.get::<_, i64>(0))?
                .filter_map(|x| x.ok())
                .collect();
            ids
        };
        let _ = conn.execute(
            "UPDATE asset_aliases SET exists_on_disk = 0 WHERE file_path LIKE ?1 ESCAPE '\\' OR file_path LIKE ?2 ESCAPE '\\'",
            params![like_unix, like_win],
        );
        let _ = conn.execute(
            "UPDATE assets SET is_removed = 1, updated_at = ?3 WHERE primary_path LIKE ?1 ESCAPE '\\' OR primary_path LIKE ?2 ESCAPE '\\'",
            params![like_unix, like_win, utc_now_iso()],
        );
        let _ = sync_fts_for_assets(&conn, &affected_ids);
        return Ok(serde_json::json!({
            "ok": true,
            "is_dir": true,
            "original_path": target_str,
            "trash_path": trash_path,
            "notice": "文件夹已通过 safe-rm 安全移入 99_待删除/，未经用户亲自确认不会真删除。"
        }));
    }
    bail!("路径不存在: {}", path_str);
}

fn safe_move_to_trash(target: &Path, safe_reason: &str) -> Result<String> {
    let orig_str = target.to_string_lossy().to_string();
    if PathBuf::from(SAFE_RM_BIN).exists() {
        let out = std::process::Command::new(SAFE_RM_BIN)
            .arg("--原因")
            .arg(safe_reason)
            .arg(&orig_str)
            .output()?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if !out.status.success() {
            bail!("safe-rm 拒绝移动: {}", text.trim());
        }
        return Ok(text.trim().to_string());
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let qdir = parent.join(".studio-trash").join(day);
    fs::create_dir_all(&qdir)?;
    let fname = target.file_name().unwrap_or_default().to_string_lossy().to_string();
    let dst = unique_non_colliding_path(&qdir, &fname);
    fs::rename(target, &dst)?;
    Ok(dst.to_string_lossy().to_string())
}

fn validate_safe_filename(name: &str) -> Result<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        bail!("文件名不能为空或为 . / ..");
    }
    if trimmed.starts_with("._") {
        bail!("文件名不能以 ._ 开头");
    }
    const FORBIDDEN: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    if trimmed.chars().any(|c| FORBIDDEN.contains(&c)) {
        bail!("文件名包含非法字符（\\ / : * ? \" < > |）");
    }
    Ok(trimmed.to_string())
}

fn unique_non_colliding_path(target_dir: &Path, file_name: &str) -> PathBuf {
    let candidate = target_dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(file_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(file_name);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
    for i in 1..=9999 {
        let suffix = if i == 1 { "_copy".to_string() } else { format!("_copy{}", i) };
        let next_name = if ext.is_empty() {
            format!("{}{}", stem, suffix)
        } else {
            format!("{}{}.{}", stem, suffix, ext)
        };
        let next = target_dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    target_dir.join(format!("{}_{}", stem, Utc::now().timestamp()))
}

/// 取路径的父目录名（与扫描入库时 `folder_name` 的口径一致：直接父目录的名字）。
fn parent_folder_name(path_str: &str) -> String {
    Path::new(path_str)
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string()
}

fn sync_db_path_change(old_path: &Path, new_path: &Path, is_dir: bool) -> Result<usize> {
    let old_str = old_path.to_string_lossy().to_string();
    let new_str = new_path.to_string_lossy().to_string();
    let new_name = new_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let new_folder_name = parent_folder_name(&new_str);
    let conn = open_conn()?;
    let now = utc_now_iso();
    let mut updated = 0usize;
    let mut affected_ids: Vec<i64> = Vec::new();

    if !is_dir {
        if let Ok(aid) = conn.query_row::<i64, _, _>("SELECT id FROM assets WHERE primary_path = ?1", [&old_str], |r| r.get(0)) {
            affected_ids.push(aid);
        }
        updated += conn.execute(
            "UPDATE assets SET primary_path = ?1, filename = ?2, folder_name = ?3, updated_at = ?4 WHERE primary_path = ?5",
            params![new_str, new_name, new_folder_name, now, old_str],
        )?;
        // Avoid UNIQUE conflict on asset_aliases.file_path
        let _ = conn.execute("DELETE FROM asset_aliases WHERE file_path = ?1", params![new_str]);
        // v1.7 修复：副本行的 folder_name 也要跟着新路径更新，否则移动后仍显示旧目录名
        updated += conn.execute(
            "UPDATE asset_aliases SET file_path = ?1, folder_name = ?2 WHERE file_path = ?3",
            params![new_str, new_folder_name, old_str],
        )?;
    } else {
        let old_prefix = format!("{}/", old_str.trim_end_matches('/'));
        let new_prefix = format!("{}/", new_str.trim_end_matches('/'));
        let escaped_prefix = old_prefix
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let like_pat = format!("{}%", escaped_prefix);

        let asset_rows: Vec<(i64, String)> = {
            let mut st = conn.prepare("SELECT id, primary_path FROM assets WHERE primary_path LIKE ?1 ESCAPE '\\'")?;
            let rows = st
                .query_map([&like_pat], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                .filter_map(|r| r.ok())
                .collect();
            rows
        };
        for (aid, p) in asset_rows {
            if let Some(rest) = p.strip_prefix(&old_prefix) {
                let np = format!("{}{}", new_prefix, rest);
                affected_ids.push(aid);
                // v1.7 修复：目录被搬走后，直接父目录可能已变，folder_name 需按新路径重算
                updated += conn.execute(
                    "UPDATE assets SET primary_path = ?1, folder_name = ?2, updated_at = ?3 WHERE id = ?4",
                    params![np, parent_folder_name(&np), now, aid],
                )?;
            }
        }

        let alias_rows: Vec<(i64, String)> = {
            let mut st = conn.prepare("SELECT id, file_path FROM asset_aliases WHERE file_path LIKE ?1 ESCAPE '\\'")?;
            let rows = st
                .query_map([&like_pat], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                .filter_map(|r| r.ok())
                .collect();
            rows
        };
        for (alid, p) in alias_rows {
            if let Some(rest) = p.strip_prefix(&old_prefix) {
                let np = format!("{}{}", new_prefix, rest);
                let _ = conn.execute("DELETE FROM asset_aliases WHERE file_path = ?1 AND id != ?2", params![np, alid]);
                // v1.7 修复：同 asset_aliases 文件分支，folder_name 一起更新
                updated += conn.execute(
                    "UPDATE asset_aliases SET file_path = ?1, folder_name = ?2 WHERE id = ?3",
                    params![np, parent_folder_name(&np), alid],
                )?;
            }
        }

        let _ = conn.execute(
            "UPDATE scan_roots SET path = ?1 WHERE path = ?2",
            params![new_str, old_str],
        );
    }

    if !affected_ids.is_empty() {
        let _ = sync_fts_for_assets(&conn, &affected_ids);
    }
    Ok(updated)
}

/// Safely rename a file or folder on disk and keep SQLite index + `.studio-index.md` in sync.
pub fn rename_fs_entry(path_str: &str, new_name: &str) -> Result<serde_json::Value> {
    let src = fs::canonicalize(PathBuf::from(path_str.trim()))?;
    let clean_name = validate_safe_filename(new_name)?;
    let Some(parent) = src.parent() else {
        bail!("无法重命名根目录");
    };
    let dst = parent.join(&clean_name);
    if src == dst {
        return Ok(serde_json::json!({
            "ok": true,
            "old_path": src.to_string_lossy(),
            "new_path": dst.to_string_lossy(),
            "new_name": clean_name,
            "db_updated": 0
        }));
    }
    // Check collision (allow case-only rename on case-insensitive macOS/Windows FS)
    let same_ci = src
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.eq_ignore_ascii_case(&clean_name))
        .unwrap_or(false);
    if dst.exists() && !same_ci {
        bail!("目标名称已存在: {}", clean_name);
    }
    let is_dir = src.is_dir();
    fs::rename(&src, &dst)?;
    let db_updated = sync_db_path_change(&src, &dst, is_dir)?;
    if parent.join(".studio-index.md").exists() {
        let _ = export_directory_manifest(&parent.to_string_lossy());
    }
    Ok(serde_json::json!({
        "ok": true,
        "old_path": src.to_string_lossy(),
        "new_path": dst.to_string_lossy(),
        "new_name": clean_name,
        "is_dir": is_dir,
        "db_updated": db_updated
    }))
}

/// Create a non-colliding copy of a file in the same directory and index it.
pub fn duplicate_fs_entry(path_str: &str) -> Result<serde_json::Value> {
    let src = fs::canonicalize(PathBuf::from(path_str.trim()))?;
    if !src.is_file() {
        bail!("目前仅支持对文件创建副本");
    }
    let Some(parent) = src.parent() else {
        bail!("无法确定父目录");
    };
    let orig_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let dst = unique_non_colliding_path(parent, orig_name);
    fs::copy(&src, &dst)?;
    let asset_id = ensure_single_file_indexed(&dst).ok();
    let new_name = dst
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    Ok(serde_json::json!({
        "ok": true,
        "new_path": dst.to_string_lossy(),
        "new_name": new_name,
        "asset_id": asset_id
    }))
}

/// Recursively copy a directory tree, skipping symlinks (never follows links out of the tree).
/// Returns the list of copied regular files.
fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let target = dst.join(&name);
        if meta.is_dir() {
            out.extend(copy_dir_recursive(&path, &target)?);
        } else if meta.is_file() {
            fs::copy(&path, &target)?;
            out.push(target);
        }
    }
    Ok(out)
}

/// Copy one or more files/folders into a destination directory (never overwrites existing files).
pub fn copy_fs_entries(paths: &[String], dest_dir: &str) -> Result<serde_json::Value> {
    let dest = fs::canonicalize(PathBuf::from(dest_dir.trim()))?;
    if !dest.is_dir() {
        bail!("目标文件夹不存在: {}", dest_dir);
    }
    let mut copied = Vec::new();
    let mut errors = Vec::new();
    for p in paths {
        let src = match fs::canonicalize(PathBuf::from(p.trim())) {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("{}: {}", p, e));
                continue;
            }
        };
        let fname = src.file_name().and_then(|n| n.to_str()).unwrap_or("file");
        if src.is_dir() {
            // 文件夹：整棵目录树复制（跳过符号链接），并把复制出的文件重新入库
            if dest.starts_with(&src) {
                errors.push(format!("不能把文件夹复制到自身子目录: {}", p));
                continue;
            }
            let dst = unique_non_colliding_path(&dest, fname);
            match copy_dir_recursive(&src, &dst) {
                Ok(files) => {
                    let mut ids = Vec::new();
                    for f in &files {
                        if let Ok(a) = ensure_single_file_indexed(f) {
                            ids.push(a);
                        }
                    }
                    copied.push(serde_json::json!({
                        "from": src.to_string_lossy(),
                        "to": dst.to_string_lossy(),
                        "kind": "dir",
                        "file_count": files.len(),
                        "asset_ids": ids
                    }));
                }
                Err(e) => errors.push(format!("{}: {}", fname, e)),
            }
            continue;
        }
        if !src.is_file() {
            errors.push(format!("跳过非文件: {}", p));
            continue;
        }
        let dst = unique_non_colliding_path(&dest, fname);
        match fs::copy(&src, &dst) {
            Ok(_) => {
                let aid = ensure_single_file_indexed(&dst).ok();
                copied.push(serde_json::json!({
                    "from": src.to_string_lossy(),
                    "to": dst.to_string_lossy(),
                    "kind": "file",
                    "asset_id": aid
                }));
            }
            Err(e) => errors.push(format!("{}: {}", fname, e)),
        }
    }
    Ok(serde_json::json!({
        "ok": true,
        "copied_count": copied.len(),
        "copied": copied,
        "errors": errors
    }))
}

/// Move one or more files/folders into a destination directory and sync SQLite paths.
/// Cross-volume file moves copy first and move the original via `safe-rm` (NEVER hard-delete).
pub fn move_fs_entries(paths: &[String], dest_dir: &str) -> Result<serde_json::Value> {
    let dest = fs::canonicalize(PathBuf::from(dest_dir.trim()))?;
    if !dest.is_dir() {
        bail!("目标文件夹不存在: {}", dest_dir);
    }
    let mut moved = Vec::new();
    let mut errors = Vec::new();
    for p in paths {
        let src = match fs::canonicalize(PathBuf::from(p.trim())) {
            Ok(s) => s,
            Err(e) => {
                errors.push(format!("{}: {}", p, e));
                continue;
            }
        };
        if src.parent() == Some(dest.as_path()) {
            continue;
        }
        if src.is_dir() && dest.starts_with(&src) {
            errors.push(format!("不能把文件夹移动到自身子目录: {}", p));
            continue;
        }
        let fname = src.file_name().and_then(|n| n.to_str()).unwrap_or("item");
        let dst = unique_non_colliding_path(&dest, fname);
        let is_dir = src.is_dir();

        let move_res = match fs::rename(&src, &dst) {
            Ok(()) => Ok(()),
            Err(e) if !is_dir => {
                // Cross-volume safe fallback: copy first, then safe-rm source (never hard-delete)
                fs::copy(&src, &dst)
                    .map_err(|ce| anyhow::anyhow!("跨卷复制失败({}): {}", e, ce))
                    .and_then(|_| {
                        safe_move_to_trash(&src, "[Bridge跨卷移动] 已复制到目标目录，旧位置安全移入待删")?;
                        Ok(())
                    })
            }
            Err(e) => Err(anyhow::anyhow!("移动失败: {}", e)),
        };

        match move_res {
            Ok(()) => {
                let db_updated = sync_db_path_change(&src, &dst, is_dir).unwrap_or(0);
                moved.push(serde_json::json!({
                    "from": src.to_string_lossy(),
                    "to": dst.to_string_lossy(),
                    "db_updated": db_updated
                }));
            }
            Err(e) => errors.push(format!("{}: {}", fname, e)),
        }
    }
    Ok(serde_json::json!({
        "ok": true,
        "moved_count": moved.len(),
        "moved": moved,
        "errors": errors
    }))
}

#[derive(Debug, Deserialize)]
pub struct BatchRenameItem {
    pub path: String,
    pub new_name: String,
}

/// Adobe Bridge-style batch rename: validates all names first, executes safe renames, and syncs SQLite paths.
pub fn batch_rename_fs_entries(items: &[BatchRenameItem]) -> Result<serde_json::Value> {
    if items.is_empty() {
        bail!("未提供待重命名列表");
    }
    let mut renamed = Vec::new();
    let mut errors = Vec::new();
    for item in items {
        match rename_fs_entry(&item.path, &item.new_name) {
            Ok(v) => renamed.push(v),
            Err(e) => errors.push(format!("{}: {}", item.path, e)),
        }
    }
    Ok(serde_json::json!({
        "ok": true,
        "renamed_count": renamed.len(),
        "renamed": renamed,
        "errors": errors
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_copy_dir_recursive_copies_tree_and_skips_symlink() {
        let base = std::env::temp_dir().join(format!("ocstudio-copydir-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("src/sub")).unwrap();
        fs::write(base.join("src/a.txt"), "a").unwrap();
        fs::write(base.join("src/sub/b.txt"), "b").unwrap();
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(base.join("src/a.txt"), base.join("src/link.txt"));

        let dst = base.join("dst");
        let files = copy_dir_recursive(&base.join("src"), &dst).unwrap();
        assert_eq!(files.len(), 2);
        assert!(dst.join("a.txt").exists());
        assert!(dst.join("sub/b.txt").exists());
        assert!(!dst.join("link.txt").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_parent_folder_name_matches_direct_parent() {
        // 与 scanner 入库口径一致：folder_name = 文件/目录的直接父目录名
        assert_eq!(parent_folder_name("/Volumes/JD_SSD/a/b.png"), "a");
        assert_eq!(parent_folder_name("/Volumes/JD_SSD/a/b/"), "a");
        assert_eq!(parent_folder_name("/Volumes/JD_SSD/a/"), "JD_SSD");
        assert_eq!(parent_folder_name("/x.png"), "");
        assert_eq!(parent_folder_name("/"), "");
    }

    #[test]
    fn test_validate_safe_filename_security() {
        assert!(validate_safe_filename("character_01.png").is_ok());
        assert!(validate_safe_filename("角色设定图.webp").is_ok());
        assert!(validate_safe_filename("").is_err());
        assert!(validate_safe_filename("..").is_err());
        assert!(validate_safe_filename("../etc/passwd").is_err());
        assert!(validate_safe_filename("foo/bar.png").is_err());
        assert!(validate_safe_filename("foo\\bar.png").is_err());
        assert!(validate_safe_filename("._appledouble.png").is_err());
        assert!(validate_safe_filename("bad:name*.png").is_err());
    }
}

#[derive(Debug, Clone)]
pub struct ManifestEntry {
    pub filename: String,
    pub status: String,
    pub rating: i64,
    pub tags: Vec<String>,
    pub note: String,
}

/// Parse `.studio-index.md` inside a directory to restore metadata without modifying original files
pub fn parse_directory_manifest(dir: &Path) -> HashMap<String, ManifestEntry> {
    let mut map = HashMap::new();
    let manifest_path = dir.join(".studio-index.md");
    let Ok(text) = fs::read_to_string(&manifest_path) else {
        return map;
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('|') || trimmed.starts_with("| 原文件名") || trimmed.starts_with("| :---") {
            continue;
        }
        let cols: Vec<&str> = trimmed.split('|').map(|s| s.trim()).collect();
        // Leading/trailing empty strings from outer pipes => cols[1..=7]
        if cols.len() < 8 {
            continue;
        }
        let fname = cols[1].trim_matches('`').trim().to_string();
        if fname.is_empty() {
            continue;
        }
        let status = cols[3].to_string();
        let rating = cols[4].chars().filter(|&c| c == '★').count() as i64;
        let tags: Vec<String> = if cols[5] == "-" || cols[5].is_empty() {
            vec![]
        } else {
            cols[5]
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        };
        let note = if cols[7] == "-" { String::new() } else { cols[7].to_string() };
        map.insert(
            fname.clone(),
            ManifestEntry {
                filename: fname,
                status,
                rating,
                tags,
                note,
            },
        );
    }
    map
}
