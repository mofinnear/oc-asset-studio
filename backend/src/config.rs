use std::env;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 8788;

pub const STUDIO_DIR: &str = "/Volumes/JD_SSD/00_Agents/Antigravity/工作区/x-wallpaper-studio";
pub const CACHE_ROOT: &str = "/Volumes/LQ1000/build-cache.noindex/oc-asset-studio";
pub const OUTPUT_ROOT: &str = "/Volumes/JD_SSD/00_Agents/Antigravity/输出";
pub const ARCHIVE_DIR_NAME: &str = "2026-12-03-codex-wallpaper-session-archive";
pub const COLLECTION_DIR_NAME: &str = "2026-12-02-anime-protagonists-collection";
pub const SAFE_RM_BIN: &str = "/Volumes/JD_SSD/10_代码/agent-house-rules/bin/safe-rm";

pub const DEFAULT_DATE_PREFIXES: &[&str] = &["2026-11-29", "2026-11-30", "2026-12-02", "2026-12-03"];
pub const EXCLUDE_DIR_KEYWORDS: &[&str] = &["cabinet", "dwg", "调图", "材质", "hdri"];

pub fn host() -> String {
    env::var("OC_STUDIO_HOST").unwrap_or_else(|_| DEFAULT_HOST.to_string())
}

pub fn port() -> u16 {
    env::var("OC_STUDIO_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

pub fn db_dir() -> PathBuf {
    PathBuf::from(STUDIO_DIR).join(".studio-db")
}

pub fn db_path() -> PathBuf {
    db_dir().join("library.db")
}

pub fn thumb_dir() -> PathBuf {
    PathBuf::from(CACHE_ROOT).join("thumbs")
}

pub fn dist_dir() -> PathBuf {
    PathBuf::from(CACHE_ROOT).join("dist")
}

pub fn roster_md() -> PathBuf {
    PathBuf::from(STUDIO_DIR).join("prompts/anime-protagonist-roster.md")
}

pub fn final_prompts_md() -> PathBuf {
    PathBuf::from(STUDIO_DIR).join("prompts/final-protagonist-prompts.md")
}

pub fn build_pack_script() -> PathBuf {
    PathBuf::from(STUDIO_DIR).join("scripts/build_pack.py")
}

pub fn ensure_runtime_dirs() -> anyhow::Result<()> {
    fs::create_dir_all(db_dir())?;
    fs::create_dir_all(thumb_dir())?;
    Ok(())
}

pub fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| matches!(e.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"))
        .unwrap_or(false)
}

pub fn is_supported_media_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            matches!(
                e.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
                    | "mp4" | "mov" | "webm" | "mkv" | "m4v"
                    | "mp3" | "wav" | "flac" | "m4a" | "ogg"
                    | "pdf" | "svg" | "psd" | "ai" | "eps"
                    | "glb" | "gltf" | "obj" | "fbx" | "stl"
                    | "dwg" | "dxf"
            )
        })
        .unwrap_or(false)
}

pub fn discover_default_scan_roots() -> Vec<(String, String)> {
    let root = Path::new(OUTPUT_ROOT);
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return out;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();

    for dir in dirs {
        let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !DEFAULT_DATE_PREFIXES.iter().any(|p| name.starts_with(p)) {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if EXCLUDE_DIR_KEYWORDS.iter().any(|k| lower.contains(k)) {
            continue;
        }
        let label = if name == ARCHIVE_DIR_NAME {
            "归集总库".to_string()
        } else {
            name.to_string()
        };
        out.push((dir.to_string_lossy().to_string(), label));
    }
    out
}
