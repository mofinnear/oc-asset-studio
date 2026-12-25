use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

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

/// Studio 工作目录。默认固定为 `STUDIO_DIR`；可用环境变量 `OC_STUDIO_DIR` 覆盖，
/// 便于在库副本上做扫描验证而不污染正式素材库。
pub fn studio_dir() -> PathBuf {
    match env::var("OC_STUDIO_DIR") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v.trim()),
        _ => {
            #[cfg(target_os = "windows")]
            {
                if let Ok(base) = env::var("LOCALAPPDATA") {
                    return PathBuf::from(base).join("OC-Asset-Studio");
                }
                if let Ok(home) = env::var("USERPROFILE") {
                    return PathBuf::from(home).join("OC-Asset-Studio");
                }
                PathBuf::from("OC-Asset-Studio-Data")
            }
            #[cfg(not(target_os = "windows"))]
            {
                PathBuf::from(STUDIO_DIR)
            }
        }
    }
}

pub fn db_dir() -> PathBuf {
    studio_dir().join(".studio-db")
}

pub fn db_path() -> PathBuf {
    db_dir().join("library.db")
}

/// 运行期缓存根目录。默认固定为共享缓存 `CACHE_ROOT`；
/// 可用 `OC_STUDIO_CACHE_ROOT` 覆盖（与原生壳的同名变量一致），
/// 便于测试实例把缩略图等派生物写到自己名下，不污染业主在用的共享缓存。
pub fn cache_root() -> PathBuf {
    match env::var("OC_STUDIO_CACHE_ROOT") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v.trim()),
        _ => {
            #[cfg(target_os = "windows")]
            {
                studio_dir().join("cache")
            }
            #[cfg(not(target_os = "windows"))]
            {
                PathBuf::from(CACHE_ROOT)
            }
        }
    }
}

pub fn output_root() -> PathBuf {
    if let Ok(value) = env::var("OC_STUDIO_OUTPUT_ROOT") {
        if !value.trim().is_empty() {
            return PathBuf::from(value.trim());
        }
    }
    #[cfg(target_os = "windows")]
    {
        studio_dir().join("output")
    }
    #[cfg(not(target_os = "windows"))]
    {
        PathBuf::from(OUTPUT_ROOT)
    }
}

pub fn thumb_dir() -> PathBuf {
    cache_root().join("thumbs")
}

/// 前端静态资源目录。默认固定为共享缓存里的 `dist`；
/// 可用 `OC_STUDIO_DIST_DIR` 覆盖，便于测试实例使用独立的前端副本，
/// 不覆盖业主正在运行的实例所服务的目录。
pub fn dist_dir() -> PathBuf {
    if let Ok(v) = env::var("OC_STUDIO_DIST_DIR") {
        if !v.trim().is_empty() {
            return PathBuf::from(v.trim());
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            let beside = dir.join("dist");
            if beside.join("index.html").exists() {
                return beside;
            }
        }
    }
    cache_root().join("dist")
}

pub fn roster_md() -> PathBuf {
    studio_dir().join("prompts/anime-protagonist-roster.md")
}

pub fn final_prompts_md() -> PathBuf {
    studio_dir().join("prompts/final-protagonist-prompts.md")
}

pub fn build_pack_script() -> PathBuf {
    if let Ok(value) = env::var("OC_STUDIO_BUILD_PACK_SCRIPT") {
        if !value.trim().is_empty() {
            return PathBuf::from(value.trim());
        }
    }

    let studio_script = studio_dir().join("scripts/build_pack.py");
    let mut candidates = vec![studio_script.clone()];
    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("scripts/build_pack.py"));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("scripts/build_pack.py"));
            }
        }
    }
    candidates.push(cache_root().join("scripts/build_pack.py"));
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .unwrap_or(studio_script)
}

pub fn find_python() -> Option<(String, Vec<String>)> {
    if let Ok(value) = env::var("OC_STUDIO_PYTHON") {
        if !value.trim().is_empty() {
            let command = value.trim().to_string();
            if python_command_works(&command, &[]) {
                return Some((command, Vec::new()));
            }
        }
    }

    #[cfg(target_os = "windows")]
    let candidates: Vec<(&str, Vec<&str>)> = vec![
        ("py", vec!["-3"]),
        ("python", vec![]),
        ("python3", vec![]),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates: Vec<(&str, Vec<&str>)> = vec![("python3", vec![]), ("python", vec![])];

    candidates.into_iter().find_map(|(command, args)| {
        if python_command_works(command, &args) {
            Some((
                command.to_string(),
                args.into_iter().map(str::to_string).collect(),
            ))
        } else {
            None
        }
    })
}

fn python_command_works(command: &str, args: &[&str]) -> bool {
    Command::new(command)
        .args(args)
        .arg("--version")
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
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

/// 文件扩展名（小写，无点）。无法解析时返回空串。
pub fn ext_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// 可在文件浏览中做正文预览的文档扩展名。
/// `pdf` 走浏览器内嵌渲染，其余走正文抽取。
pub const DOCUMENT_PREVIEW_EXTS: &[&str] = &[
    "pdf", "md", "txt", "json", "yaml", "yml", "csv", "doc", "docx", "rtf", "odt", "fountain", "fdx",
];

/// 允许进入素材库的文档扩展名。
/// 与预览集的差别是 `json` / `yaml` / `yml`：它们在扫描根里是模型元数据、训练配置等
/// 机器数据产物（实测单文件最大约 9MB），入库是噪声，故只在文件浏览里展示、不进素材库。
pub const DOCUMENT_INDEXABLE_EXTS: &[&str] = &[
    "pdf", "md", "txt", "csv", "doc", "docx", "rtf", "odt", "fountain", "fdx",
];

/// 扩展名（字符串）是否属于可预览文档。
pub fn is_document_ext_str(ext: &str) -> bool {
    DOCUMENT_PREVIEW_EXTS.contains(&ext.to_ascii_lowercase().as_str())
}

/// 文件是否属于可预览文档。
pub fn is_document_ext(path: &Path) -> bool {
    is_document_ext_str(&ext_lower(path))
}

/// 文件是否属于可入库文档。
pub fn is_indexable_document_ext(path: &Path) -> bool {
    DOCUMENT_INDEXABLE_EXTS.contains(&ext_lower(path).as_str())
}

pub fn is_supported_media_ext(path: &Path) -> bool {
    let e = ext_lower(path);
    if matches!(
        e.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
            | "mp4" | "mov" | "webm" | "mkv" | "m4v"
            | "mp3" | "wav" | "flac" | "m4a" | "ogg" | "aac" | "opus"
            | "svg" | "psd" | "ai" | "eps"
            | "glb" | "gltf" | "obj" | "fbx" | "stl"
            | "dwg" | "dxf"
    ) {
        return true;
    }
    DOCUMENT_INDEXABLE_EXTS.contains(&e.as_str())
}

pub fn discover_default_scan_roots() -> Vec<(String, String)> {
    let root = output_root();
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&root) else {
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
