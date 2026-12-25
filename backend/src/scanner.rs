use anyhow::Result;
use chrono::{DateTime, Utc};
use image::imageops::FilterType;
use image::{GenericImageView, ImageFormat};
use rayon::prelude::*;
use regex::Regex;
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;
use walkdir::WalkDir;

use crate::config::{
    discover_default_scan_roots, final_prompts_md, is_indexable_document_ext, is_supported_media_ext,
    roster_md, thumb_dir, ARCHIVE_DIR_NAME, COLLECTION_DIR_NAME,
};
use crate::db::{index_asset_color_buckets, init_db, open_conn, rebuild_fts, utc_now_iso};
use crate::fs_browser::{classify_media_kind, parse_directory_manifest, ManifestEntry};
use crate::models::ScanStats;
use crate::path_utils::canonicalize_clean;

fn hex_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"#[0-9A-Fa-f]{6}\b").unwrap())
}

fn version_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)(?:^|[-_])v(\d+)(?:$|[-_.])").unwrap())
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

fn aspect_ratio_label(w: u32, h: u32) -> String {
    if w == 0 || h == 0 {
        return "unknown".to_string();
    }
    let r = w as f64 / h as f64;
    if (r - 16.0 / 9.0).abs() < 0.08 {
        return "16:9".to_string();
    }
    if (r - 9.0 / 16.0).abs() < 0.08 {
        return "9:16".to_string();
    }
    if (r - 21.0 / 9.0).abs() < 0.12 {
        return "21:9".to_string();
    }
    if (r - 4.0 / 3.0).abs() < 0.08 {
        return "4:3".to_string();
    }
    if (r - 3.0 / 4.0).abs() < 0.08 {
        return "3:4".to_string();
    }
    if (r - 1.0).abs() < 0.06 {
        return "1:1".to_string();
    }
    let g = gcd(w, h);
    format!("{}:{}", w / g, h / g)
}

pub(crate) fn sha256_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn extract_dominant_colors(img: &image::DynamicImage) -> Vec<String> {
    let small = img.resize_exact(48, 48, FilterType::Triangle).to_rgb8();
    let mut buckets: HashMap<(u8, u8, u8), (u64, u64, u64, u64)> = HashMap::new();
    for px in small.pixels() {
        let r = px[0];
        let g = px[1];
        let b = px[2];
        let key = (r >> 4, g >> 4, b >> 4);
        let entry = buckets.entry(key).or_insert((0, 0, 0, 0));
        entry.0 += 1;
        entry.1 += r as u64;
        entry.2 += g as u64;
        entry.3 += b as u64;
    }
    let mut ranked: Vec<_> = buckets.into_values().collect();
    ranked.sort_by(|a, b| b.0.cmp(&a.0));

    let mut colors: Vec<String> = Vec::new();
    let mut chosen_rgb: Vec<(i32, i32, i32)> = Vec::new();
    for (cnt, sr, sg, sb) in ranked {
        if cnt == 0 {
            continue;
        }
        let r = (sr / cnt) as i32;
        let g = (sg / cnt) as i32;
        let b = (sb / cnt) as i32;
        // Keep colors visually distinct when possible
        let too_close = chosen_rgb.iter().any(|(cr, cg, cb)| {
            (r - cr).abs() + (g - cg).abs() + (b - cb).abs() < 60
        });
        if too_close && colors.len() >= 2 {
            continue;
        }
        chosen_rgb.push((r, g, b));
        colors.push(format!("#{:02X}{:02X}{:02X}", r, g, b));
        if colors.len() >= 5 {
            break;
        }
    }
    colors
}

fn sharded_thumb_path(thumb_name: &str) -> PathBuf {
    if thumb_name.len() >= 4 {
        thumb_dir().join(&thumb_name[0..2]).join(&thumb_name[2..4]).join(thumb_name)
    } else {
        thumb_dir().join(thumb_name)
    }
}

fn ensure_thumb_and_meta(path: &Path, digest: &str, need_image_meta: bool) -> Result<(u32, u32, Vec<String>, String)> {
    let thumb_name = format!("{}.webp", &digest[..16]);
    let flat_path = thumb_dir().join(&thumb_name);
    let shard_path = sharded_thumb_path(&thumb_name);
    let thumb_exists = shard_path.exists() || flat_path.exists();
    if !need_image_meta && thumb_exists {
        return Ok((0, 0, vec![], thumb_name));
    }
    let img = image::open(path)?;
    let (w, h) = img.dimensions();
    let colors = extract_dominant_colors(&img);
    if !thumb_exists {
        if let Some(parent) = shard_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let thumb = img.thumbnail(520, 520);
        let tmp_path = shard_path.with_extension("tmp.webp");
        thumb.save_with_format(&tmp_path, ImageFormat::WebP)?;
        let _ = fs::rename(&tmp_path, &shard_path);
    }
    Ok((w, h, colors, thumb_name))
}

#[derive(Debug, Clone)]
struct SidecarData {
    prompt: String,
    negative_prompt: String,
    model: String,
    seed: String,
    parent_path: String,
    ref_paths: Vec<String>,
    note: String,
    source_doc: String,
    raw_json: String,
}

fn read_sidecar(path: &Path) -> Option<SidecarData> {
    let json_path = path.with_extension("asset.json");
    if json_path.exists() {
        if let Ok(raw) = fs::read_to_string(&json_path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                let ref_paths = v
                    .get("ref_paths")
                    .and_then(|x| x.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|s| s.as_str().map(|st| st.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                return Some(SidecarData {
                    prompt: v.get("prompt").and_then(|x| x.as_str()).unwrap_or("").trim().to_string(),
                    negative_prompt: v.get("negative_prompt").and_then(|x| x.as_str()).unwrap_or("").trim().to_string(),
                    model: v.get("model").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    seed: v.get("seed").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    parent_path: v.get("parent_path").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    ref_paths,
                    note: v.get("note").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    source_doc: json_path.to_string_lossy().to_string(),
                    raw_json: raw,
                });
            }
        }
    }

    let txt_candidates = [
        path.with_extension("txt"),
        path.parent()
            .unwrap_or_else(|| Path::new("."))
            .join(format!("{}-meta.txt", path.file_stem()?.to_string_lossy())),
    ];
    for cand in txt_candidates {
        if cand.exists() {
            if let Ok(txt) = fs::read_to_string(&cand) {
                let trimmed = txt.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(SidecarData {
                        prompt: trimmed,
                        negative_prompt: String::new(),
                        model: String::new(),
                        seed: String::new(),
                        parent_path: String::new(),
                        ref_paths: vec![],
                        note: String::new(),
                        source_doc: cand.to_string_lossy().to_string(),
                        raw_json: "{}".to_string(),
                    });
                }
            }
        }
    }
    None
}

fn infer_engine(path: &Path) -> String {
    let s = path.to_string_lossy().to_ascii_lowercase();
    if s.contains("krea2") || s.contains("prose210") {
        "krea2".to_string()
    } else if s.contains("mflux") || s.contains("flux") {
        "mflux".to_string()
    } else if s.contains("sdxl") || s.contains("animagine") || s.contains("hassaku") {
        "sdxl".to_string()
    } else if s.contains("codex") || s.contains("seaside") || s.contains("freeform") || s.contains("精选定稿") {
        "codex".to_string()
    } else {
        "unknown".to_string()
    }
}

/// 文档 sidecar 判定用的 stem 归一：小写 + 去掉语言后缀（`.zh` / `.en` / `.cn` / `.jp`）。
/// 例如 `3926.zh.txt` 与 `3926.png` 归一后同 stem，视为同一个媒体的附属说明文件。
fn normalize_doc_stem(stem: &str) -> String {
    let lower = stem.to_ascii_lowercase();
    for suffix in [".zh", ".en", ".cn", ".jp"] {
        if let Some(base) = lower.strip_suffix(suffix) {
            if !base.is_empty() {
                return base.to_string();
            }
        }
    }
    lower
}

/// 文档是否为媒体的附属说明文件（sidecar）：
/// - v1：同目录下存在同 stem 的媒体兄弟文件；
/// - v2：同一扫描根内存在同 stem 的媒体文件（跨目录）。
/// 这类文件是媒体的提示词/备注附件，不作为独立素材进入素材库。
fn is_media_sidecar_document(
    doc_path: &Path,
    doc_stem: &str,
    root_media_stems: &HashSet<String>,
    dir_media_stems: &HashMap<PathBuf, HashSet<String>>,
) -> bool {
    let same_dir = doc_path
        .parent()
        .and_then(|d| dir_media_stems.get(d))
        .map(|s| s.contains(doc_stem))
        .unwrap_or(false);
    if same_dir {
        return true;
    }
    root_media_stems.contains(doc_stem)
}

/// 检测图片四周边缘是否为白底/浅灰底或透明底（典型白底角色设计图 / 透明立绘）
pub(crate) fn is_light_or_transparent_backdrop(img: &image::DynamicImage) -> bool {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    if w < 16 || h < 16 {
        return false;
    }
    let steps = 10u32;
    let mut total = 0u32;
    let mut light_or_clear = 0u32;
    let mut check = |x: u32, y: u32| {
        let p = rgba.get_pixel(x.min(w - 1), y.min(h - 1)).0;
        total += 1;
        let a = p[3];
        if a < 24 {
            light_or_clear += 1;
            return;
        }
        let max_c = p[0].max(p[1]).max(p[2]);
        let min_c = p[0].min(p[1]).min(p[2]);
        if p[0] >= 224 && p[1] >= 224 && p[2] >= 224 && (max_c - min_c) <= 26 {
            light_or_clear += 1;
        }
    };
    let pad_x = (w / 40).max(2);
    let pad_y = (h / 40).max(2);
    for i in 0..=steps {
        let x = pad_x + (w - 2 * pad_x) * i / steps;
        let y = pad_y + (h - 2 * pad_y) * i / steps;
        check(x, pad_y);
        check(x, h - 1 - pad_y);
        check(pad_x, y);
        check(w - 1 - pad_x, y);
    }
    total > 0 && (light_or_clear * 100 / total) >= 72
}

pub(crate) fn infer_asset_type_with_backdrop(path: &Path, is_white_backdrop: bool) -> String {
    let full = path.to_string_lossy();
    let lower = full.to_ascii_lowercase();
    let fname = path
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mkind = classify_media_kind(&ext);

    // 音频细分：配音/声线 (voice) | 音效 (sfx) | 背景音乐 (bgm) | 通用音频 (audio)
    if mkind == "audio" {
        if lower.contains("voice")
            || lower.contains("vocal")
            || lower.contains("dialogue")
            || lower.contains("tts")
            || lower.contains("dub")
            || full.contains("配音")
            || full.contains("声线")
            || full.contains("台词")
            || full.contains("人声")
        {
            return "voice".to_string();
        }
        if lower.contains("sfx")
            || lower.contains("foley")
            || fname.starts_with("se_")
            || fname.starts_with("sfx_")
            || full.contains("音效")
        {
            return "sfx".to_string();
        }
        if lower.contains("bgm")
            || lower.contains("ost")
            || lower.contains("music")
            || lower.contains("soundtrack")
            || full.contains("配乐")
            || full.contains("背景音乐")
            || full.contains("音乐")
        {
            return "bgm".to_string();
        }
        return "audio".to_string();
    }

    // 文档细分：剧本 (script) | 通用文档 (document)
    if is_indexable_document_ext(path) {
        if matches!(ext.as_str(), "fountain" | "fdx")
            || lower.contains("script")
            || lower.contains("screenplay")
            || full.contains("剧本")
            || full.contains("台本")
            || full.contains("分镜脚本")
        {
            return "script".to_string();
        }
        return "document".to_string();
    }

    // 3D 导演台控图细分
    if fname.contains("blocking_clean")
        || fname.contains("blocking_annotated")
        || fname.contains("blocking_topdown")
        || lower.contains("director-stage")
        || full.contains("3d控图")
        || full.contains("导演台")
    {
        return "blocking".to_string();
    }

    static NUM_PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let num_re = NUM_PREFIX_RE.get_or_init(|| Regex::new(r"^\d{2}-[a-z]+").unwrap());

    // 细分角色设计：表情 / 服装 / 动作
    if fname.contains("expression")
        || fname.contains("face")
        || full.contains("表情")
        || full.contains("差分")
        || full.contains("颜艺")
    {
        return "expression".to_string();
    }
    if fname.contains("outfit")
        || fname.contains("costume")
        || fname.contains("wardrobe")
        || full.contains("服装")
        || full.contains("换装")
        || full.contains("穿搭")
        || full.contains("服饰")
    {
        return "outfit".to_string();
    }
    if fname.contains("pose")
        || fname.contains("action")
        || fname.contains("gesture")
        || full.contains("动作")
        || full.contains("姿态")
        || full.contains("动态")
    {
        return "pose".to_string();
    }

    if full.contains("02-角色设定表")
        || fname.contains("sheet")
        || fname.contains("turnaround")
        || full.contains("设定表")
        || full.contains("三视图")
        || full.contains("角色定妆")
        || full.contains("立绘")
        || lower.contains("anime-protagonists-collection")
    {
        return "sheet".to_string();
    }
    if full.contains("01-精选定稿") && num_re.is_match(&fname) {
        return "sheet".to_string();
    }
    if full.contains("04-早期概念")
        || lower.contains("charisma")
        || lower.contains("5themes")
        || lower.contains("bottle")
    {
        return "concept".to_string();
    }
    if lower.contains("painterly")
        || lower.contains("anti-ai")
        || lower.contains("pilot")
        || lower.contains("styleab")
        || full.contains("选型调研")
    {
        return "pilot".to_string();
    }
    if is_white_backdrop {
        return "sheet".to_string();
    }
    "wallpaper".to_string()
}

fn infer_asset_type(path: &Path) -> String {
    infer_asset_type_with_backdrop(path, false)
}

/// 一键智能识别某个角色名下所有图片并自动打上系统标签（画面类型 / 角色设定 / 版本），
/// 若图片在某个标签组中已有标签，则尊重用户的设置、绝不覆盖。
pub fn auto_classify_character_assets(character_id: i64) -> Result<(usize, usize)> {
    init_db()?;
    let conn = open_conn()?;
    let now = utc_now_iso();

    // 加载标签 name -> (id, group_name)
    let mut tag_by_name: HashMap<String, (i64, String)> = HashMap::new();
    let mut group_by_tag_id: HashMap<i64, String> = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT id, name, group_name FROM tags")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let tid: i64 = r.get(0)?;
            let name: String = r.get(1)?;
            let grp: String = r.get(2)?;
            tag_by_name.insert(name, (tid, grp.clone()));
            group_by_tag_id.insert(tid, grp);
        }
    }

    let mut rows_data: Vec<(i64, String, String, String, i64, i64, String)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            r#"
            SELECT a.id, COALESCE(a.primary_path, ''), COALESCE(a.thumb_rel, ''),
                   COALESCE(a.asset_type, 'wallpaper'), COALESCE(a.manual_locked, 0),
                   COALESCE(a.version_num, 1), COALESCE(a.status, 'draft')
            FROM assets a
            JOIN asset_characters ac ON ac.asset_id = a.id
            WHERE ac.character_id = ?1
              AND a.is_removed = 0
              AND a.on_disk = 1
              AND a.media_kind = 'image'
            "#,
        )?;
        let mut rows = stmt.query([character_id])?;
        while let Some(r) = rows.next()? {
            rows_data.push((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ));
        }
    }

    let checked = rows_data.len();
    let mut updated = 0usize;
    for (aid, primary_path, thumb_rel, cur_type, manual_locked, version_num, status) in rows_data {
        // 查该图已有标签所属的标签组
        let mut existing_groups: HashSet<String> = HashSet::new();
        {
            let mut st = conn.prepare("SELECT tag_id FROM asset_tags WHERE asset_id = ?1")?;
            let mut rs = st.query([aid])?;
            while let Some(r) = rs.next()? {
                let tid: i64 = r.get(0)?;
                if let Some(g) = group_by_tag_id.get(&tid) {
                    existing_groups.insert(g.clone());
                }
            }
        }

        let p = Path::new(&primary_path);
        let img_opt = if !thumb_rel.is_empty() {
            let sp = sharded_thumb_path(&thumb_rel);
            let fp = thumb_dir().join(&thumb_rel);
            if sp.exists() {
                image::open(&sp).ok()
            } else if fp.exists() {
                image::open(&fp).ok()
            } else {
                image::open(p).ok()
            }
        } else {
            image::open(p).ok()
        };
        let is_white = img_opt
            .as_ref()
            .map(is_light_or_transparent_backdrop)
            .unwrap_or(false);
        let inferred = infer_asset_type_with_backdrop(p, is_white);
        let is_design = matches!(
            inferred.as_str(),
            "sheet" | "expression" | "outfit" | "pose" | "concept"
        );

        let mut asset_changed = false;

        if manual_locked == 0 && inferred != cur_type {
            conn.execute(
                "UPDATE assets SET asset_type = ?1, updated_at = ?2 WHERE id = ?3",
                params![inferred, now, aid],
            )?;
            asset_changed = true;
        }

        // 1. 画面类型标签组（白底设计图 / 场景插画）
        if !existing_groups.contains("画面类型") {
            let screen_tag = if is_white || is_design { "白底设计图" } else { "场景插画" };
            if let Some((tid, _)) = tag_by_name.get(screen_tag) {
                let n = conn.execute(
                    "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                    params![aid, tid],
                )?;
                if n > 0 {
                    asset_changed = true;
                }
            }
        }

        // 2. 角色设定标签组（定妆 / 表情 / 服装 / 动作 / 概念）
        if !existing_groups.contains("角色设定") && is_design {
            let design_tag = match inferred.as_str() {
                "expression" => "表情",
                "outfit" => "服装",
                "pose" => "动作",
                "concept" => "概念",
                _ => "定妆",
            };
            if let Some((tid, _)) = tag_by_name.get(design_tag) {
                let n = conn.execute(
                    "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                    params![aid, tid],
                )?;
                if n > 0 {
                    asset_changed = true;
                }
            }
        }

        // 3. 版本标签组（V1..V5 / 定稿）
        if !existing_groups.contains("版本") {
            let ver_tag = if status == "final" {
                Some("定稿".to_string())
            } else if (1..=5).contains(&version_num) {
                Some(format!("V{}", version_num))
            } else {
                None
            };
            if let Some(vt) = ver_tag {
                if let Some((tid, _)) = tag_by_name.get(&vt) {
                    let n = conn.execute(
                        "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                        params![aid, tid],
                    )?;
                    if n > 0 {
                        asset_changed = true;
                    }
                }
            }
        }

        if asset_changed {
            updated += 1;
        }
    }
    Ok((checked, updated))
}

fn infer_style_line(path: &Path) -> String {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.contains("painterly") || lower.contains("luminous-oil") || lower.contains("gouache") {
        "painterly-oil".to_string()
    } else if lower.contains("anti-ai") || lower.contains("editorial") {
        "editorial-film".to_string()
    } else if lower.contains("charisma") || lower.contains("5themes") {
        "epic-oc".to_string()
    } else if lower.contains("krea2") || lower.contains("prose210") {
        "krea2-illust".to_string()
    } else {
        "cel-anime".to_string()
    }
}

fn infer_version_and_stack(path: &Path, asset_type: &str, matched_slugs: &[String]) -> (String, i64) {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    static ARCHIVE_PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let ap_re = ARCHIVE_PREFIX_RE.get_or_init(|| {
        Regex::new(r"^(?:b\d+(?:-v\d+)?-|0\d-(?:scene|painterly|anti-ai|freeform|seaside|5themes|charisma\d|pureanime|softmanga)-)").unwrap()
    });
    let clean = ap_re.replace(&stem, "").to_string();
    let clean = clean.strip_prefix("wall-").unwrap_or(&clean).to_string();

    let vm = version_re().captures(&clean);
    let mut vnum: i64 = vm
        .as_ref()
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse().ok())
        .unwrap_or(1);

    if asset_type == "sheet" && !matched_slugs.is_empty() {
        let slug = &matched_slugs[0];
        if vm.is_none() && (clean.contains("moe") || (clean.contains("codex") && stem.contains("v2"))) {
            vnum = 2;
        }
        return (format!("sheet:{}", slug), vnum);
    }

    if clean.contains("seaside-01-morning") || clean.contains("nagi-morning") {
        return ("scene:nagi-seaside-morning".to_string(), vnum);
    }
    if clean.contains("seaside-cottage") || clean.contains("nagi-cottage") {
        return ("scene:nagi-seaside-cottage".to_string(), vnum);
    }
    if clean.contains("freeform-02-nagi") {
        return ("scene:nagi-freeform-station".to_string(), vnum);
    }
    if clean.contains("scene-01-tsuyu") || clean.contains("tsuyu-seaside") {
        return ("scene:tsuyu-hydrangea".to_string(), vnum);
    }
    if clean.contains("scene-02-ren") || clean.contains("ren-sunlit-window") {
        return ("scene:ren-patisserie".to_string(), vnum);
    }
    if clean.contains("seaside-02-golden-sunset") || clean.contains("nagi-sunset") {
        return ("scene:nagi-seaside-sunset".to_string(), vnum);
    }
    if clean.contains("seaside-03-blue-hour") || clean.contains("nagi-blue-hour") {
        return ("scene:nagi-seaside-blue-hour".to_string(), vnum);
    }

    static TAIL_V_RE: OnceLock<Regex> = OnceLock::new();
    let tail_v = TAIL_V_RE.get_or_init(|| Regex::new(r"[-_]v\d+.*$").unwrap());
    static TAIL_TAG_RE: OnceLock<Regex> = OnceLock::new();
    let tail_tag = TAIL_TAG_RE.get_or_init(|| Regex::new(r"[-_](?:final|clean|minimal)$").unwrap());

    let base = tail_v.replace(&clean, "").to_string();
    let base = tail_tag.replace(&base, "").to_string();
    let key = if base.is_empty() { stem } else { base };
    (key.chars().take(64).collect(), vnum)
}

/// 汉字/CJK 判定（用于中文名边界检查）。
fn is_cjk_char(c: char) -> bool {
    let cp = c as u32;
    (0x4E00..=0x9FFF).contains(&cp)      // CJK 统一表意文字
        || (0x3400..=0x4DBF).contains(&cp) // 扩展 A
        || (0xF900..=0xFAFF).contains(&cp) // 兼容表意文字
        || (0x3040..=0x30FF).contains(&cp) // 日文假名
        || (0xAC00..=0xD7AF).contains(&cp) // 韩文音节
}

/// 中文角色名命中判定。
///
/// 旧实现是裸子串包含（`combined_raw.contains(&compact_zh)`），会把「光」「空」「春」
/// 这类单字名命中到任意含该字的目录名或文件名（例如父目录 `16-逢魔微光`），
/// 从而把场景图/主题图错误归属到角色名下。改为：
///   1) 中文名去除空格后至少 2 个字符（单字名不参与中文名匹配）；
///   2) 命中处前后相邻字符不得为汉字（避免 `流星` 命中 `流星海滩`）。
/// 罗马名 slug 仍按原有的边界锚定规则匹配，不受影响。
fn zh_name_hit_bounded(compact_zh: &str, combined_raw: &str) -> bool {
    let needle: Vec<char> = compact_zh.chars().collect();
    if needle.len() < 2 {
        return false;
    }
    let hay: Vec<char> = combined_raw.chars().collect();
    if needle.len() > hay.len() {
        return false;
    }
    for i in 0..=(hay.len() - needle.len()) {
        if hay[i..i + needle.len()] != needle[..] {
            continue;
        }
        let prev_ok = i == 0 || !is_cjk_char(hay[i - 1]);
        let next_ok = i + needle.len() == hay.len() || !is_cjk_char(hay[i + needle.len()]);
        if prev_ok && next_ok {
            return true;
        }
    }
    false
}

fn detect_characters(path: &Path, char_lookup: &[(i64, String, String)]) -> Vec<i64> {
    let fname = path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let parent = path
        .parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let combined_raw = format!("{} {}", fname, parent);
    let combined_lower = combined_raw.to_ascii_lowercase();

    let mut matched = Vec::new();
    for (cid, slug, name_zh) in char_lookup {
        let compact_zh = name_zh.replace(' ', "");
        let pat = format!(r"(?:^|[-_\s/]){}(?:$|[-_\s/.])", regex::escape(slug));
        let slug_hit = Regex::new(&pat)
            .map(|re| re.is_match(&combined_lower))
            .unwrap_or(false);
        if slug_hit || zh_name_hit_bounded(&compact_zh, &combined_raw) {
            matched.push(*cid);
        }
    }
    matched
}

fn parse_roster_markdown(conn: &Connection) -> Result<usize> {
    let now = utc_now_iso();
    let mut synced = 0usize;

    if let Ok(text) = fs::read_to_string(roster_md()) {
        let header_re = Regex::new(r"^(\d+)\s*[·•]\s*([^（(]+?)[（(]([A-Za-z0-9_-]+)[）)]\s*[—–-]\s*(.+)$")?;
        let sections: Vec<&str> = text.split("\n## 主角 ").collect();
        for sec in sections.iter().skip(1) {
            let mut lines = sec.lines();
            let Some(first) = lines.next() else {
                continue;
            };
            let Some(caps) = header_re.captures(first.trim()) else {
                continue;
            };
            let code = caps[1].trim().to_string();
            let name_zh = caps[2].trim().to_string();
            let name_en = caps[3].trim().to_string();
            let archetype = caps[4].trim().to_string();
            let slug = name_en.to_ascii_lowercase();
            let body: String = lines.collect::<Vec<_>>().join("\n");

            let extract_field = |label: &str| -> String {
                let pat = format!(r"\*\*{}\*\*[：:]\s*(.+)", regex::escape(label));
                Regex::new(&pat)
                    .ok()
                    .and_then(|re| re.captures(&body))
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().trim().to_string())
                    .unwrap_or_default()
            };

            let visual_hooks = extract_field("视觉记忆点");
            let outfit = extract_field("常服穿搭");
            let scene_fit = extract_field("适配壁纸场景");

            let mut hexes: Vec<String> = Vec::new();
            for m in hex_re().find_iter(&body) {
                let h = m.as_str().to_ascii_uppercase();
                if !hexes.contains(&h) {
                    hexes.push(h);
                }
            }

            let existing: Option<(i64, String)> = conn
                .query_row(
                    "SELECT id, palette_json FROM characters WHERE slug = ?",
                    [&slug],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            if let Some((cid, old_pal_str)) = existing {
                let old_pal: Vec<String> = serde_json::from_str(&old_pal_str).unwrap_or_default();
                let merged = if hexes.is_empty() { old_pal } else { hexes };
                conn.execute(
                    "UPDATE characters SET code=?1, name_zh=?2, name_en=?3, archetype=?4, visual_hooks=?5, outfit=?6, scene_fit=?7, palette_json=?8, updated_at=?9 WHERE id=?10",
                    params![
                        code,
                        name_zh,
                        name_en,
                        archetype,
                        visual_hooks,
                        outfit,
                        scene_fit,
                        serde_json::to_string(&merged)?,
                        now,
                        cid
                    ],
                )?;
            } else {
                conn.execute(
                    "INSERT INTO characters (code, slug, name_zh, name_en, archetype, visual_hooks, outfit, scene_fit, palette_json, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                    params![
                        code,
                        slug,
                        name_zh,
                        name_en,
                        archetype,
                        visual_hooks,
                        outfit,
                        scene_fit,
                        serde_json::to_string(&hexes)?,
                        now,
                        now
                    ],
                )?;
            }
            synced += 1;
        }
    }

    if let Ok(text) = fs::read_to_string(final_prompts_md()) {
        let neg_re = Regex::new(r"(?s)##\s*通用负向提示词.*?```text\s*(.*?)```")?;
        let global_neg = neg_re
            .captures(&text)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default();

        let slug_re = Regex::new(r"[（(]([A-Za-z]+)")?;
        let code_re = Regex::new(r"(?s)```text\s*(.*?)```")?;
        let split_re = Regex::new(r"(?m)^##\s+\d+\.\s+")?;

        for blk in split_re.split(&text).skip(1) {
            let first_line = blk.lines().next().unwrap_or("");
            let Some(sc) = slug_re.captures(first_line) else {
                continue;
            };
            let Some(pc) = code_re.captures(blk) else {
                continue;
            };
            let slug = sc[1].to_ascii_lowercase();
            let prompt_text = pc[1].trim().to_string();

            let existing: Option<(i64, String)> = conn
                .query_row(
                    "SELECT id, palette_json FROM characters WHERE slug = ?",
                    [&slug],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();
            if let Some((cid, old_pal_str)) = existing {
                let mut pal: Vec<String> = serde_json::from_str(&old_pal_str).unwrap_or_default();
                for m in hex_re().find_iter(&prompt_text) {
                    let h = m.as_str().to_ascii_uppercase();
                    if !pal.contains(&h) {
                        pal.push(h);
                    }
                }
                conn.execute(
                    "UPDATE characters SET baseline_prompt=?1, negative_prompt=?2, palette_json=?3, updated_at=?4 WHERE id=?5",
                    params![prompt_text, global_neg, serde_json::to_string(&pal)?, now, cid],
                )?;
            }
        }
    }

    Ok(synced)
}

fn ensure_default_scan_roots(conn: &Connection) -> Result<()> {
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM scan_roots", [], |r| r.get(0))?;
    if count > 0 {
        return Ok(());
    }
    for (path_str, label) in discover_default_scan_roots() {
        conn.execute(
            "INSERT OR IGNORE INTO scan_roots (path, label, enabled) VALUES (?1, ?2, 1)",
            params![path_str, label],
        )?;
    }
    Ok(())
}

struct ScannedFileWork {
    path: PathBuf,
    digest: String,
    media_kind: String,
    width: u32,
    height: u32,
    colors: Vec<String>,
    thumb_rel: String,
    file_size: i64,
    mtime_secs: i64,
    mtime_iso: String,
    sidecar: Option<SidecarData>,
}

fn try_extract_video_thumb(path: &Path, digest: &str) -> Option<String> {
    let thumb_name = format!("{}.webp", &digest[..16]);
    let thumb_path = thumb_dir().join(&thumb_name);
    if thumb_path.exists() {
        return Some(thumb_name);
    }
    let out = std::process::Command::new("ffmpeg")
        .args([
            "-y",
            "-ss",
            "00:00:00.5",
            "-i",
            &path.to_string_lossy(),
            "-vframes",
            "1",
            "-vf",
            "scale=520:-1",
            &thumb_path.to_string_lossy(),
        ])
        .output()
        .ok()?;
    if out.status.success() && thumb_path.exists() {
        Some(thumb_name)
    } else {
        None
    }
}

pub fn run_scan(only_root_id: Option<i64>) -> Result<ScanStats> {
    let t0 = Instant::now();
    init_db()?;
    let now = utc_now_iso();

    let mut conn = open_conn()?;
    ensure_default_scan_roots(&conn)?;
    let characters_synced = parse_roster_markdown(&conn)?;

    // v1.10：每个扫描根带自己的「是否穿透子文件夹」开关
    let roots: Vec<(i64, String, bool)> = if let Some(rid) = only_root_id {
        let mut s =
            conn.prepare("SELECT id, path, recursive FROM scan_roots WHERE id = ?1 AND enabled = 1")?;
        let x = s
            .query_map([rid], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0))
            })?
            .filter_map(|x| x.ok())
            .collect();
        x
    } else {
        let mut s =
            conn.prepare("SELECT id, path, recursive FROM scan_roots WHERE enabled = 1 ORDER BY id")?;
        let x = s
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0))
            })?
            .filter_map(|x| x.ok())
            .collect();
        x
    };

    let known_digests: HashSet<String> = {
        let mut s = conn.prepare("SELECT sha256 FROM assets")?;
        let x = s
            .query_map([], |r| r.get::<_, String>(0))?
            .filter_map(|x| x.ok())
            .collect();
        x
    };

    // Fast-skip cache: (file_path -> (mtime_secs, file_size)) for zero-hash incremental scans
    let known_file_stats: HashMap<String, (i64, i64)> = {
        let mut s = conn.prepare(
            "SELECT aa.file_path, aa.mtime_secs, aa.file_size FROM asset_aliases aa JOIN assets a ON a.id = aa.asset_id WHERE aa.exists_on_disk = 1 AND a.is_removed = 0 AND aa.mtime_secs > 0",
        )?;
        let x = s
            .query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))))?
            .filter_map(|x| x.ok())
            .collect();
        x
    };

    // Collect all candidate files (media + indexable documents).
    // Documents additionally pass the sidecar filter: a document whose stem matches a media file
    // (same directory = v1 sibling sidecar, same scan root = v2 cross-directory sidecar) is that
    // media's prompt/notes attachment and is not indexed as an independent asset.
    let mut candidate_files: Vec<PathBuf> = Vec::new();
    let mut excluded_sidecar_documents: usize = 0;
    for (_, root_str, recursive) in &roots {
        let root_path = Path::new(root_str);
        if !root_path.exists() {
            continue;
        }
        let mut root_media_stems: HashSet<String> = HashSet::new();
        let mut dir_media_stems: HashMap<PathBuf, HashSet<String>> = HashMap::new();
        let mut root_documents: Vec<(PathBuf, String)> = Vec::new();
        let mut root_media_files: Vec<PathBuf> = Vec::new();

        // v1.10：不穿透子文件夹时只看本层（max_depth 1 = 根目录 + 直接子项）。
        let walker = WalkDir::new(root_path);
        let walker = if *recursive { walker } else { walker.max_depth(1) };
        for entry in walker
            .into_iter()
            .filter_entry(|entry| {
                if entry.depth() == 0 || !entry.file_type().is_dir() {
                    return true;
                }
                let name = entry.file_name().to_string_lossy();
                !name.starts_with('.') && name != "99_待删除" && name != ".studio-trash" && name != "__pycache__"
            })
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if fname.starts_with("._") || fname.starts_with('.') {
                continue;
            }
            if !is_supported_media_ext(p) {
                continue;
            }
            let stem = p
                .file_stem()
                .map(|s| normalize_doc_stem(&s.to_string_lossy()))
                .unwrap_or_default();
            if is_indexable_document_ext(p) {
                root_documents.push((p.to_path_buf(), stem));
            } else {
                root_media_stems.insert(stem.clone());
                dir_media_stems
                    .entry(p.parent().map(|d| d.to_path_buf()).unwrap_or_default())
                    .or_default()
                    .insert(stem);
                root_media_files.push(p.to_path_buf());
            }
        }

        candidate_files.extend(root_media_files);
        for (doc_path, doc_stem) in root_documents {
            if is_media_sidecar_document(
                &doc_path,
                &doc_stem,
                &root_media_stems,
                &dir_media_stems,
            ) {
                excluded_sidecar_documents += 1;
                continue;
            }
            candidate_files.push(doc_path);
        }
    }
    candidate_files.sort();
    candidate_files.dedup();
    let scanned_files = candidate_files.len();

    // Parallel Rayon pass: fast-skip unchanged (mtime+size), else SHA-256 + thumb + palette + sidecar
    let skipped_unchanged = std::sync::atomic::AtomicUsize::new(0);
    let work_results: Vec<ScannedFileWork> = candidate_files
        .par_iter()
        .filter_map(|p| {
            let meta = fs::metadata(p).ok()?;
            let file_size = meta.len() as i64;
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|st| st.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let p_str = p.to_string_lossy().to_string();
            if let Some(&(km, ks)) = known_file_stats.get(&p_str) {
                if km == mtime_secs && ks == file_size {
                    skipped_unchanged.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    return None;
                }
            }

            let digest = sha256_file(p).ok()?;
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            let media_kind = classify_media_kind(&ext).to_string();
            let need_meta = !known_digests.contains(&digest);
            let (width, height, colors, thumb_rel) = if media_kind == "image" {
                ensure_thumb_and_meta(p, &digest, need_meta).ok()?
            } else if media_kind == "video" {
                let t = if need_meta { try_extract_video_thumb(p, &digest).unwrap_or_default() } else { String::new() };
                (0, 0, vec![], t)
            } else {
                (0, 0, vec![], String::new())
            };
            let mtime_iso = meta
                .modified()
                .ok()
                .map(|st| {
                    let dt: DateTime<Utc> = st.into();
                    dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
                })
                .unwrap_or_else(utc_now_iso);
            // 文档不读 sidecar：`<stem>.txt` 对 `foo.txt` 会指回自身，
            // 会把文档正文误当成媒体的提示词导入。
            let sidecar = if media_kind == "document" {
                None
            } else {
                read_sidecar(p)
            };
            Some(ScannedFileWork {
                path: p.clone(),
                digest,
                media_kind,
                width,
                height,
                colors,
                thumb_rel,
                file_size,
                mtime_secs,
                mtime_iso,
                sidecar,
            })
        })
        .collect();
    let skipped_count = skipped_unchanged.load(std::sync::atomic::Ordering::Relaxed);

    // Single fast SQLite transaction for all writes
    let mut new_assets = 0usize;
    let mut dedup_aliases = 0usize;
    let mut prompts_imported = 0usize;
    let mut lineage_edges_created = 0usize;

    let char_lookup: Vec<(i64, String, String)> = {
        let mut s = conn.prepare("SELECT id, slug, name_zh FROM characters ORDER BY code, id")?;
        let x = s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|x| x.ok())
            .collect();
        x
    };
    let id_to_slug: HashMap<i64, String> = char_lookup
        .iter()
        .map(|(id, slug, _)| (*id, slug.clone()))
        .collect();

    let mut path_to_asset_id: HashMap<String, i64> = {
        let mut s = conn.prepare("SELECT file_path, asset_id FROM asset_aliases")?;
        let x = s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|x| x.ok())
            .collect();
        x
    };

    let tx = conn.transaction()?;
    let mut pending_sidecars: Vec<(i64, SidecarData)> = Vec::new();
    let mut manifest_cache: HashMap<PathBuf, HashMap<String, ManifestEntry>> = HashMap::new();
    let work_results_was_empty = work_results.is_empty();

    for item in work_results {
        let file_str = item.path.to_string_lossy().to_string();
        let filename = item
            .path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let folder_name = item
            .path
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let is_archive: i64 =
            if file_str.contains(ARCHIVE_DIR_NAME) || file_str.contains(COLLECTION_DIR_NAME) {
                1
            } else {
                0
            };
        let is_final_hint = file_str.contains("01-精选定稿")
            || file_str.contains(COLLECTION_DIR_NAME)
            || filename.to_ascii_lowercase().contains("final");

        // 文档不做角色识别，避免把说明性文件误挂到角色/定妆关系上
        let matched_cids = if item.media_kind == "document" {
            Vec::new()
        } else {
            detect_characters(&item.path, &char_lookup)
        };
        let matched_slugs: Vec<String> = matched_cids
            .iter()
            .filter_map(|cid| id_to_slug.get(cid).cloned())
            .collect();

        let existing: Option<(i64, String, i64)> = tx
            .query_row(
                "SELECT id, status, manual_locked FROM assets WHERE sha256 = ?1",
                [&item.digest],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .ok();

        let asset_id = if let Some((aid, status, locked)) = existing {
            tx.execute(
                "INSERT INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at, mtime_secs, file_size) VALUES (?1,?2,?3,?4,1,?5,?6,?7) ON CONFLICT(file_path) DO UPDATE SET asset_id=excluded.asset_id, exists_on_disk=1, mtime_secs=excluded.mtime_secs, file_size=excluded.file_size",
                params![aid, file_str, folder_name, is_archive, now, item.mtime_secs, item.file_size],
            )?;
            tx.execute(
                "UPDATE asset_aliases SET exists_on_disk = 1 WHERE file_path = ?1",
                [&file_str],
            )?;
            // v1.14：文件又出现在磁盘上了 → 这份素材重新「在盘上」，恢复显示。
            tx.execute("UPDATE assets SET on_disk = 1 WHERE id = ?1", [aid])?;
            if is_final_hint && locked == 0 && status != "final" && status != "rejected" {
                tx.execute(
                    "UPDATE assets SET status = 'final', updated_at = ?1 WHERE id = ?2",
                    params![now, aid],
                )?;
            }
            if file_str.contains("01-精选定稿") && locked == 0 {
                tx.execute(
                    "UPDATE assets SET primary_path = ?1, filename = ?2, updated_at = ?3 WHERE id = ?4",
                    params![file_str, filename, now, aid],
                )?;
            }
            // 若该路径原本被另一条旧哈希记录当作主路径占用，且旧记录已无其他存活副本，则自动隐藏旧幽灵行
            tx.execute(
                r#"
                UPDATE assets
                SET on_disk = 0, updated_at = ?3
                WHERE primary_path = ?1
                  AND id != ?2
                  AND on_disk = 1
                  AND NOT EXISTS (
                      SELECT 1 FROM asset_aliases aa
                      WHERE aa.asset_id = assets.id
                        AND aa.exists_on_disk = 1
                        AND aa.file_path != ?1
                  )
                "#,
                params![file_str, aid, now],
            )?;
            dedup_aliases += 1;
            aid
        } else {
            // 原地覆写检测：若库中已有相同 primary_path 的存活资产（新 sha256 不存在），
            // 检查该旧资产是否还有其他存活副本路径：
            // - 若无其他存活副本：直接原地 UPDATE 保留原 asset_id、角色关联、标签、评分与谱系，杜绝重复幽灵卡片；
            // - 若仍有其他存活副本：把旧资产的 primary_path 切到其存活副本路径，再为当前路径新插一条记录。
            let same_path_old: Option<i64> = tx
                .query_row(
                    "SELECT id FROM assets WHERE primary_path = ?1 AND is_removed = 0 ORDER BY on_disk DESC, id DESC LIMIT 1",
                    [&file_str],
                    |r| r.get(0),
                )
                .ok();

            let mut updated_in_place_id: Option<i64> = None;
            if let Some(old_id) = same_path_old {
                let other_alive_path: Option<String> = tx
                    .query_row(
                        "SELECT file_path FROM asset_aliases WHERE asset_id = ?1 AND exists_on_disk = 1 AND file_path != ?2 LIMIT 1",
                        params![old_id, file_str],
                        |r| r.get(0),
                    )
                    .ok();

                if let Some(alt_path) = other_alive_path {
                    let alt_name = Path::new(&alt_path)
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| filename.clone());
                    tx.execute(
                        "UPDATE assets SET primary_path = ?1, filename = ?2, updated_at = ?3 WHERE id = ?4",
                        params![alt_path, alt_name, now, old_id],
                    )?;
                } else {
                    let colors_json = serde_json::to_string(&item.colors)?;
                    tx.execute(
                        r#"
                        UPDATE assets
                        SET sha256 = ?1,
                            filename = ?2,
                            folder_name = ?3,
                            width = ?4,
                            height = ?5,
                            aspect_ratio = ?6,
                            file_size = ?7,
                            media_kind = ?8,
                            dominant_colors_json = ?9,
                            thumb_rel = ?10,
                            on_disk = 1,
                            updated_at = ?11
                        WHERE id = ?12
                        "#,
                        params![
                            item.digest,
                            filename,
                            folder_name,
                            item.width as i64,
                            item.height as i64,
                            aspect_ratio_label(item.width, item.height),
                            item.file_size,
                            item.media_kind,
                            colors_json,
                            item.thumb_rel,
                            now,
                            old_id
                        ],
                    )?;
                    let _ = index_asset_color_buckets(&tx, old_id, &item.colors);
                    tx.execute(
                        "INSERT INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at, mtime_secs, file_size) VALUES (?1,?2,?3,?4,1,?5,?6,?7) ON CONFLICT(file_path) DO UPDATE SET asset_id=excluded.asset_id, exists_on_disk=1, mtime_secs=excluded.mtime_secs, file_size=excluded.file_size",
                        params![old_id, file_str, folder_name, is_archive, now, item.mtime_secs, item.file_size],
                    )?;
                    // 若历史上已经积累了更早的同路径幽灵行且无其他存活副本，一并隐藏
                    tx.execute(
                        r#"
                        UPDATE assets
                        SET on_disk = 0, updated_at = ?3
                        WHERE primary_path = ?1
                          AND id != ?2
                          AND on_disk = 1
                          AND NOT EXISTS (
                              SELECT 1 FROM asset_aliases aa
                              WHERE aa.asset_id = assets.id
                                AND aa.exists_on_disk = 1
                                AND aa.file_path != ?1
                          )
                        "#,
                        params![file_str, old_id, now],
                    )?;
                    updated_in_place_id = Some(old_id);
                }
            }

            if let Some(aid) = updated_in_place_id {
                aid
            } else {
                let asset_type = infer_asset_type(&item.path);
                let style_line = infer_style_line(&item.path);
                let engine = infer_engine(&item.path);
                // 文档不进版本栈：stack_key 留空，避免与同名媒体串成版本链
                let (stack_key, version_num) = if item.media_kind == "document" {
                    (String::new(), 1)
                } else {
                    infer_version_and_stack(&item.path, &asset_type, &matched_slugs)
                };
                let status = if is_final_hint { "final" } else { "draft" };
                let colors_json = serde_json::to_string(&item.colors)?;

                tx.execute(
                    r#"
                    INSERT INTO assets (
                        sha256, primary_path, filename, folder_name, width, height, aspect_ratio,
                        file_size, media_kind, asset_type, style_line, engine, status, rating, stack_key,
                        version_num, dominant_colors_json, thumb_rel, created_at, updated_at
                    ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,0,?14,?15,?16,?17,?18,?19)
                    "#,
                    params![
                        item.digest,
                        file_str,
                        filename,
                        folder_name,
                        item.width as i64,
                        item.height as i64,
                        aspect_ratio_label(item.width, item.height),
                        item.file_size,
                        item.media_kind,
                        asset_type,
                        style_line,
                        engine,
                        status,
                        stack_key,
                        version_num,
                        colors_json,
                        item.thumb_rel,
                        item.mtime_iso,
                        now
                    ],
                )?;
                let aid = tx.last_insert_rowid();
                let _ = index_asset_color_buckets(&tx, aid, &item.colors);
                tx.execute(
                    "INSERT INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at, mtime_secs, file_size) VALUES (?1,?2,?3,?4,1,?5,?6,?7) ON CONFLICT(file_path) DO UPDATE SET asset_id=excluded.asset_id, exists_on_disk=1, mtime_secs=excluded.mtime_secs, file_size=excluded.file_size",
                    params![aid, file_str, folder_name, is_archive, now, item.mtime_secs, item.file_size],
                )?;
                new_assets += 1;
                aid
            }
        };

        path_to_asset_id.insert(file_str, asset_id);

        for cid in matched_cids {
            tx.execute(
                "INSERT OR IGNORE INTO asset_characters (asset_id, character_id) VALUES (?1, ?2)",
                params![asset_id, cid],
            )?;
        }

        // Bidirectional `.studio-index.md` manifest import (restores rating/status/tags/note without modifying original files)
        if let Some(parent_dir) = item.path.parent() {
            let m_map = manifest_cache
                .entry(parent_dir.to_path_buf())
                .or_insert_with(|| parse_directory_manifest(parent_dir));
            if let Some(me) = m_map.get(&filename) {
                if me.rating > 0 {
                    tx.execute(
                        "UPDATE assets SET rating = CASE WHEN rating = 0 THEN ?1 ELSE rating END WHERE id = ?2",
                        params![me.rating, asset_id],
                    )?;
                }
                // v1.8：清单导入接受 rejected（废弃）状态，便于把「废弃」标记随清单往返。
                if !me.status.is_empty() && matches!(me.status.as_str(), "final" | "candidate" | "draft" | "rejected") {
                    tx.execute(
                        "UPDATE assets SET status = ?1 WHERE id = ?2 AND manual_locked = 0",
                        params![me.status, asset_id],
                    )?;
                }
                if !me.note.is_empty() {
                    tx.execute(
                        "UPDATE assets SET iteration_note = CASE WHEN iteration_note = '' THEN ?1 ELSE iteration_note END WHERE id = ?2",
                        params![me.note, asset_id],
                    )?;
                }
                for tn in &me.tags {
                    tx.execute(
                        "INSERT OR IGNORE INTO tags (name, color, group_name, created_at) VALUES (?1, '#67E8F9', '清单导入', ?2)",
                        params![tn, now],
                    )?;
                    if let Ok(tid) = tx.query_row::<i64, _, _>("SELECT id FROM tags WHERE name = ?1", [tn], |r| r.get(0)) {
                        tx.execute(
                            "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                            params![asset_id, tid],
                        )?;
                    }
                }
            }
        }

        if let Some(sc) = item.sidecar {
            if !sc.prompt.is_empty() && !sc.source_doc.is_empty() {
                let exists: bool = tx
                    .query_row(
                        "SELECT 1 FROM prompt_records WHERE asset_id = ?1 AND source_doc = ?2",
                        params![asset_id, sc.source_doc],
                        |_| Ok(true),
                    )
                    .unwrap_or(false);
                if !exists {
                    tx.execute(
                        "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, seed, params_json, source_doc, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                        params![
                            asset_id,
                            sc.prompt,
                            sc.negative_prompt,
                            sc.model,
                            sc.seed,
                            sc.raw_json,
                            sc.source_doc,
                            now
                        ],
                    )?;
                    prompts_imported += 1;
                }
            }
            if !sc.parent_path.is_empty() || !sc.ref_paths.is_empty() {
                pending_sidecars.push((asset_id, sc));
            }
        }
    }

    for (rid, _, _) in &roots {
        tx.execute(
            "UPDATE scan_roots SET last_scanned_at = ?1 WHERE id = ?2",
            params![now, rid],
        )?;
    }

    // Bind canonical sheet for each character + baseline prompt
    let final_p_src = final_prompts_md().to_string_lossy().to_string();
    for (cid, _, _) in &char_lookup {
        let best: Option<(i64, String)> = tx
            .query_row(
                r#"
                SELECT a.id, a.dominant_colors_json
                FROM assets a
                JOIN asset_characters ac ON ac.asset_id = a.id
                WHERE ac.character_id = ?1 AND a.asset_type = 'sheet' AND a.is_removed = 0 AND a.on_disk = 1
                ORDER BY (a.status = 'final') DESC, a.version_num DESC, a.updated_at DESC
                LIMIT 1
                "#,
                [cid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();

        if let Some((best_id, dom_colors)) = best {
            tx.execute(
                "UPDATE characters SET canonical_asset_id = ?1 WHERE id = ?2",
                params![best_id, cid],
            )?;
            let cinfo: Option<(String, String, String)> = tx
                .query_row(
                    "SELECT baseline_prompt, negative_prompt, palette_json FROM characters WHERE id = ?1",
                    [cid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .ok();
            if let Some((bp, np, pal_str)) = cinfo {
                let pal: Vec<String> = serde_json::from_str(&pal_str).unwrap_or_default();
                if pal.is_empty() {
                    tx.execute(
                        "UPDATE characters SET palette_json = ?1 WHERE id = ?2",
                        params![dom_colors, cid],
                    )?;
                }
                if !bp.is_empty() {
                    let exists: bool = tx
                        .query_row(
                            "SELECT 1 FROM prompt_records WHERE asset_id = ?1 AND source_doc = ?2",
                            params![best_id, final_p_src],
                            |_| Ok(true),
                        )
                        .unwrap_or(false);
                    if !exists {
                        tx.execute(
                            "INSERT INTO prompt_records (asset_id, prompt_text, negative_prompt, model_name, source_doc, created_at) VALUES (?1,?2,?3,'codex-image-gen',?4,?5)",
                            params![best_id, bp, np, final_p_src, now],
                        )?;
                        prompts_imported += 1;
                    }
                }
            }
        }
    }

    // Apply explicit sidecar lineage links
    for (child_id, sc) in pending_sidecars {
        if !sc.parent_path.is_empty() {
            if let Some(&pid) = path_to_asset_id.get(&sc.parent_path) {
                if pid != child_id {
                    lineage_edges_created += tx.execute(
                        "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,'evolved_from',?3,?4)",
                        params![pid, child_id, sc.note, now],
                    )?;
                }
            }
        }
        for ref_p in sc.ref_paths {
            if let Some(&pid) = path_to_asset_id.get(&ref_p) {
                if pid != child_id {
                    lineage_edges_created += tx.execute(
                        "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,'ref_character','参考图',?3)",
                        params![pid, child_id, now],
                    )?;
                }
            }
        }
    }

    // Auto-infer version evolution edges within each stack_key
    let stacks: Vec<String> = {
        let mut s = tx.prepare(
            "SELECT stack_key FROM assets WHERE stack_key != '' AND is_removed = 0 GROUP BY stack_key HAVING COUNT(*) > 1",
        )?;
        let x = s.query_map([], |r| r.get(0))?.filter_map(|x| x.ok()).collect();
        x
    };
    for sk in stacks {
        let items: Vec<(i64, i64)> = {
            let mut s = tx.prepare(
                "SELECT id, version_num FROM assets WHERE stack_key = ?1 AND is_removed = 0 ORDER BY version_num ASC, created_at ASC, id ASC",
            )?;
            let x = s
                .query_map([&sk], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(|x| x.ok())
                .collect();
            x
        };
        for pair in items.windows(2) {
            let (p_id, p_v) = pair[0];
            let (c_id, c_v) = pair[1];
            if p_id != c_id {
                lineage_edges_created += tx.execute(
                    "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,'evolved_from',?3,?4)",
                    params![p_id, c_id, format!("V{} → V{}", p_v, c_v), now],
                )?;
            }
        }
    }

    // Auto-infer canonical sheet -> scene/pilot root asset
    let char_sheets: Vec<(i64, i64)> = {
        let mut s = tx.prepare(
            "SELECT id, canonical_asset_id FROM characters WHERE canonical_asset_id IS NOT NULL",
        )?;
        let x = s
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|x| x.ok())
            .collect();
        x
    };
    for (cid, sheet_id) in char_sheets {
        let derived: Vec<(i64, String, i64)> = {
            let mut s = tx.prepare(
                r#"
                SELECT a.id, a.stack_key, a.version_num
                FROM assets a
                JOIN asset_characters ac ON ac.asset_id = a.id
                WHERE ac.character_id = ?1 AND a.asset_type IN ('wallpaper', 'pilot') AND a.is_removed = 0
                "#,
            )?;
            let x = s
                .query_map([cid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .filter_map(|x| x.ok())
                .collect();
            x
        };
        let mut by_stack: HashMap<String, Vec<(i64, i64)>> = HashMap::new();
        for (aid, sk, vnum) in derived {
            let k = if sk.is_empty() {
                format!("single:{}", aid)
            } else {
                sk
            };
            by_stack.entry(k).or_default().push((aid, vnum));
        }
        for mut grp in by_stack.into_values() {
            grp.sort_by_key(|(id, v)| (*v, *id));
            if let Some(&(root_id, _)) = grp.first() {
                if root_id != sheet_id {
                    lineage_edges_created += tx.execute(
                        "INSERT OR IGNORE INTO lineage_edges (parent_asset_id, child_asset_id, relation_type, note, created_at) VALUES (?1,?2,'ref_character','主角定妆参考',?3)",
                        params![sheet_id, root_id, now],
                    )?;
                }
            }
        }
    }

    if !work_results_was_empty || new_assets > 0 || prompts_imported > 0 || lineage_edges_created > 0 {
        rebuild_fts(&tx)?;
    }
    tx.commit()?;

    Ok(ScanStats {
        scanned_files,
        new_assets,
        dedup_aliases: dedup_aliases + skipped_count,
        prompts_imported,
        lineage_edges_created,
        characters_synced,
        excluded_sidecar_documents,
        elapsed_ms: t0.elapsed().as_millis(),
    })
}

/// Non-intrusively register a single browsed file (image or any media) into SQLite so Bridge Explorer
/// can attach tags, ratings, notes, or stage-delete it without scanning an entire drive.
pub fn ensure_single_file_indexed(path: &Path) -> Result<i64> {
    init_db()?;
    let canon = canonicalize_clean(path)?;
    let file_str = canon.to_string_lossy().to_string();
    let conn = open_conn()?;

    if let Ok(aid) = conn.query_row::<i64, _, _>(
        "SELECT aa.asset_id FROM asset_aliases aa JOIN assets a ON a.id = aa.asset_id WHERE aa.file_path = ?1",
        [&file_str],
        |r| r.get(0),
    ) {
        conn.execute("UPDATE assets SET is_removed = 0, on_disk = 1 WHERE id = ?1", [aid])?;
        conn.execute("UPDATE asset_aliases SET exists_on_disk = 1 WHERE file_path = ?1", [&file_str])?;
        return Ok(aid);
    }

    let digest = sha256_file(&canon)?;
    let now = utc_now_iso();
    let filename = canon
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let folder_name = canon
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    if let Ok(aid) = conn.query_row::<i64, _, _>(
        "SELECT id FROM assets WHERE sha256 = ?1",
        [&digest],
        |r| r.get(0),
    ) {
        conn.execute(
            "INSERT OR IGNORE INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at) VALUES (?1,?2,?3,0,1,?4)",
            params![aid, file_str, folder_name, now],
        )?;
        conn.execute("UPDATE assets SET is_removed = 0, on_disk = 1 WHERE id = ?1", [aid])?;
        return Ok(aid);
    }

    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mkind = classify_media_kind(&ext);
    let (w, h, colors, thumb_rel) = if mkind == "image" {
        ensure_thumb_and_meta(&canon, &digest, true).unwrap_or((0, 0, vec![], String::new()))
    } else {
        (0, 0, vec![], String::new())
    };
    let meta = fs::metadata(&canon)?;
    let mtime_iso = meta
        .modified()
        .ok()
        .map(|st| {
            let dt: DateTime<Utc> = st.into();
            dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
        })
        .unwrap_or_else(utc_now_iso);

    conn.execute(
        r#"
        INSERT INTO assets (
            sha256, primary_path, filename, folder_name, width, height, aspect_ratio,
            file_size, media_kind, asset_type, style_line, engine, status, rating, stack_key,
            version_num, dominant_colors_json, thumb_rel, created_at, updated_at
        ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'general','local','draft',0,'',1,?11,?12,?13,?14)
        "#,
        params![
            digest,
            file_str,
            filename,
            folder_name,
            w as i64,
            h as i64,
            aspect_ratio_label(w, h),
            meta.len() as i64,
            mkind,
            if mkind == "image" { infer_asset_type(&canon) } else { mkind.to_string() },
            serde_json::to_string(&colors)?,
            thumb_rel,
            mtime_iso,
            now
        ],
    )?;
    let aid = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO asset_aliases (asset_id, file_path, folder_name, is_archived_copy, exists_on_disk, discovered_at) VALUES (?1,?2,?3,0,1,?4) ON CONFLICT(file_path) DO UPDATE SET asset_id=excluded.asset_id, exists_on_disk=1",
        params![aid, file_str, folder_name, now],
    )?;
    rebuild_fts(&conn)?;
    Ok(aid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(path: &str, lookup: &[(i64, String, String)]) -> Vec<i64> {
        detect_characters(Path::new(path), lookup)
    }

    /// 中文名单字名不得命中（避免 `16-逢魔微光` 之类父目录把场景图绑到角色「光」）。
    #[test]
    fn test_zh_single_char_name_does_not_match() {
        let lookup = vec![
            (1i64, "hikari".to_string(), "光".to_string()),
            (2i64, "sora".to_string(), "空".to_string()),
        ];
        assert!(ids("/x/16-逢魔微光/SC-43-twilight-seawall-first-lamp.png", &lookup).is_empty());
        assert!(ids(
            "/x/2026-12-02-流萤低调聚光丰润定稿-codex/02-流萤-浅水镜面斜光独舞.png",
            &lookup
        )
        .is_empty());
    }

    /// 中文名需成词（至少 2 字）且左右不得紧邻其它汉字。
    #[test]
    fn test_zh_name_requires_cjk_boundary() {
        let lookup = vec![(1i64, "ryusei".to_string(), "流星".to_string())];
        // 「流星海滩」是场景名，不应命中角色「流星」
        assert!(ids(
            "/x/日漫二次元二十连-收官百图-2026-12-03/18-流星海滩-赤足踏浪少女.png",
            &lookup
        )
        .is_empty());
        // 独立的「流星」应命中
        assert_eq!(
            ids("/x/批次/01-流星-星空.png", &lookup),
            vec![1i64]
        );
    }

    /// 多字中文名的正常命中不受影响（角色编号-名字-场景 的既有命名）。
    #[test]
    fn test_zh_name_still_matches() {
        let lookup = vec![(1i64, "nagi".to_string(), "苍井 凪".to_string())];
        assert_eq!(
            ids("/x/2026-11-30-场景版v2-AB-Krea2/01-苍井凪-02-天台举相机.png", &lookup),
            vec![1i64]
        );
    }

    /// 罗马名 slug 仍按边界锚定匹配（NN-slug.png 立绘）。
    #[test]
    fn test_slug_still_matches() {
        let lookup = vec![(1i64, "hayato".to_string(), "林 阳向".to_string())];
        assert_eq!(ids("/x/01-萌系主角定妆表/48-hayato.png", &lookup), vec![1i64]);
        // 子串不匹配：chinatown 不应命中 hina
        assert!(ids("/x/scene-chinatown.png", &lookup).is_empty());
    }
}
