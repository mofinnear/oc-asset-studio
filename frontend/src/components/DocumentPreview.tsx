import React, { useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, FileText, Loader2 } from 'lucide-react';
import { api } from '../api';

/**
 * 可抽取正文的文档扩展名。
 * 与后端 `backend/src/config.rs` 的 `DOCUMENT_PREVIEW_EXTS` 保持一致（`pdf` 除外，
 * `pdf` 由浏览器内嵌渲染，不走正文抽取）。
 */
export const DOCUMENT_TEXT_EXTS = ['md', 'txt', 'json', 'yaml', 'yml', 'csv', 'doc', 'docx', 'rtf', 'odt'];

export function isDocumentTextExt(ext: string): boolean {
  return DOCUMENT_TEXT_EXTS.includes((ext || '').toLowerCase());
}

const CONVERTER_LABELS: Record<string, string> = {
  'plain-text': '直接读取文本',
  textutil: '系统转换（textutil）',
  'textutil:gb18030': '系统转换（GB18030）',
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ok'; text: string; truncated: boolean; bytes: number; converter: string };

export interface DocumentPreviewProps {
  /** 文件绝对路径 */
  path: string;
  /** 展示用的文件名 */
  filename?: string;
  /** 紧凑模式：隐藏顶部信息条，适合放在小预览区里 */
  compact?: boolean;
  /** 解析失败时提供「用系统应用打开」的兜底按钮 */
  onOpenWithSystem?: () => void;
}

/**
 * 文档正文预览。
 *
 * 通过后端 `GET /api/fs/document-text` 取回正文：`doc` / `docx` / `rtf` / `odt`
 * 由后端调用 macOS `textutil` 转换，纯文本类直接读取，因此 `docx` 之类的富文档
 * 也能在界面里直接看到内容，而不是被浏览器当成下载文件。
 */
export const DocumentPreview: React.FC<DocumentPreviewProps> = ({
  path,
  filename,
  compact = false,
  onOpenWithSystem,
}) => {
  const [state, setState] = useState<PreviewState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    api
      .getDocumentText(path)
      .then((r) => {
        if (cancelled) return;
        setState({
          status: 'ok',
          text: r.text || '',
          truncated: !!r.truncated,
          bytes: r.bytes || 0,
          converter: r.converter || '',
        });
      })
      .catch((e: any) => {
        if (cancelled) return;
        setState({ status: 'error', message: e?.message || '无法读取正文' });
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  if (state.status === 'loading') {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          minHeight: 96,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          color: 'var(--text-dim)',
          fontSize: 12,
          background: 'var(--surface)',
          borderRadius: 8,
        }}
      >
        <Loader2 size={18} className="spin" />
        正在解析正文…
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          minHeight: 96,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          color: 'var(--text-muted)',
          fontSize: 12,
          textAlign: 'center',
          padding: 16,
          background: 'var(--surface)',
          borderRadius: 8,
        }}
      >
        <AlertTriangle size={18} color="var(--warn)" />
        <div style={{ color: 'var(--warn)' }}>{state.message}</div>
        <div style={{ color: 'var(--text-dim)' }}>该格式暂时无法在界面里预览正文</div>
        {onOpenWithSystem && (
          <button className="btn btn-sm" onClick={onOpenWithSystem}>
            <ExternalLink size={13} /> 用系统应用打开
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--surface)',
        borderRadius: 8,
        overflow: 'hidden',
        border: '1px solid var(--border)',
      }}
    >
      {!compact && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 10px',
            borderBottom: '1px solid var(--border)',
            fontSize: 11,
            color: 'var(--text-dim)',
            flexShrink: 0,
          }}
        >
          <FileText size={13} color="var(--warn)" />
          <span style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {filename || path.split('/').pop()}
          </span>
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
            <span>{CONVERTER_LABELS[state.converter] || state.converter}</span>
            <span>·</span>
            <span>{formatBytes(state.bytes)}</span>
            {state.truncated && <span style={{ color: 'var(--warn)' }}>· 已截断</span>}
          </span>
        </div>
      )}
      <pre
        className="mono"
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          margin: 0,
          padding: 12,
          background: 'transparent',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          lineHeight: 1.6,
          fontSize: 12,
          color: 'var(--text)',
        }}
      >
        {state.text.trim() ? state.text : '（这个文档没有可提取的正文）'}
      </pre>
    </div>
  );
};

export default DocumentPreview;
