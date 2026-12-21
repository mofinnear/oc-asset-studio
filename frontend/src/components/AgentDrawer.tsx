import React, { useEffect, useState } from 'react';
import { Bot, Check, Copy, KeyRound, Plus, Send, ShieldCheck, Terminal, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { AgentChatMessage, AgentProvider } from '../types';

interface Props {
  open: boolean;
  lang: string;
  workspacePreset: string;
  onClose: () => void;
  onLibraryChanged: () => void;
  onNotify: (msg: string) => void;
}

const QUICK_PROMPTS = [
  '先给我一份素材库概况，并找出未打标签的海边相关图片，帮我打上「海边」标签',
  '排查重复副本里在归集目录之外的冗余旧草稿，帮我安全移入待删除文件夹并说明理由',
  '把 Nagi 已定稿的海边壁纸整理进一个叫「Nagi夏日精选」的合集',
];

export const AgentDrawer: React.FC<Props> = ({ open, lang, workspacePreset, onClose, onLibraryChanged, onNotify }) => {
  const [subTab, setSubTab] = useState<'chat' | 'providers' | 'external'>('chat');
  const [providers, setProviders] = useState<AgentProvider[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<number | undefined>(undefined);

  // Chat state
  const [messages, setMessages] = useState<AgentChatMessage[]>([
    {
      role: 'assistant',
      content:
        '你好！我是本地素材库 AI 管家。你可以让我帮你批量检索、打标签、建合集、整理定稿。\n\n🔒 安全闸门已生效：我绝对无法真删除任何图片，所有清理请求都会移入「99_待删除」并出现在左侧「待删除审阅」中，由你亲自确认或一键还原。',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  // Provider form state
  const [editing, setEditing] = useState<AgentProvider | null>(null);
  const [formName, setFormName] = useState('');
  const [formKind, setFormKind] = useState('openai');
  const [formFormat, setFormFormat] = useState('openai_compat');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formModel, setFormModel] = useState('');
  const [formKey, setFormKey] = useState('');

  const loadProviders = async () => {
    try {
      const list = await api.getAgentProviders();
      setProviders(list);
      const act = list.find((p) => p.is_active) || list[0];
      if (act && !selectedProviderId) setSelectedProviderId(act.id);
    } catch (e: any) {
      onNotify(`读取模型配置失败: ${e.message}`);
    }
  };

  useEffect(() => {
    if (open) loadProviders();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const startEdit = (p: AgentProvider) => {
    setEditing(p);
    setFormName(p.name);
    setFormKind(p.provider_kind);
    setFormFormat(p.api_format);
    setFormBaseUrl(p.base_url);
    setFormModel(p.model);
    setFormKey('');
  };

  const startNewProvider = () => {
    setEditing({
      id: 0,
      name: '',
      provider_kind: 'custom',
      api_format: 'openai_compat',
      base_url: 'https://openrouter.ai/api/v1',
      model: '',
      has_api_key: false,
      api_key_masked: '',
      is_active: false,
    });
    setFormName('');
    setFormKind('custom');
    setFormFormat('openai_compat');
    setFormBaseUrl('https://openrouter.ai/api/v1');
    setFormModel('');
    setFormKey('');
  };

  const saveProvider = async (setActive: boolean) => {
    if (!formName.trim() || !formBaseUrl.trim() || !formModel.trim()) {
      onNotify('请填写名称、Base URL 和模型名');
      return;
    }
    try {
      const res = await api.saveAgentProvider({
        id: editing && editing.id > 0 ? editing.id : undefined,
        name: formName.trim(),
        provider_kind: formKind,
        api_format: formFormat,
        base_url: formBaseUrl.trim(),
        model: formModel.trim(),
        api_key: formKey.trim() || undefined,
        is_active: setActive,
      });
      setEditing(null);
      if (setActive) setSelectedProviderId(res.id);
      await loadProviders();
      onNotify('模型配置已保存');
    } catch (e: any) {
      onNotify(`保存失败: ${e.message}`);
    }
  };

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text || sending) return;
    const nextHistory = [...messages, { role: 'user' as const, content: text }];
    setMessages(nextHistory);
    if (!customText) setInput('');
    setSending(true);
    try {
      const resp = await api.agentChat({
        message: text,
        provider_id: selectedProviderId,
        history: messages.slice(-8).map((m) => ({ role: m.role, content: m.content })),
        lang,
        workspace_preset: workspacePreset,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: resp.reply || '已完成操作。',
          traces: resp.tool_traces,
          meta: `${resp.provider_name} · ${resp.model}`,
        },
      ]);
      if (resp.tool_traces.length > 0) {
        onLibraryChanged();
      }
    } catch (e: any) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `调用失败：${e.message}\n\n请检查「模型 API」页签中的 API Key、Base URL 或模型名是否正确。`,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const externalCurlExample = `# 1) 查看所有受控工具与安全策略
curl -s http://127.0.0.1:8788/api/agent/tools

# 2) 让外部 Agent (Codex / Claude Code / OpenCode) 搜索素材
curl -s -X POST http://127.0.0.1:8788/api/agent/execute-tool \\
  -H "Content-Type: application/json" \\
  -d '{"tool":"search_assets","args":{"q":"nagi","limit":10},"actor":"Codex"}'

# 3) 批量打标签
curl -s -X POST http://127.0.0.1:8788/api/agent/execute-tool \\
  -H "Content-Type: application/json" \\
  -d '{"tool":"tag_assets","args":{"asset_ids":[1396],"tag_names":["海边","高留白构图"]},"actor":"ClaudeCode"}'

# 4) 安全移入待删除文件夹（永不真删，进 99_待删除 待用户亲自审阅）
curl -s -X POST http://127.0.0.1:8788/api/agent/execute-tool \\
  -H "Content-Type: application/json" \\
  -d '{"tool":"stage_for_deletion","args":{"asset_ids":[123],"reason":"构图重复的旧草稿"},"actor":"OpenCode"}'`;

  return (
    <div className="agent-drawer-backdrop" onClick={onClose}>
      <div className="agent-drawer" role="dialog" aria-modal="true" aria-label="AI 资产管家" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Bot size={16} color="var(--accent)" />
            <b style={{ fontSize: 13.5 }}>AI 素材管家</b>
          </div>
          <div className="segmented">
            <button className={subTab === 'chat' ? 'active' : ''} onClick={() => setSubTab('chat')}>
              对话整理
            </button>
            <button className={subTab === 'providers' ? 'active' : ''} onClick={() => setSubTab('providers')}>
              模型 API
            </button>
            <button className={subTab === 'external' ? 'active' : ''} onClick={() => setSubTab('external')}>
              外部 Agent
            </button>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        {/* Hard Safety Banner */}
        <div className="safety-banner">
          <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            <b>防误删保护已锁定：</b>任何内置或外部 Agent 均无真删权限，删除操作强制转为移入 <code>99_待删除/</code>，由您在左侧「待删除审阅」亲自处理或一键还原。
          </span>
        </div>

        {/* TAB 1: CHAT */}
        {subTab === 'chat' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 4px' }}>
              <select
                className="select"
                style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '5px 8px' }}
                value={selectedProviderId ?? ''}
                onChange={(e) => setSelectedProviderId(Number(e.target.value))}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.model}) {p.has_api_key ? '✓' : '· 未填Key'}
                  </option>
                ))}
              </select>
              <button className="btn btn-sm" style={{ flexShrink: 0, whiteSpace: 'nowrap' }} onClick={() => setSubTab('providers')}>
                <KeyRound size={12} /> 配置 Key
              </button>
            </div>

            <div className="chat-feed">
              {messages.map((m, idx) => (
                <div key={idx} className={`chat-bubble ${m.role}`}>
                  {m.traces && m.traces.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      {m.traces.map((tr, ti) => (
                        <div key={ti} className="trace-item">
                          <span style={{ color: 'var(--accent)', fontWeight: 600 }}>{tr.tool}</span> · {tr.result_summary}
                        </div>
                      ))}
                    </div>
                  )}
                  <div>{m.content}</div>
                  {m.meta && (
                    <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 5 }}>{m.meta}</div>
                  )}
                </div>
              ))}
              {sending && (
                <div className="chat-bubble assistant" style={{ color: 'var(--text-muted)' }}>
                  正在分析素材库并执行工具调用...
                </div>
              )}
            </div>

            {messages.length <= 1 && (
              <div style={{ padding: '0 14px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}>
                {QUICK_PROMPTS.map((qp, i) => (
                  <button
                    key={i}
                    className="btn btn-sm"
                    style={{ justifyContent: 'flex-start', textAlign: 'left', color: 'var(--text-muted)', fontSize: 11.5 }}
                    onClick={() => handleSend(qp)}
                  >
                    {qp}
                  </button>
                ))}
              </div>
            )}

            <div style={{ padding: '10px 14px', borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="给 AI 管家下指令（如：把所有 Nagi 海边图打标并建合集）"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && handleSend()}
                disabled={sending}
              />
              <button className="btn btn-primary btn-sm" onClick={() => handleSend()} disabled={sending || !input.trim()}>
                <Send size={13} />
              </button>
            </div>
          </>
        )}

        {/* TAB 2: PROVIDERS */}
        {subTab === 'providers' && (
          <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                支持 GPT / Claude / Gemini / DeepSeek / Kimi / GLM / MiniMax / OpenCode
              </span>
              <button className="btn btn-sm" onClick={startNewProvider}>
                <Plus size={12} /> 自定义
              </button>
            </div>

            {editing ? (
              <div className="section-box" style={{ gap: 8 }}>
                <div className="section-label">
                  <span>{editing.id > 0 ? `配置 ${editing.name}` : '新增自定义模型接口'}</span>
                  <button className="icon-btn" onClick={() => setEditing(null)}>
                    <X size={13} />
                  </button>
                </div>
                <input className="input" placeholder="名称（如 DeepSeek）" value={formName} onChange={(e) => setFormName(e.target.value)} />
                <select className="select" value={formFormat} onChange={(e) => setFormFormat(e.target.value)}>
                  <option value="openai_compat">OpenAI 兼容协议 (GPT/Gemini/DeepSeek/Kimi/GLM/MiniMax/OpenCode)</option>
                  <option value="anthropic">Anthropic 原生协议 (Claude)</option>
                </select>
                <input className="input mono" placeholder="Base URL" value={formBaseUrl} onChange={(e) => setFormBaseUrl(e.target.value)} />
                <input className="input mono" placeholder="模型名（如 deepseek-chat / claude-sonnet-4-5）" value={formModel} onChange={(e) => setFormModel(e.target.value)} />
                <input
                  className="input mono"
                  type="password"
                  placeholder={editing.has_api_key ? `已存 Key (${editing.api_key_masked})，留空保持不变` : '输入 API Key（本地模型可留空）'}
                  value={formKey}
                  onChange={(e) => setFormKey(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button className="btn btn-sm" onClick={() => saveProvider(false)}>仅保存</button>
                  <button className="btn btn-primary btn-sm" onClick={() => saveProvider(true)}>保存并设为默认</button>
                </div>
              </div>
            ) : (
              providers.map((p) => (
                <div
                  key={p.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: 'var(--surface-2)',
                    border: p.is_active ? '1px solid var(--accent)' : '1px solid var(--border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <b style={{ fontSize: 12.5 }}>{p.name}</b>
                      {p.is_active && <span className="chip chip-accent">默认</span>}
                      {p.has_api_key ? (
                        <span className="chip chip-final"><Check size={10} /> 已配 Key</span>
                      ) : (
                        <span className="chip">未填 Key</span>
                      )}
                    </div>
                    <div className="mono" style={{ color: 'var(--text-dim)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.model} · {p.base_url}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button className="btn btn-sm" onClick={() => startEdit(p)}>配置</button>
                    {p.provider_kind === 'custom' && (
                      <button
                        className="icon-btn"
                        onClick={async () => {
                          await api.deleteAgentProvider(p.id);
                          loadProviders();
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 3: EXTERNAL AGENT API */}
        {subTab === 'external' && (
          <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              本机运行的 <b>Codex / Claude Code / OpenCode / Antigravity</b> 等外部 Agent，无需额外配置即可直接通过本地 HTTP API 管理此素材库，并受到完全一致的<b>「禁止真删除，只进待删除文件夹」</b>安全策略约束。
            </div>
            <div className="section-box">
              <div className="section-label">
                <span><Terminal size={12} /> HTTP Tool 接口示例</span>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    navigator.clipboard.writeText(externalCurlExample);
                    onNotify('已复制外部 Agent 接入示例');
                  }}
                >
                  <Copy size={11} /> 复制
                </button>
              </div>
              <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', color: 'var(--text-muted)', lineHeight: 1.5 }}>
                {externalCurlExample}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
