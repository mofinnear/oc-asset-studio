use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use image::ImageFormat;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::agent::stage_assets_for_deletion;
use crate::config::{is_document_ext_str, thumb_dir};
use crate::db::{open_conn, sync_fts_for_asset, sync_fts_for_assets, utc_now_iso};
use crate::path_utils::{
    canonicalize_clean, join_relative, normalize_stored_path, path_key, path_relative_to,
    path_starts_with,
};
use crate::scanner::ensure_single_file_indexed;
use crate::trash;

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
    /// 穿透子文件夹模式（flatten=true）下相对当前浏览根目录的子目录路径
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel_dir: Option<String>,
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
    /// 是否处于「穿透子文件夹平铺模式」
    #[serde(default)]
    pub flatten: bool,
    /// 平铺模式下是否触发单次返回数量上限截断
    #[serde(default)]
    pub truncated: bool,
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
        "mp3" | "wav" | "flac" | "m4a" | "ogg" | "aac" | "opus" => "audio",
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
    let mut crumbs: Vec<(String, String)> = Vec::new();
    let mut acc = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => {
                acc.push(prefix.as_os_str());
                let raw = prefix.as_os_str().to_string_lossy().to_string();
                let label = match prefix.kind() {
                    std::path::Prefix::Disk(d) | std::path::Prefix::VerbatimDisk(d) => {
                        format!("{}:", (d as char).to_ascii_uppercase())
                    }
                    _ => raw.trim_end_matches(['\\', '/']).to_string(),
                };
                crumbs.push((label, acc.to_string_lossy().to_string()));
            }
            Component::RootDir => {
                acc.push(comp.as_os_str());
                if let Some(last) = crumbs.last_mut() {
                    // 有盘符/UNC 前缀时，根目录并入前一项（C: + \ -> C:\），不再单独显示 "\" 或 "/"
                    last.1 = acc.to_string_lossy().to_string();
                } else {
                    crumbs.push(("/".to_string(), acc.to_string_lossy().to_string()));
                }
            }
            other => {
                acc.push(other.as_os_str());
                let label = other.as_os_str().to_string_lossy().to_string();
                crumbs.push((label, acc.to_string_lossy().to_string()));
            }
        }
    }
    crumbs
}

const FLATTEN_SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "99_待删除",
    "@Recycle",
    ".studio-db",
    "__pycache__",
    ".venv",
    "venv",
];

fn should_skip_flatten_dir(name: &str, show_hidden: bool) -> bool {
    if !show_hidden && (name.starts_with('.') || name.starts_with("._")) {
        return true;
    }
    FLATTEN_SKIP_DIRS.iter().any(|skip| name.eq_ignore_ascii_case(skip))
}

pub fn browse_directory(dir_str: &str, show_hidden: bool, recursive: bool) -> Result<FsBrowseResp> {
    browse_directory_with_options(dir_str, show_hidden, recursive, false, None, 5000)
}

pub fn browse_directory_with_options(
    dir_str: &str,
    show_hidden: bool,
    recursive: bool,
    flatten: bool,
    media_kind_filter: Option<&str>,
    max_items: usize,
) -> Result<FsBrowseResp> {
    let target = PathBuf::from(dir_str.trim());
    if !target.is_dir() {
        bail!("目录不存在或无访问权限: {}", dir_str);
    }
    let canon = canonicalize_clean(&target).unwrap_or(target);
    let current_path = canon.to_string_lossy().to_string();
    let parent_path = canon.parent().map(|p| p.to_string_lossy().to_string());
    let has_manifest = canon.join(".studio-index.md").exists();
    let kind_filter = media_kind_filter
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "all");
    let item_cap = max_items.clamp(100, 20000);

// Lookup indexed metadata by normalized path so legacy verbatim aliases still match.
    let mut path_meta: HashMap<String, (i64, i64, String, Vec<String>, String)> = HashMap::new();
    if let Ok(conn) = open_conn() {
        if let Ok(mut stmt) = conn.prepare(
            r#"
            SELECT aa.file_path, a.id, a.rating, a.status, a.thumb_rel,
                   COALESCE(GROUP_CONCAT(DISTINCT t.name), '')
            FROM asset_aliases aa
            JOIN assets a ON a.id = aa.asset_id
            LEFT JOIN asset_tags atg ON atg.asset_id = a.id
            LEFT JOIN tags t ON t.id = atg.tag_id
            WHERE a.is_removed = 0
            GROUP BY aa.file_path
            "#,
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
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
                    path_meta.insert(path_key(&fp), info);
                }
            }
        }
    }

    let mut folders = Vec::new();
    let mut files = Vec::new();
    let mut truncated = false;

    if flatten {
        let walker = walkdir::WalkDir::new(&canon)
            .max_depth(12)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                if e.depth() == 0 {
                    return true;
                }
                let name = e.file_name().to_string_lossy();
                if e.file_type().is_dir() {
                    return !should_skip_flatten_dir(&name, show_hidden);
                }
                if !show_hidden && (name.starts_with('.') || name.starts_with("._")) {
                    return false;
                }
                true
            });

        for entry in walker.filter_map(|e| e.ok()) {
            if entry.depth() == 0 || !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let media_kind = classify_media_kind(&ext).to_string();
            if let Some(ref kf) = kind_filter {
                if &media_kind != kf {
                    continue;
                }
            }
            if files.len() >= item_cap {
                truncated = true;
                break;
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

            let name = entry.file_name().to_string_lossy().to_string();
            let p_str = p.to_string_lossy().to_string();
            let encoded = urlencoding_path(&p_str);
            let indexed = path_meta.get(&path_key(&p_str));
            let thumb_url = if media_kind == "image" {
                if let Some((_, _, _, _, thumb_rel)) = indexed {
                    if !thumb_rel.is_empty() {
                        Some(format!("/media/thumb/{}", thumb_rel))
                    } else {
                        Some(format!("/api/fs/thumb?path={}", encoded))
                    }
                } else {
                    Some(format!("/api/fs/thumb?path={}", encoded))
                }
            } else {
                None
            };

            let rel_dir = p
                .parent()
                .and_then(|par| par.strip_prefix(&canon).ok())
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .filter(|s| !s.is_empty());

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
                rel_dir,
            });
        }
    } else {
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
                    rel_dir: None,
                });
            } else {
                let ext = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let media_kind = classify_media_kind(&ext).to_string();
                if let Some(ref kf) = kind_filter {
                    if &media_kind != kf {
                        continue;
                    }
                }
                let indexed = path_meta.get(&path_key(&p_str));

                let thumb_url = if media_kind == "image" {
                    if let Some((_, _, _, _, thumb_rel)) = indexed {
                        if !thumb_rel.is_empty() {
                            Some(format!("/media/thumb/{}", thumb_rel))
                        } else {
                            Some(format!("/api/fs/thumb?path={}", encoded))
                        }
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
                    rel_dir: None,
                });
            }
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
        flatten,
        truncated,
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
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 || !entry.file_type().is_dir() {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !name.starts_with('.')
                && name != "99_待删除"
                && name != ".studio-trash"
                && name != "__pycache__"
        });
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
    // O(N * depth) ancestor accumulation instead of O(M * N) nested scan
    let mut direct_counts: HashMap<String, i64> = HashMap::new();
    let mut recursive_counts: HashMap<String, i64> = HashMap::new();
    let root_key = path_key(&root.to_string_lossy());
    for file in &file_paths {
        let mut cur = Path::new(file).parent();
        let mut is_direct = true;
        while let Some(dir) = cur {
            let dk = path_key(&dir.to_string_lossy());
            if dk == root_key {
                break;
            }
            if is_direct {
                *direct_counts.entry(dk.clone()).or_insert(0) += 1;
                is_direct = false;
            }
            *recursive_counts.entry(dk).or_insert(0) += 1;
            cur = dir.parent();
        }
    }
    let folders: Vec<FsTreeFolder> = dir_paths
        .iter()
        .map(|(path, name, depth)| {
            let pk = path_key(path);
            FsTreeFolder {
                path: path.clone(),
                name: name.clone(),
                depth: *depth,
                file_count: *recursive_counts.get(&pk).unwrap_or(&0),
                direct_file_count: *direct_counts.get(&pk).unwrap_or(&0),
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
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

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
    hasher.update(path_key(path_str).as_bytes());
    hasher.update(mtime_secs.to_le_bytes());
    let key = hex::encode(hasher.finalize());
    let cache_dir = thumb_dir();
    let _ = fs::create_dir_all(&cache_dir);
    let cache_file = cache_dir.join(format!("fs-{}.webp", &key[..16]));

    if cache_file.exists() {
        if let Ok(bytes) = fs::read(&cache_file) {
            if !bytes.is_empty() {
                return Ok(bytes);
            }
        }
    }
    // Use content-sniffed format decoding so JPEG/WebP files saved with a `.png` extension still decode!
    let img = image::ImageReader::open(&p)?
        .with_guessed_format()?
        .decode()?;
    let thumb = img.thumbnail(460, 460);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = cache_dir.join(format!(".tmp-fs-{}-{}-{}.webp", &key[..16], std::process::id(), seq));
    thumb.save_with_format(&tmp, ImageFormat::WebP)?;
    let bytes = fs::read(&tmp)?;
    if fs::rename(&tmp, &cache_file).is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(bytes)
}

/// Write a human- and AI-readable `.studio-index.md` sidecar manifest inside a directory
/// without touching or renaming a single original file!
pub fn export_directory_manifest(dir_str: &str) -> Result<(String, usize)> {
    let canon = canonicalize_clean(Path::new(dir_str.trim()))?;
    let dir_path = canon.to_string_lossy().to_string();
    let conn = open_conn()?;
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
        WHERE a.is_removed = 0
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
    let rows = stmt.query_map([], |r| {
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
        let relative = match path_relative_to(&row.0, &dir_path) {
            Some(relative) if !relative.is_empty() && !relative.contains('/') => relative,
            _ => continue,
        };
        let clean_path = PathBuf::from(normalize_stored_path(&row.0));
        let fname = clean_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| row.1.clone());
        let stars = if row.5 > 0 { "★".repeat(row.5 as usize) } else { "-".to_string() };
        let note = row.6.replace('|', "/");
        lines.push(format!(
            "| `{}` | {}×{} | {} | {} | {} | {} | {} |",
            if relative.is_empty() { fname.as_str() } else { fname.as_str() },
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

#[cfg(target_os = "windows")]
fn windows_shell_execute(file: &str, params: Option<&str>) {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut std::ffi::c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }

    let to_wide = |s: &str| -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };

    let open_wide = to_wide("open");
    let file_wide = to_wide(file);
    let params_wide = params.map(to_wide);

    std::thread::spawn(move || unsafe {
        let hr = CoInitializeEx(std::ptr::null_mut(), 0x2 | 0x4);
        let params_ptr = params_wide
            .as_ref()
            .map(|v| v.as_ptr())
            .unwrap_or(std::ptr::null());
        ShellExecuteW(
            std::ptr::null_mut(),
            open_wide.as_ptr(),
            file_wide.as_ptr(),
            params_ptr,
            std::ptr::null(),
            1,
        );
        if hr >= 0 {
            CoUninitialize();
        }
    });
}

/// Cross-platform "Reveal in Finder / Explorer / Linux File Manager"
pub fn reveal_path_in_os(path_str: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg("-R").arg(path_str).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let norm = normalize_stored_path(path_str.trim());
        windows_shell_execute("explorer.exe", Some(&format!("/select,\"{}\"", norm)));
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
        let norm = normalize_stored_path(&target.to_string_lossy());
        windows_shell_execute(&norm, None);
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&target).spawn();
    }
}

/// Add a browsed directory to scan_roots so user can quickly index it
pub fn add_folder_to_library(dir_str: &str) -> Result<i64> {
    let canon = canonicalize_clean(Path::new(dir_str.trim()))?;
    let p_str = canon.to_string_lossy().to_string();
    let path = path_key(&p_str);
    let label = canon
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| p_str.clone());
    let conn = open_conn()?;
    let roots: Vec<(i64, String)> = {
        let mut stmt = conn.prepare("SELECT id, path FROM scan_roots ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    if let Some((id, _)) = roots.into_iter().find(|(_, existing)| path_key(existing) == path) {
        return Ok(id);
    }
    conn.execute(
        "INSERT OR IGNORE INTO scan_roots (path, label, enabled) VALUES (?1, ?2, 1)",
        params![p_str, label],
    )?;
    let roots: Vec<(i64, String)> = {
        let mut stmt = conn.prepare("SELECT id, path FROM scan_roots ORDER BY id")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    roots
        .into_iter()
        .find(|(_, existing)| path_key(existing) == path)
        .map(|(id, _)| id)
        .ok_or_else(|| anyhow::anyhow!("无法读取新增的扫描根"))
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
    let target = canonicalize_clean(Path::new(req.path.trim()))?;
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
    let target = canonicalize_clean(Path::new(path_str.trim()))?;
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
        let trash_path = trash::move_to_trash(&target, &safe_reason)?;
        let mut conn = open_conn()?;
        let tx = conn.transaction()?;
        let mut affected_ids = std::collections::HashSet::<i64>::new();

        let aliases: Vec<(i64, i64, String)> = {
            let mut stmt = tx.prepare("SELECT id, asset_id, file_path FROM asset_aliases")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)))?
                .filter_map(|row| row.ok())
                .filter(|(_, _, path)| path_starts_with(path, &target_str))
                .collect();
            rows
        };
        for (alias_id, asset_id, _) in aliases {
            tx.execute("UPDATE asset_aliases SET exists_on_disk = 0 WHERE id = ?1", [alias_id])?;
            affected_ids.insert(asset_id);
        }

        let primary_rows: Vec<(i64, String)> = {
            let mut stmt = tx.prepare("SELECT id, primary_path FROM assets")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))?
                .filter_map(|row| row.ok())
                .filter(|(_, path)| path_starts_with(path, &target_str))
                .collect();
            rows
        };
        for (asset_id, _) in primary_rows {
            affected_ids.insert(asset_id);
        }

        let now = utc_now_iso();
        for asset_id in &affected_ids {
            let remaining: i64 = tx.query_row(
                "SELECT COUNT(*) FROM asset_aliases WHERE asset_id = ?1 AND exists_on_disk = 1",
                [asset_id],
                |r| r.get(0),
            )?;
            if remaining == 0 {
                tx.execute(
                    "UPDATE assets SET is_removed = 1, on_disk = 0, updated_at = ?1 WHERE id = ?2",
                    params![now, asset_id],
                )?;
            } else {
                let primary_path: String = tx.query_row(
                    "SELECT primary_path FROM assets WHERE id = ?1",
                    [asset_id],
                    |r| r.get(0),
                )?;
                if path_starts_with(&primary_path, &target_str) {
                    let next_primary: String = tx.query_row(
                        "SELECT file_path FROM asset_aliases WHERE asset_id = ?1 AND exists_on_disk = 1 LIMIT 1",
                        [asset_id],
                        |r| r.get(0),
                    )?;
                    tx.execute(
                        "UPDATE assets SET primary_path = ?1, is_removed = 0, on_disk = 1, updated_at = ?2 WHERE id = ?3",
                        params![next_primary, now, asset_id],
                    )?;
                }
            }
        }
        let ids: Vec<i64> = affected_ids.into_iter().collect();
        sync_fts_for_assets(&tx, &ids)?;
        tx.commit()?;
        return Ok(serde_json::json!({
            "ok": true,
            "is_dir": true,
            "original_path": target_str,
            "trash_path": trash_path,
            "notice": format!("文件夹已安全移入待删除区：{}，未真删除。", trash_path)
        }));
    }
    bail!("路径不存在: {}", path_str);
}

pub fn validate_safe_filename(name: &str) -> Result<String> {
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
    let old_str = normalize_stored_path(&old_path.to_string_lossy());
    let new_str = normalize_stored_path(&new_path.to_string_lossy());
    let old_key = path_key(&old_str);
    let new_name = new_path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let new_folder_name = parent_folder_name(&new_str);
    let old_name = old_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut conn = open_conn()?;
    let tx = conn.transaction()?;
    let now = utc_now_iso();
    let mut updated = 0usize;
    let mut affected_ids = std::collections::HashSet::<i64>::new();

    let assets: Vec<(i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, primary_path FROM assets")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    for (asset_id, path) in assets {
        let relative = if is_dir {
            path_relative_to(&path, &old_str)
        } else if path_key(&path) == old_key {
            Some(String::new())
        } else {
            None
        };
        let Some(relative) = relative else { continue };
        let next_path = if is_dir { join_relative(&new_str, &relative) } else { new_str.clone() };
        if is_dir {
            updated += tx.execute(
                "UPDATE assets SET primary_path = ?1, folder_name = ?2, updated_at = ?3 WHERE id = ?4",
                params![next_path, parent_folder_name(&next_path), now, asset_id],
            )?;
        } else {
            updated += tx.execute(
                "UPDATE assets SET primary_path = ?1, filename = ?2, folder_name = ?3, updated_at = ?4 WHERE id = ?5",
                params![next_path, new_name, new_folder_name, now, asset_id],
            )?;
        }
        affected_ids.insert(asset_id);
    }

    let aliases: Vec<(i64, i64, String)> = {
        let mut stmt = tx.prepare("SELECT id, asset_id, file_path FROM asset_aliases")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|row| row.ok())
            .collect();
        rows
    };
    let mut alias_by_path: std::collections::HashMap<String, Vec<(i64, i64)>> =
        std::collections::HashMap::with_capacity(aliases.len());
    for (alias_id, asset_id, path) in &aliases {
        alias_by_path
            .entry(path_key(path))
            .or_default()
            .push((*alias_id, *asset_id));
    }
    let mut deleted_alias_ids = std::collections::HashSet::<i64>::new();
    for (alias_id, asset_id, path) in &aliases {
        if deleted_alias_ids.contains(alias_id) {
            continue;
        }
        let relative = if is_dir {
            path_relative_to(path, &old_str)
        } else if path_key(path) == old_key {
            Some(String::new())
        } else {
            None
        };
        let Some(relative) = relative else { continue };
        let next_path = if is_dir { join_relative(&new_str, &relative) } else { new_str.clone() };
        if let Some(matches) = alias_by_path.get(&path_key(&next_path)) {
            for (other_id, other_asset_id) in matches {
                if other_id != alias_id && !deleted_alias_ids.contains(other_id) {
                    tx.execute("DELETE FROM asset_aliases WHERE id = ?1", [other_id])?;
                    deleted_alias_ids.insert(*other_id);
                    affected_ids.insert(*other_asset_id);
                    updated += 1;
                }
            }
        }
        updated += tx.execute(
            "UPDATE asset_aliases SET file_path = ?1, folder_name = ?2 WHERE id = ?3",
            params![next_path, parent_folder_name(&next_path), alias_id],
        )?;
        affected_ids.insert(*asset_id);
    }

    if is_dir {
        let roots: Vec<(i64, String, String)> = {
            let mut stmt = tx.prepare("SELECT id, path, label FROM scan_roots")?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .filter_map(|row| row.ok())
                .collect();
            rows
        };
        for (root_id, path, label) in roots {
            let Some(rel) = path_relative_to(&path, &old_str) else {
                continue;
            };
            let next_path = join_relative(&new_str, &rel);
            let next_label = if rel.is_empty() && !old_name.is_empty() && label == old_name {
                new_name.as_str()
            } else {
                label.as_str()
            };
            updated += tx.execute(
                "UPDATE OR IGNORE scan_roots SET path = ?1, label = ?2 WHERE id = ?3",
                params![next_path, next_label, root_id],
            )?;
        }
    }

    let ids: Vec<i64> = affected_ids.into_iter().collect();
    sync_fts_for_assets(&tx, &ids)?;
    tx.commit()?;
    Ok(updated)
}

/// Safely rename a file or folder on disk and keep SQLite index + `.studio-index.md` in sync.
pub fn rename_fs_entry(path_str: &str, new_name: &str) -> Result<serde_json::Value> {
    let src = canonicalize_clean(Path::new(path_str.trim()))?;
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
    let src = canonicalize_clean(Path::new(path_str.trim()))?;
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
    let dest = canonicalize_clean(Path::new(dest_dir.trim()))?;
    if !dest.is_dir() {
        bail!("目标文件夹不存在: {}", dest_dir);
    }
    let mut copied = Vec::new();
    let mut errors = Vec::new();
    for p in paths {
        let src = match canonicalize_clean(Path::new(p.trim())) {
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
    let dest = canonicalize_clean(Path::new(dest_dir.trim()))?;
    if !dest.is_dir() {
        bail!("目标文件夹不存在: {}", dest_dir);
    }
    let mut moved = Vec::new();
    let mut errors = Vec::new();
    for p in paths {
        let src = match canonicalize_clean(Path::new(p.trim())) {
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
                        trash::move_to_trash(&src, "[Bridge跨卷移动] 已复制到目标目录，旧位置安全移入待删")?;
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

    #[test]
    fn test_browse_flatten_images_and_rel_dir() {
        let base = std::env::temp_dir().join(format!("ocstudio-flatten-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("sub1/nested")).unwrap();
        fs::create_dir_all(base.join("99_待删除")).unwrap();
        fs::create_dir_all(base.join(".git")).unwrap();
        fs::write(base.join("root.png"), "img").unwrap();
        fs::write(base.join("notes.txt"), "txt").unwrap();
        fs::write(base.join("sub1/a.webp"), "img").unwrap();
        fs::write(base.join("sub1/nested/b.jpg"), "img").unwrap();
        fs::write(base.join("sub1/nested/doc.md"), "md").unwrap();
        fs::write(base.join("99_待删除/deleted.png"), "img").unwrap();
        fs::write(base.join(".git/ignored.png"), "img").unwrap();

        let res = browse_directory_with_options(
            base.to_str().unwrap(),
            false,
            false,
            true,
            Some("image"),
            5000,
        )
        .unwrap();

        assert!(res.flatten);
        assert!(!res.truncated);
        assert!(res.folders.is_empty());
        assert_eq!(res.files.len(), 3);
        let names: Vec<&str> = res.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["a.webp", "b.jpg", "root.png"]);
        let b_entry = res.files.iter().find(|f| f.name == "b.jpg").unwrap();
        assert_eq!(b_entry.rel_dir.as_deref(), Some("sub1/nested"));
        let root_entry = res.files.iter().find(|f| f.name == "root.png").unwrap();
        assert_eq!(root_entry.rel_dir, None);

        let _ = fs::remove_dir_all(&base);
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
