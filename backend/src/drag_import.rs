//! 拖放导入（v1.6）：把从访达拖进来的文件 / 文件夹登记进素材库。
//!
//! 设计约束：
//!   - 只接受素材库白名单扩展名（`config::is_supported_media_ext`），其余记为「跳过」并写明原因；
//!   - 文件夹递归有深度上限与数量上限，且不跟随符号链接（软链环路不会无限递归）；
//!   - 不新增扫描根、不触发全盘扫描，只做单文件登记（`scanner::ensure_single_file_indexed`）；
//!   - 已被移除的同名资产会被重新激活，统计里单列「恢复」，不与「新入库」混在一起；
//!   - `plan_drop` 是纯文件系统逻辑（不碰数据库），可以单测。

use anyhow::Result;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::config::is_supported_media_ext;
use crate::db::open_conn;
use crate::path_utils::canonicalize_clean;
use crate::scanner::ensure_single_file_indexed;

/// 单次拖放允许的最大目录深度（拖进来的顶层目录算第 0 层）。
pub const MAX_FOLDER_DEPTH: usize = 8;
/// 单次拖放允许导入的最大文件数。
pub const MAX_FILES_PER_DROP: usize = 1000;

/// 计划阶段识别出的一个待处理文件。
#[derive(Debug, Clone)]
pub struct PlannedFile {
    pub path: PathBuf,
    /// 是否在素材库白名单内。
    pub supported: bool,
    /// 不支持时的说明（supported 为 true 时为空）。
    pub skip_reason: String,
}

/// 计划阶段直接跳过的路径（不存在、不可访问等）。
#[derive(Debug, Clone)]
pub struct PlannedSkip {
    pub path: String,
    pub reason: String,
}

/// 拖放的展开结果：把「收到的路径」展开成「待处理的文件清单」。
#[derive(Debug, Clone, Default)]
pub struct DropPlan {
    /// 收到的顶层路径数。
    pub received: usize,
    /// 展开后实际考察的文件数（去重后）。
    pub considered: usize,
    pub files: Vec<PlannedFile>,
    pub skips: Vec<PlannedSkip>,
    /// 是否因为超出单次上限而截断。
    pub truncated: bool,
}

/// 单个文件的导入结果。
#[derive(Debug, Clone, Serialize)]
pub struct ImportItem {
    pub path: String,
    pub filename: String,
    /// new | existing | revived | skipped | error
    pub status: String,
    pub asset_id: Option<i64>,
    pub reason: String,
    /// 该文件内容与库中已有资产相同（只是多了一个路径别名）。
    pub content_duplicate: bool,
}

/// 一次拖放导入的汇总。
#[derive(Debug, Clone, Serialize)]
pub struct ImportSummary {
    pub ok: bool,
    pub received: usize,
    pub considered: usize,
    pub new: usize,
    pub existing: usize,
    pub revived: usize,
    pub skipped: usize,
    pub errors: usize,
    pub truncated: bool,
    pub items: Vec<ImportItem>,
}

/// 把拖进来的路径展开成文件清单（纯文件系统逻辑，不访问数据库）。
pub fn plan_drop(raw_paths: &[String]) -> DropPlan {
    let mut plan = DropPlan::default();
    let mut seen: HashSet<String> = HashSet::new();

    for raw in raw_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        plan.received += 1;
        let p = Path::new(trimmed);

        let md = match fs::symlink_metadata(p) {
            Ok(m) => m,
            Err(e) => {
                plan.skips.push(PlannedSkip {
                    path: trimmed.to_string(),
                    reason: format!("无法访问该路径：{e}"),
                });
                continue;
            }
        };
        let ft = md.file_type();
        let is_dir = if ft.is_symlink() {
            // 顶层软链：解析到真实目标后再判断是文件还是目录
            fs::metadata(p).map(|m| m.is_dir()).unwrap_or(false)
        } else {
            ft.is_dir()
        };

        if is_dir {
            let mut collected: Vec<PathBuf> = Vec::new();
            let mut truncated = false;
            collect_dir_files(p, 0, &mut collected, &mut truncated);
            if truncated {
                plan.truncated = true;
            }
            for f in collected {
                if !seen.insert(f.to_string_lossy().to_string()) {
                    continue;
                }
                plan.considered += 1;
                plan.files.push(make_planned(f));
            }
        } else {
            // 顶层是普通文件，或是失效软链
            let target = if ft.is_symlink() {
                match canonicalize_clean(p) {
                    Ok(c) => c,
                    Err(_) => {
                        plan.skips.push(PlannedSkip {
                            path: trimmed.to_string(),
                            reason: "软链目标不存在".to_string(),
                        });
                        continue;
                    }
                }
            } else {
                p.to_path_buf()
            };
            if !seen.insert(target.to_string_lossy().to_string()) {
                continue;
            }
            plan.considered += 1;
            plan.files.push(make_planned(target));
        }
    }

    plan
}

/// 登记拖进来的文件 / 文件夹到素材库。
pub fn import_paths(raw_paths: &[String]) -> Result<ImportSummary> {
    let plan = plan_drop(raw_paths);
    let mut items: Vec<ImportItem> = Vec::new();
    let mut new = 0usize;
    let mut existing = 0usize;
    let mut revived = 0usize;
    let mut skipped = 0usize;
    let mut errors = 0usize;

    for ps in &plan.skips {
        skipped += 1;
        items.push(ImportItem {
            path: ps.path.clone(),
            filename: file_name_of(&ps.path),
            status: "skipped".to_string(),
            asset_id: None,
            reason: ps.reason.clone(),
            content_duplicate: false,
        });
    }

    for pf in &plan.files {
        if !pf.supported {
            skipped += 1;
            let p = pf.path.to_string_lossy().to_string();
            items.push(ImportItem {
                path: p.clone(),
                filename: file_name_of(&p),
                status: "skipped".to_string(),
                asset_id: None,
                reason: pf.skip_reason.clone(),
                content_duplicate: false,
            });
            continue;
        }
        let item = import_one(&pf.path);
        match item.status.as_str() {
            "new" => new += 1,
            "existing" => existing += 1,
            "revived" => revived += 1,
            "skipped" => skipped += 1,
            _ => errors += 1,
        }
        items.push(item);
    }

    Ok(ImportSummary {
        ok: errors == 0,
        received: plan.received,
        considered: plan.considered,
        new,
        existing,
        revived,
        skipped,
        errors,
        truncated: plan.truncated,
        items,
    })
}

fn make_planned(path: PathBuf) -> PlannedFile {
    let supported = is_supported_media_ext(&path);
    let skip_reason = if supported {
        String::new()
    } else {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        let shown = if ext.is_empty() {
            "无扩展名".to_string()
        } else {
            format!(".{ext}")
        };
        format!("不在素材库白名单内（{shown}），已跳过")
    };
    PlannedFile {
        path,
        supported,
        skip_reason,
    }
}

/// 递归收集目录下的普通文件；不跟随符号链接。
fn collect_dir_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>, truncated: &mut bool) {
    if depth > MAX_FOLDER_DEPTH {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for path in paths {
        if out.len() >= MAX_FILES_PER_DROP {
            *truncated = true;
            return;
        }
        let md = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let ft = md.file_type();
        if ft.is_symlink() {
            // 不跟随软链：既避免环路无限递归，也避免把库外的别名重复登记
            continue;
        }
        if ft.is_dir() {
            collect_dir_files(&path, depth + 1, out, truncated);
        } else if ft.is_file() {
            out.push(path);
        }
    }
}

fn import_one(path: &Path) -> ImportItem {
    let path_str = path.to_string_lossy().to_string();
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if !path.is_file() {
        return ImportItem {
            path: path_str,
            filename,
            status: "skipped".to_string(),
            asset_id: None,
            reason: "不是可读的普通文件".to_string(),
            content_duplicate: false,
        };
    }

    let prior = lookup_alias(&path_str);
    match ensure_single_file_indexed(path) {
        Ok(aid) => {
            let (status, reason) = match prior {
                Some((_, true)) => (
                    "revived",
                    "该资产此前被移除，已按本次拖放重新启用".to_string(),
                ),
                Some(_) => ("existing", "已在库中，未重复入库".to_string()),
                None => ("new", "新入库".to_string()),
            };
            let content_duplicate = alias_count(aid) > 1;
            ImportItem {
                path: path_str,
                filename,
                status: status.to_string(),
                asset_id: Some(aid),
                reason,
                content_duplicate,
            }
        }
        Err(e) => ImportItem {
            path: path_str,
            filename,
            status: "error".to_string(),
            asset_id: None,
            reason: format!("入库失败：{e}"),
            content_duplicate: false,
        },
    }
}

/// 该路径是否已在库中；返回 (asset_id, 是否已被移除)。
fn lookup_alias(file_path: &str) -> Option<(i64, bool)> {
    let conn = open_conn().ok()?;
    let id: i64 = conn
        .query_row(
            "SELECT aa.asset_id FROM asset_aliases aa JOIN assets a ON a.id = aa.asset_id WHERE aa.file_path = ?1",
            [file_path],
            |r| r.get(0),
        )
        .ok()?;
    let removed: i64 = conn
        .query_row(
            "SELECT is_removed FROM assets WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    Some((id, removed != 0))
}

/// 该资产名下是否还有其它路径别名（= 同内容已在库中）。
fn alias_count(asset_id: i64) -> usize {
    let conn = match open_conn() {
        Ok(c) => c,
        Err(_) => return 1,
    };
    conn.query_row(
        "SELECT COUNT(*) FROM asset_aliases WHERE asset_id = ?1",
        [asset_id],
        |r| r.get(0),
    )
    .unwrap_or(1) as usize
}

fn file_name_of(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn scratch(tag: &str) -> PathBuf {
        let base = std::env::var("OC_STUDIO_TEST_TMP")
            .ok()
            .map(PathBuf::from)
            .unwrap_or_else(|| crate::config::cache_root().join("test-scratch"));
        let dir = base.join(format!("drag-import-{}-{}", std::process::id(), tag));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn plan_marks_unsupported_ext_as_skipped() {
        let dir = scratch("unsupported");
        let json = dir.join("meta.json");
        write(&json, "{}");
        let plan = plan_drop(&[json.to_string_lossy().to_string()]);
        assert_eq!(plan.considered, 1);
        assert_eq!(plan.files.len(), 1);
        assert!(!plan.files[0].supported);
        assert!(plan.files[0].skip_reason.contains("白名单"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_expands_folder_and_marks_each_file() {
        let dir = scratch("folder");
        write(&dir.join("a.txt"), "a");
        write(&dir.join("b.json"), "{}");
        write(&dir.join("nested/c.md"), "# c");
        let plan = plan_drop(&[dir.to_string_lossy().to_string()]);
        assert_eq!(plan.considered, 3);
        let supported = plan.files.iter().filter(|f| f.supported).count();
        assert_eq!(supported, 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_skips_symlink_and_survives_loop() {
        let dir = scratch("symlink");
        write(&dir.join("a.txt"), "a");
        // 指向自身的软链：若跟随就会无限递归
        let _ = symlink(&dir, dir.join("self"));
        let plan = plan_drop(&[dir.to_string_lossy().to_string()]);
        assert_eq!(plan.considered, 1);
        assert!(plan.files[0].path.ends_with("a.txt"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_dedups_same_file_dropped_twice() {
        let dir = scratch("dedup");
        let f = dir.join("a.txt");
        write(&f, "a");
        let p = f.to_string_lossy().to_string();
        let plan = plan_drop(&[p.clone(), p]);
        assert_eq!(plan.considered, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_respects_depth_limit() {
        let dir = scratch("depth");
        let mut deep = dir.clone();
        for i in 0..(MAX_FOLDER_DEPTH + 3) {
            deep = deep.join(format!("d{i}"));
        }
        write(&deep.join("deep.txt"), "x");
        let plan = plan_drop(&[dir.to_string_lossy().to_string()]);
        // 超出深度上限的文件不会被收集
        assert_eq!(plan.considered, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_reports_missing_path_as_skip() {
        let plan = plan_drop(&["/definitely/not/here.txt".to_string()]);
        assert_eq!(plan.skips.len(), 1);
        assert_eq!(plan.considered, 0);
    }
}
