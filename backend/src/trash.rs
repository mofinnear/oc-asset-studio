use anyhow::{bail, Result};
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::config::{studio_dir, SAFE_RM_BIN};
use crate::path_utils::{path_key, path_starts_with, strip_verbatim_prefix};

/// 应用统一的待删除审阅目录。
pub fn quarantine_root() -> PathBuf {
    studio_dir().join("99_待删除")
}

/// 创建并返回待删除审阅目录。
pub fn open_trash_dir() -> Result<PathBuf> {
    let dir = quarantine_root();
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// 把文件或目录移动到可恢复的隔离区，不执行永久删除。
pub fn move_to_trash(target: &Path, reason: &str) -> Result<String> {
    let clean_target = strip_verbatim_prefix(target);
    let target_str = clean_target.to_string_lossy().to_string();
    if !clean_target.exists() {
        bail!("待移入删除区的路径不存在: {}", target_str);
    }

    if PathBuf::from(SAFE_RM_BIN).exists() {
        let out = Command::new(SAFE_RM_BIN)
            .arg("--原因")
            .arg(reason)
            .arg("--")
            .arg(&clean_target)
            .output()?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if !out.status.success() {
            bail!("safe-rm 拒绝移动: {}", text.trim());
        }
        let moved_re = Regex::new(r"已挪：(.+?)\s*→\s*(.+?)(?:（|$)")?;
        if let Some(captures) = moved_re.captures(&text) {
            return Ok(captures[2].trim().to_string());
        }
        bail!("safe-rm 已执行但未能从输出确认隔离路径: {}", text.trim());
    }

    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let quarantine_dir = quarantine_root().join(&day);
    fs::create_dir_all(&quarantine_dir)?;
    let Some(name_os) = clean_target.file_name() else {
        bail!("不支持将根目录移入待删除区: {}", target_str);
    };
    let name = name_os.to_string_lossy();
    if name.is_empty() {
        bail!("不支持将根目录移入待删除区: {}", target_str);
    }
    let is_dir = clean_target.is_dir();
    let destination = unique_path(&quarantine_dir, &name, is_dir);
    match fs::rename(&clean_target, &destination) {
        Ok(()) => return Ok(strip_verbatim_prefix(&destination).to_string_lossy().to_string()),
        Err(error) if is_cross_volume(&error) => {
            let parent = clean_target.parent().unwrap_or_else(|| Path::new("."));
            let local_dir = parent.join(".studio-trash").join(day);
            fs::create_dir_all(&local_dir)?;
            let local_destination = unique_path(&local_dir, &name, is_dir);
            fs::rename(&clean_target, &local_destination)?;
            Ok(strip_verbatim_prefix(&local_destination).to_string_lossy().to_string())
        }
        Err(error) => Err(error.into()),
    }
}

/// 从隔离区恢复路径，恢复失败时不更新待删除记录。
pub fn restore_from_trash(trash_path: &str, original_path: &str) -> Result<()> {
    let trash = PathBuf::from(trash_path);
    let original = PathBuf::from(original_path);
    if original.exists() {
        bail!("原路径已被占用，无法还原: {}", original.display());
    }
    if trash_path.trim().is_empty() || !trash.exists() {
        bail!("待删文件不存在，无法还原: {}", trash_path);
    }
    if let Some(parent) = original.parent() {
        fs::create_dir_all(parent)?;
    }

    let quarantine = quarantine_root().to_string_lossy().to_string();
    let in_quarantine = path_starts_with(trash_path, &quarantine);
    let in_local_trash = path_key(trash_path).contains(".studio-trash");
    if PathBuf::from(SAFE_RM_BIN).exists() && !in_quarantine && !in_local_trash {
        let out = Command::new(SAFE_RM_BIN)
            .arg("--撤销")
            .arg(&trash)
            .output()?;
        if !out.status.success() {
            bail!(
                "safe-rm --撤销 失败: {}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
        }
    } else {
        fs::rename(&trash, &original)?;
    }
    Ok(())
}

fn candidate_name(name: &str, is_dir: bool, index: usize) -> String {
    if index == 0 {
        return name.to_string();
    }
    let suffix = if index == 1 {
        "_copy".to_string()
    } else {
        format!("_copy{}", index)
    };
    if is_dir {
        return format!("{}{}", name, suffix);
    }
    let base = Path::new(name);
    let stem = base.file_stem().unwrap_or_default().to_string_lossy();
    let extension = base.extension().map(|e| e.to_string_lossy());
    match extension.as_deref() {
        Some(ext) if !ext.is_empty() => format!("{}{}.{}", stem, suffix, ext),
        _ => format!("{}{}", stem, suffix),
    }
}

fn unique_path(dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    for index in 0.. {
        let candidate = dir.join(candidate_name(name, is_dir, index));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn is_cross_volume(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        error.raw_os_error() == Some(17)
    }
    #[cfg(not(windows))]
    {
        error.raw_os_error() == Some(18)
    }
}

#[cfg(test)]
mod tests {
    use super::candidate_name;

    #[test]
    fn candidate_name_handles_files_and_dotted_dirs() {
        assert_eq!(candidate_name("a.png", false, 0), "a.png");
        assert_eq!(candidate_name("a.png", false, 1), "a_copy.png");
        assert_eq!(candidate_name("a.png", false, 2), "a_copy2.png");

        assert_eq!(candidate_name("README", false, 1), "README_copy");
        assert_eq!(candidate_name("README", false, 2), "README_copy2");

        assert_eq!(candidate_name("v1.2_backup", true, 0), "v1.2_backup");
        assert_eq!(candidate_name("v1.2_backup", true, 1), "v1.2_backup_copy");
        assert_eq!(candidate_name("v1.2_backup", true, 2), "v1.2_backup_copy2");
    }
}
