//! 文档正文抽取。
//!
//! - 纯文本类（`txt` / `md` / `csv` / `json` / `yaml` / `yml`）：直接读字节，按 UTF-8 容错解码；
//!   含非法 UTF-8 字节时（中文 Windows 遗留的 GBK / GB18030 编码）改用 `textutil` 按 GB18030 解码。
//! - 富文档类（`doc` / `docx` / `rtf` / `odt`）：调用 macOS 自带的 `/usr/bin/textutil` 转成纯文本。
//!
//! 全部输出都做长度上限保护（按字符边界截断），避免超大文件把浏览器或后端撑爆。

use anyhow::{anyhow, Result};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

/// 单次返回给前端的正文上限（UTF-8 字节）。
pub const MAX_TEXT_BYTES: usize = 200_000;

/// `textutil` 单次转换超时。
pub const TEXTUTIL_TIMEOUT_SECS: u64 = 15;

/// 超过该体积的文件不做富文档转换（转换耗时不可控）。
pub const MAX_CONVERT_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ExtractedText {
    pub text: String,
    /// 是否因超过长度上限被截断。
    pub truncated: bool,
    /// 返回正文的 UTF-8 字节数。
    pub bytes: usize,
    /// 实际使用的抽取方式：`plain-text` / `textutil` / `textutil:gb18030`。
    pub converter: String,
}

/// 无需转换、直接按文本读取的扩展名。
pub fn is_plain_text_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "txt" | "md" | "csv" | "json" | "yaml" | "yml"
    )
}

/// 需要走 `textutil` 的扩展名。
pub fn is_convertible_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "doc" | "docx" | "rtf" | "odt"
    )
}

/// 把字节序列按 UTF-8 容错解码；若结尾是多字节字符被截断，则丢弃该不完整字符。
fn decode_utf8_prefix(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(e) => {
            let good = e.valid_up_to();
            String::from_utf8_lossy(&bytes[..good]).to_string()
        }
    }
}

/// 按字符边界截断到 `max_bytes`。
fn clamp_bytes(bytes: &[u8], max_bytes: usize) -> (Vec<u8>, bool) {
    if bytes.len() <= max_bytes {
        return (bytes.to_vec(), false);
    }
    (bytes[..max_bytes].to_vec(), true)
}

/// 抽取文档正文。
pub async fn extract_document_text(path: &Path) -> Result<ExtractedText> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    if is_plain_text_ext(&ext) {
        return extract_plain_text(path).await;
    }
    if is_convertible_ext(&ext) {
        return extract_via_textutil(path).await;
    }
    Err(anyhow!("暂不支持该文档格式的正文抽取：.{}", ext))
}

/// 纯文本字节的编码判定结果。
#[derive(Debug, PartialEq)]
enum TextEncoding {
    /// 整个片段都是合法 UTF-8。
    Utf8,
    /// 只是末尾被长度上限截断了多字节字符，前面的内容仍然合法。
    TruncatedTail,
    /// 存在非法字节，怀疑是 GB18030 / GBK 等遗留中文编码。
    NotUtf8,
}

/// 判断一段字节是不是合法 UTF-8，并区分「末尾截断」与「真正的非法字节」。
fn classify_text_bytes(bytes: &[u8]) -> TextEncoding {
    match std::str::from_utf8(bytes) {
        Ok(_) => TextEncoding::Utf8,
        // `error_len() == None` 表示错误发生在末尾且不完整，属于长度截断造成的。
        Err(e) if e.error_len().is_none() => TextEncoding::TruncatedTail,
        Err(_) => TextEncoding::NotUtf8,
    }
}

/// 纯文本直读。
///
/// 严格 UTF-8 的文件直接按字节解码；含非法字节的文件（中文 Windows 遗留的
/// GBK / GB18030 编码很常见）交给 `textutil` 以 GB18030 解码，避免预览显示乱码。
async fn extract_plain_text(path: &Path) -> Result<ExtractedText> {
    let meta = tokio::fs::metadata(path).await?;
    let mut file = File::open(path)?;
    let mut buf = Vec::new();
    file.by_ref()
        .take((MAX_TEXT_BYTES as u64) + 1)
        .read_to_end(&mut buf)?;
    let (bytes, truncated) = clamp_bytes(&buf, MAX_TEXT_BYTES);
    let size_truncated = truncated || meta.len() as usize > MAX_TEXT_BYTES;

    match classify_text_bytes(&bytes) {
        TextEncoding::Utf8 | TextEncoding::TruncatedTail => {
            let text = decode_utf8_prefix(&bytes);
            Ok(ExtractedText {
                bytes: text.len(),
                text,
                truncated: size_truncated,
                converter: "plain-text".to_string(),
            })
        }
        TextEncoding::NotUtf8 => {
            // 兜底：按 GB18030 解读；失败再退回 UTF-8 容错解码。
            match textutil_convert(path, &["-inputencoding", "GB18030", "-format", "txt"]).await {
                Ok(out) => {
                    let (out_bytes, out_truncated) = clamp_bytes(&out, MAX_TEXT_BYTES);
                    let text = decode_utf8_prefix(&out_bytes);
                    Ok(ExtractedText {
                        bytes: text.len(),
                        text,
                        truncated: size_truncated || out_truncated,
                        converter: "textutil:gb18030".to_string(),
                    })
                }
                Err(_) => {
                    let text = decode_utf8_prefix(&bytes);
                    Ok(ExtractedText {
                        bytes: text.len(),
                        text,
                        truncated: size_truncated,
                        converter: "plain-text".to_string(),
                    })
                }
            }
        }
    }
}

/// 富文档转换（macOS `textutil`）。
async fn extract_via_textutil(path: &Path) -> Result<ExtractedText> {
    let stdout = textutil_convert(path, &[]).await?;
    let (bytes, truncated) = clamp_bytes(&stdout, MAX_TEXT_BYTES);
    let text = decode_utf8_prefix(&bytes);
    Ok(ExtractedText {
        bytes: text.len(),
        text,
        truncated,
        converter: "textutil".to_string(),
    })
}

/// 调用 `/usr/bin/textutil` 把文档转成 UTF-8 纯文本，返回原始字节。
async fn textutil_convert(path: &Path, extra_args: &[&str]) -> Result<Vec<u8>> {
    if !cfg!(target_os = "macos") {
        return Err(anyhow!("当前系统未提供 textutil，无法解析该文档格式"));
    }
    let meta = tokio::fs::metadata(path).await?;
    if meta.len() > MAX_CONVERT_BYTES {
        return Err(anyhow!(
            "文件体积超过转换上限（{} MB），请改用系统应用打开",
            MAX_CONVERT_BYTES / 1024 / 1024
        ));
    }

    let mut cmd = Command::new("/usr/bin/textutil");
    cmd.arg("-convert")
        .arg("txt")
        .arg("-stdout")
        .arg("-encoding")
        .arg("UTF-8");
    for a in extra_args {
        cmd.arg(a);
    }
    cmd.arg(path).kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(TEXTUTIL_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| anyhow!("文档解析超时（{} 秒）", TEXTUTIL_TIMEOUT_SECS))??;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(anyhow!(
            "文档解析失败：{}",
            if err.is_empty() { "textutil 未返回错误详情" } else { &err }
        ));
    }

    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_plain_and_convertible_partition() {
        assert!(is_plain_text_ext("TXT"));
        assert!(is_plain_text_ext("md"));
        assert!(!is_plain_text_ext("docx"));
        assert!(is_convertible_ext("DOCX"));
        assert!(is_convertible_ext("rtf"));
        assert!(!is_convertible_ext("txt"));
        assert!(!is_convertible_ext("rtfd"));
    }

    #[test]
    fn test_decode_utf8_prefix_drops_partial_tail() {
        // "中" 的 UTF-8 编码被截断成 2 字节，应被丢弃
        let bytes = "中".as_bytes();
        let s = decode_utf8_prefix(&bytes[..2]);
        assert_eq!(s, "");
        let s2 = decode_utf8_prefix(&bytes);
        assert_eq!(s2, "中");
    }

    #[test]
    fn test_clamp_bytes_marks_truncation() {
        let (b, t) = clamp_bytes(b"abcdef", 3);
        assert_eq!(b, b"abc".to_vec());
        assert!(t);
        let (b2, t2) = clamp_bytes(b"ab", 3);
        assert_eq!(b2, b"ab".to_vec());
        assert!(!t2);
    }

    #[test]
    fn test_classify_text_bytes() {
        assert_eq!(classify_text_bytes("中文".as_bytes()), TextEncoding::Utf8);
        // 末尾多字节字符被截断 → 仍算可解码
        let mut b = "中文".as_bytes().to_vec();
        b.truncate(4);
        assert_eq!(classify_text_bytes(&b), TextEncoding::TruncatedTail);
        // GBK 字节 → 非法 UTF-8
        assert_eq!(classify_text_bytes(&[0xD6, 0xD0, 0xCE, 0xC4]), TextEncoding::NotUtf8);
    }
}
