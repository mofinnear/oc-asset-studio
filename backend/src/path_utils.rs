use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// 去掉 Windows canonicalize 返回的扩展路径前缀。
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let value = path.to_string_lossy();
    let lower = value.to_ascii_lowercase();
    let unc_prefix = r"\\?\unc\";
    if lower.starts_with(unc_prefix) {
        return PathBuf::from(format!(r"\\{}", &value[unc_prefix.len()..]));
    }
    let verbatim_prefix = r"\\?\";
    if lower.starts_with(verbatim_prefix) {
        return PathBuf::from(&value[verbatim_prefix.len()..]);
    }
    path.to_path_buf()
}

/// canonicalize 后立刻清理 Windows 扩展路径前缀，统一业务层与数据库路径。
pub fn canonicalize_clean(path: &Path) -> io::Result<PathBuf> {
    fs::canonicalize(path).map(|p| strip_verbatim_prefix(&p))
}

/// 规范数据库/API 持久化的路径分隔符与尾部分隔符。
pub fn normalize_stored_path(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let unc_prefix = r"\\?\unc\";
    let verbatim_prefix = r"\\?\";
    let mut normalized = if lower.starts_with(unc_prefix) {
        format!(r"\\{}", &value[unc_prefix.len()..])
    } else if lower.starts_with(verbatim_prefix) {
        value[verbatim_prefix.len()..].to_string()
    } else {
        value.to_string()
    };

    #[cfg(windows)]
    {
        normalized = normalized.replace('/', r"\");
        let trimmed = normalized.trim_end_matches('\\');
        if is_unc_root(trimmed) {
            return format!("{}\\", trimmed);
        }
        if trimmed.len() == 2
            && trimmed.as_bytes()[0].is_ascii_alphabetic()
            && trimmed.as_bytes()[1] == b':'
        {
            return format!("{}\\", trimmed);
        }
        if trimmed.is_empty() && normalized.starts_with('\\') {
            return r"\\".to_string();
        }
        normalized = trimmed.to_string();
    }

    #[cfg(not(windows))]
    {
        if normalized.len() > 1 {
            normalized = normalized.trim_end_matches('/').to_string();
        }
    }
    normalized
}

#[cfg(windows)]
fn is_unc_root(value: &str) -> bool {
    let Some(rest) = value.strip_prefix(r"\\") else {
        return false;
    };
    rest.split('\\').filter(|part| !part.is_empty()).count() == 2
}

/// 用于路径比较的规范 key：Windows 忽略大小写并统一为正斜杠。
pub fn path_key(value: &str) -> String {
    let normalized = normalize_stored_path(value);
    #[cfg(windows)]
    {
        normalized.replace('\\', "/").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        normalized
    }
}

/// 路径前缀比较要求完整路径边界，避免相似目录名相互命中。
pub fn path_starts_with(child: &str, parent: &str) -> bool {
    let child_key = path_key(child);
    let parent_key = path_key(parent);
    if child_key == parent_key {
        return true;
    }
    let prefix = if parent_key.ends_with('/') {
        parent_key
    } else {
        format!("{}/", parent_key)
    };
    child_key.starts_with(&prefix)
}

/// 返回 child 在 parent 下的相对路径；路径分隔符统一为正斜杠。
pub fn path_relative_to(child: &str, parent: &str) -> Option<String> {
    let child_key = path_key(child);
    let parent_key = path_key(parent);
    if child_key == parent_key {
        return Some(String::new());
    }
    let prefix = if parent_key.ends_with('/') {
        parent_key
    } else {
        format!("{}/", parent_key)
    };
    if !child_key.starts_with(&prefix) {
        return None;
    }

    let normalized_child = normalize_stored_path(child);
    let suffix = original_suffix_after_key_prefix(&normalized_child, &prefix)?;
    Some(suffix.replace('\\', "/").trim_start_matches('/').to_string())
}

fn original_suffix_after_key_prefix<'a>(value: &'a str, key_prefix: &str) -> Option<&'a str> {
    let mut expected = key_prefix.chars();
    let mut next = expected.next();
    for (index, ch) in value.char_indices() {
        let separator = if cfg!(windows) && (ch == '\\' || ch == '/') {
            '/'
        } else {
            ch
        };
        let lowered: Vec<char> = if cfg!(windows) {
            separator.to_lowercase().collect()
        } else {
            vec![separator]
        };
        for folded in lowered {
            if Some(folded) != next {
                return None;
            }
            next = expected.next();
            if next.is_none() {
                return Some(&value[index + ch.len_utf8()..]);
            }
        }
    }
    None
}

/// 用本机分隔符把相对路径拼到 base 后。
pub fn join_relative(base: &str, relative: &str) -> String {
    let relative = relative.trim_start_matches(|ch| ch == '/' || ch == '\\');
    if relative.is_empty() {
        return normalize_stored_path(base);
    }
    let relative = if cfg!(windows) {
        relative.replace('/', r"\")
    } else {
        relative.replace('\\', "/")
    };
    normalize_stored_path(&PathBuf::from(normalize_stored_path(base)).join(relative).to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_stored_path_removes_redundant_trailing_separators() {
        #[cfg(windows)]
        {
            assert_eq!(normalize_stored_path(r"C:/assets/"), r"C:\assets");
            assert_eq!(normalize_stored_path(r"C:/"), r"C:\");
            assert_eq!(normalize_stored_path(r"\\?\C:\assets\\"), r"C:\assets");
            assert_eq!(normalize_stored_path(r"\\?\UNC\server\share\"), r"\\server\share\");
        }
        #[cfg(not(windows))]
        {
            assert_eq!(normalize_stored_path("/assets///"), "/assets");
            assert_eq!(normalize_stored_path("/"), "/");
        }
    }

    #[test]
    fn path_prefix_checks_a_path_boundary() {
        #[cfg(windows)]
        {
            assert!(path_starts_with(r"C:\assets\a.png", r"c:/assets"));
            assert!(!path_starts_with(r"C:\assets-old\a.png", r"C:\assets"));
        }
        #[cfg(not(windows))]
        {
            assert!(path_starts_with("/assets/a.png", "/assets"));
            assert!(!path_starts_with("/assets-old/a.png", "/assets"));
            assert!(!path_starts_with("/Assets/a.png", "/assets"));
        }
    }

    #[test]
    fn path_relative_to_returns_only_descendants() {
        #[cfg(windows)]
        {
            assert_eq!(path_relative_to(r"C:\Assets\A.png", r"c:/assets"), Some("A.png".to_string()));
            assert_eq!(path_relative_to(r"C:\Assets", r"c:/assets"), Some(String::new()));
            assert_eq!(path_relative_to(r"C:\Assets-old\A.png", r"c:/assets"), None);
        }
        #[cfg(not(windows))]
        {
            assert_eq!(path_relative_to("/assets/A.png", "/assets"), Some("A.png".to_string()));
            assert_eq!(path_relative_to("/assets", "/assets"), Some(String::new()));
            assert_eq!(path_relative_to("/assets-old/A.png", "/assets"), None);
        }
    }
}
