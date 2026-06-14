/**
 * 对话主页面：
 *   左：会话列表(新建/切换/删除)
 *   右：消息流(Markdown) + 顶部模型切换 + 底部输入(流式/停止)
 *   消息操作：用户消息可"编辑重发"；AI 消息可"复制 / 重新生成"
 *
 * 重发/重新生成都走后端 resend 接口（截断该 user 消息之后内容 → 重新生成）。
 * 为拿到可重发的真实消息 id：每次生成结束后从服务端重新拉取消息列表(同步 DB id)。
 */
import { useEffect, useRef, useState } from "react";
import { Button, Input, List, Select, Segmented, Space, Popconfirm, Empty, Typography, message as antdMsg } from "antd";
import { PlusOutlined, DeleteOutlined, SendOutlined, StopOutlined, RobotOutlined } from "@ant-design/icons";
import * as convApi from "../../api/conversations";
import { listEnabledModels } from "../../api/models";
import { rag, type Kb } from "../../api/rag";
import { streamMessage, resendMessage, agentStream, type StreamHandlers } from "../../api/stream";
import { useAuthStore } from "../../store/auth.store";
import { GuestChat } from "./GuestChat";
import { MessageBubble } from "./MessageBubble";
import { AgentSteps, type AgentStep } from "./AgentSteps";
import { Markdown } from "../../components/Markdown";
import { TypingIndicator } from "../../components/TypingIndicator";
import { fmtTime } from "../../utils/format";
import type { Conversation, Message, ModelOption } from "../../types";

type ChatMsg = Message & { steps?: AgentStep[] };

export function ChatPage() {
  const user = useAuthStore((s) => s.user);
  // 未登录 → 游客试用界面（不调用任何需鉴权接口，避免 401 跳转）
  if (!user) return <GuestChat />;
  return <LoggedInChat />;
}

function LoggedInChat() {
  const refreshMe = useAuthStore((s) => s.refreshMe);

  const [convs, setConvs] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [model, setModel] = useState<string | undefined>();
  const [kbs, setKbs] = useState<Kb[]>([]);
  const [kbId, setKbId] = useState<string | undefined>(); // 挂载的知识库
  const [mode, setMode] = useState<"chat" | "agent">("chat"); // 对话 / Agent
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<null | (() => void)>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    convApi.listConversations().then((r) => setConvs(r.items)).catch(() => {});
    listEnabledModels()
      .then((m) => {
        setModels(m);
        setModel(m[0]?.name);
      })
      .catch(() => {});
    rag.listKb().then(setKbs).catch(() => {});
  }, []);

  useEffect(() => {
    if (activeId) loadMessages(activeId);
  }, [activeId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function loadMessages(id: string) {
    const d = await convApi.getConversation(id).catch(() => null);
    if (d) setMessages(d.messages.filter((m) => m.role !== "tool"));
  }

  async function handleNew() {
    const c = await convApi.createConversation();
    setConvs((prev) => [c, ...prev]);
    setActiveId(c.id);
    setMessages([]);
  }

  async function handleDelete(id: string) {
    // 容错：即便后端已不存在(并发/重复)，也照常从列表移除
    await convApi.deleteConversation(id).catch(() => {});
    const remaining = convs.filter((c) => c.id !== id);
    setConvs(remaining);
    // 删的是当前会话 → 自动切到下一个，没有则清空
    if (activeId === id) {
      const next = remaining[0]?.id ?? null;
      setActiveId(next);
      if (!next) setMessages([]);
    }
  }

  /** 流式回填到"最后一条 assistant 占位消息"。 */
  function streamHandlers(): StreamHandlers {
    return {
      onDelta: (text) =>
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { ...last, content: (last.content || "") + text };
          return next;
        }),
      onDone: () => {
        setStreaming(false);
        if (activeId) loadMessages(activeId); // 同步真实 id
        refreshMe().catch(() => {}); // 刷新额度
      },
      onError: (err) => {
        setStreaming(false);
        antdMsg.error(err.message || "生成失败");
        if (activeId) loadMessages(activeId);
      },
    };
  }

  function handleSend() {
    if (!input.trim()) return;
    if (!activeId) {
      antdMsg.info("请先新建或选择一个会话");
      return;
    }
    const content = input.trim();
    setInput("");
    setMessages((prev) => [
      ...prev,
      { id: `tmp-u-${Date.now()}`, role: "user", content, createdAt: "" },
      { id: `tmp-a-${Date.now()}`, role: "assistant", content: "", createdAt: "", steps: mode === "agent" ? [] : undefined },
    ]);
    setStreaming(true);

    if (mode === "agent") {
      // Agent 模式：实时展示工具调用过程
      const patchLast = (fn: (m: ChatMsg) => ChatMsg) =>
        setMessages((p) => {
          const n = [...p];
          n[n.length - 1] = fn(n[n.length - 1]);
          return n;
        });
      abortRef.current = agentStream(
        activeId,
        { content, model },
        {
          onStep: (s) => patchLast((m) => ({ ...m, steps: [...(m.steps || []), { tool: s.tool, args: s.args, status: "running" }] })),
          onToolResult: (r) =>
            patchLast((m) => {
              const steps = [...(m.steps || [])];
              // 更新最近一个该工具的 running 步骤
              for (let i = steps.length - 1; i >= 0; i--) {
                if (steps[i].tool === r.tool && steps[i].status === "running") {
                  steps[i] = { ...steps[i], status: r.ok ? "ok" : "fail", preview: r.preview };
                  break;
                }
              }
              return { ...m, steps };
            }),
          onDelta: (text) => patchLast((m) => ({ ...m, content: (m.content || "") + text })),
          onDone: () => {
            setStreaming(false);
            refreshMe().catch(() => {});
          },
          onError: (err) => {
            setStreaming(false);
            antdMsg.error(err.message || "生成失败");
          },
        },
      );
    } else {
      abortRef.current = streamMessage(activeId, { content, model, knowledgeBaseId: kbId }, streamHandlers());
    }
  }

  /** 编辑重发：以某条 user 消息为起点，截断后续并用新内容重新生成。 */
  function handleResendEdit(userMsgId: string, newContent: string) {
    if (!activeId) return;
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === userMsgId);
      if (idx < 0) return prev;
      const kept = prev.slice(0, idx + 1).map((m) => (m.id === userMsgId ? { ...m, content: newContent } : m));
      return [...kept, { id: `tmp-a-${Date.now()}`, role: "assistant", content: "", createdAt: "" }];
    });
    setStreaming(true);
    abortRef.current = resendMessage(activeId, userMsgId, { content: newContent, model }, streamHandlers());
  }

  /** 重新生成：找到该 AI 消息前面的那条 user 消息，重发它（不改内容）。 */
  function handleRegenerate(assistantMsgId: string) {
    if (!activeId) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx < 0) return;
    // 往前找最近的一条 user 消息
    let userIdx = idx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== "user") userIdx--;
    if (userIdx < 0) return;
    const userMsg = messages[userIdx];
    setMessages((prev) => {
      const kept = prev.slice(0, userIdx + 1);
      return [...kept, { id: `tmp-a-${Date.now()}`, role: "assistant", content: "", createdAt: "" }];
    });
    setStreaming(true);
    abortRef.current = resendMessage(activeId, userMsg.id, { model }, streamHandlers());
  }

  function handleStop() {
    abortRef.current?.();
    setStreaming(false);
  }

  return (
    <div style={{ display: "flex", height: "100%" }}>
      {/* 左：会话列表 */}
      <div style={{ width: 260, borderRight: "1px solid var(--border)", display: "flex", flexDirection: "column", background: "#fff" }}>
        <div style={{ padding: 12 }}>
          <Button type="primary" icon={<PlusOutlined />} block onClick={handleNew}>
            新建会话
          </Button>
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          {convs.length === 0 ? (
            <Empty description="还没有会话" style={{ marginTop: 40 }} />
          ) : (
            <List
              dataSource={convs}
              renderItem={(c) => (
                <List.Item
                  className={`conv-item ${c.id === activeId ? "conv-active" : ""}`}
                  style={{ padding: "10px 14px", cursor: "pointer" }}
                  onClick={() => setActiveId(c.id)}
                  actions={[
                    <Popconfirm key="d" title="删除此会话？" onConfirm={() => handleDelete(c.id)}>
                      <DeleteOutlined onClick={(e) => e.stopPropagation()} style={{ color: "#999" }} />
                    </Popconfirm>,
                  ]}
                >
                  <List.Item.Meta
                    title={<span style={{ fontSize: 14 }}>{c.title}</span>}
                    description={<span style={{ fontSize: 12 }}>{fmtTime(c.updatedAt)}</span>}
                  />
                </List.Item>
              )}
            />
          )}
        </div>
      </div>

      {/* 右：对话区 */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", background: "#fff" }}>
          <Space size="large" wrap>
            <Segmented
              value={mode}
              onChange={(v) => setMode(v as any)}
              options={[
                { label: "对话", value: "chat" },
                { label: "Agent", value: "agent" },
              ]}
            />
            <Space>
              <Typography.Text type="secondary">模型</Typography.Text>
              <Select
                value={model}
                onChange={setModel}
                style={{ width: 170 }}
                placeholder="选择模型"
                options={models.map((m) => ({ label: m.alias, value: m.name }))}
              />
            </Space>
            {mode === "chat" && (
              <Space>
                <Typography.Text type="secondary">知识库</Typography.Text>
                <Select
                  value={kbId}
                  onChange={setKbId}
                  style={{ width: 170 }}
                  allowClear
                  placeholder="不挂载"
                  options={kbs.map((k) => ({ label: k.name, value: k.id }))}
                />
              </Space>
            )}
            {mode === "agent" && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                🔧 可联网搜索 / 读网页 / 计算 / 查时间
              </Typography.Text>
            )}
          </Space>
        </div>

        <div style={{ flex: 1, overflow: "auto", padding: "24px 20px" }}>
          {messages.length === 0 ? (
            <div className="msg-in" style={{ textAlign: "center", marginTop: 100, color: "var(--text-2)" }}>
              <div
                className="empty-orb"
                style={{
                  width: 64,
                  height: 64,
                  margin: "0 auto 16px",
                  borderRadius: 18,
                  background: "linear-gradient(135deg,var(--brand-6),var(--brand-9))",
                  display: "grid",
                  placeItems: "center",
                  boxShadow: "0 10px 30px var(--brand-glow)",
                }}
              >
                <RobotOutlined style={{ fontSize: 30, color: "#fff" }} />
              </div>
              <Typography.Title level={4} style={{ color: "#00523d", margin: 0 }}>
                有什么可以帮你的？
              </Typography.Title>
              <Typography.Text type="secondary">输入问题开始对话，支持流式输出与工具调用</Typography.Text>
            </div>
          ) : (
            <div style={{ maxWidth: 820, margin: "0 auto" }}>
              {messages.map((m, i) => {
                const isLast = i === messages.length - 1;
                // Agent 消息：展示"工具调用过程" + 答案（不带重发等操作）
                if (m.steps !== undefined) {
                  const running = (m.steps || []).some((s) => s.status === "running");
                  const agentThinking = streaming && isLast && !m.content && !running;
                  return (
                    <div key={m.id} className="msg-in" style={{ display: "flex", gap: 10, marginBottom: 18, alignItems: "flex-start" }}>
                      <div className="avatar-ring" style={{ width: 34, height: 34, borderRadius: "50%", background: "var(--brand-9)", display: "grid", placeItems: "center", flexShrink: 0 }}>
                        <RobotOutlined style={{ color: "#fff" }} />
                      </div>
                      <div style={{ maxWidth: "76%" }}>
                        <AgentSteps steps={m.steps} />
                        {m.content ? (
                          <div className="bubble-ai" style={{ padding: "10px 14px" }}>
                            <Markdown text={m.content} />
                          </div>
                        ) : agentThinking ? (
                          <div className="bubble-ai" style={{ padding: "10px 14px" }}>
                            <TypingIndicator label="正在思考" />
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                }
                return (
                  <MessageBubble
                    key={m.id}
                    msg={m}
                    disabled={streaming}
                    loading={streaming && isLast}
                    onResendEdit={(c) => handleResendEdit(m.id, c)}
                    onRegenerate={() => handleRegenerate(m.id)}
                  />
                );
              })}
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div style={{ padding: "12px 20px 18px", background: "transparent" }}>
          <div
            className="composer"
            style={{
              maxWidth: 820,
              margin: "0 auto",
              display: "flex",
              gap: 8,
              alignItems: "flex-end",
              background: "#fff",
              border: "1px solid var(--border)",
              borderRadius: 14,
              padding: 8,
              boxShadow: "0 2px 12px rgba(0,0,0,.05)",
            }}
          >
            <Input.TextArea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="输入消息，Enter 发送，Shift+Enter 换行"
              autoSize={{ minRows: 1, maxRows: 5 }}
              variant="borderless"
              onPressEnter={(e) => {
                if (!e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              disabled={streaming}
              style={{ resize: "none" }}
            />
            {streaming ? (
              <Button danger shape="circle" icon={<StopOutlined />} onClick={handleStop} />
            ) : (
              <Button className="send-btn" type="primary" shape="circle" icon={<SendOutlined />} onClick={handleSend} disabled={!input.trim()} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
