/**
 * 游客试用对话（未登录）。
 * 不落库：消息仅在内存；按 IP 每日限次；用完弹注册引导。
 */
import { useEffect, useRef, useState } from "react";
import { Button, Input, Empty, Tag, Modal, Typography, message as antdMsg } from "antd";
import { SendOutlined, RobotOutlined } from "@ant-design/icons";
import { useNavigate } from "react-router-dom";
import { guestQuota, guestStream } from "../../api/guest";
import { Markdown } from "../../components/Markdown";
import { TypingIndicator } from "../../components/TypingIndicator";

interface Msg {
  role: "user" | "assistant";
  content: string;
}

export function GuestChat() {
  const navigate = useNavigate();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    guestQuota().then((q) => setRemaining(q.remaining)).catch(() => {});
  }, []);
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function promptRegister(text: string) {
    Modal.confirm({
      title: "免费体验已用完",
      content: text || "注册并订阅套餐即可继续使用（注册即送免费额度）。",
      okText: "去注册 / 订阅",
      cancelText: "稍后",
      onOk: () => navigate("/login?mode=register"),
    });
  }

  function send() {
    const content = input.trim();
    if (!content) return;
    if (remaining !== null && remaining <= 0) {
      promptRegister("");
      return;
    }
    setInput("");
    const history = messages.slice(); // 发送前的历史
    setMessages((p) => [...p, { role: "user", content }, { role: "assistant", content: "" }]);
    setStreaming(true);
    guestStream([...history, { role: "user", content }], {
      onDelta: (t) =>
        setMessages((p) => {
          const n = [...p];
          n[n.length - 1] = { ...n[n.length - 1], content: n[n.length - 1].content + t };
          return n;
        }),
      onDone: (d) => {
        setStreaming(false);
        if (typeof d.remaining === "number") setRemaining(d.remaining);
      },
      onError: (e) => {
        setStreaming(false);
        if (e.code === "PAYMENT_REQUIRED") promptRegister(e.message);
        else antdMsg.error(e.message || "生成失败");
      },
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)", background: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Typography.Text strong style={{ color: "#00523d" }}>免费试用</Typography.Text>
        <span>
          {remaining !== null && <Tag color={remaining > 0 ? "#009347" : "#d4380d"}>免费体验剩余 {remaining} 次</Tag>}
          <Button type="link" onClick={() => navigate("/login?mode=register")}>注册并订阅 →</Button>
        </span>
      </div>

      <div style={{ flex: 1, overflow: "auto", padding: "24px 20px" }}>
        {messages.length === 0 ? (
          <div className="msg-in" style={{ textAlign: "center", marginTop: 90, color: "var(--text-2)" }}>
            <div className="empty-orb" style={{ width: 64, height: 64, margin: "0 auto 16px", borderRadius: 18, background: "linear-gradient(135deg,var(--brand-6),var(--brand-9))", display: "grid", placeItems: "center", boxShadow: "0 10px 30px var(--brand-glow)" }}>
              <RobotOutlined style={{ fontSize: 30, color: "#fff" }} />
            </div>
            <Typography.Title level={4} style={{ color: "var(--brand-9)", margin: 0 }}>先免费聊几句试试</Typography.Title>
            <Typography.Text type="secondary">无需注册即可体验（每个 IP 共 3 次）；登录后可新建并保存多个会话</Typography.Text>
          </div>
        ) : (
          <div style={{ maxWidth: 820, margin: "0 auto" }}>
            {messages.map((m, i) => {
              const isLast = i === messages.length - 1;
              const thinking = m.role === "assistant" && !m.content && streaming && isLast;
              return (
                <div key={i} className="msg-in" style={{ display: "flex", justifyContent: m.role === "user" ? "flex-end" : "flex-start", marginBottom: 16 }}>
                  <div className={m.role === "user" ? "bubble-user" : "bubble-ai"} style={{ maxWidth: "76%", padding: "10px 14px" }}>
                    {m.role === "user" ? m.content : thinking ? <TypingIndicator /> : <Markdown text={m.content || ""} />}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div style={{ padding: "12px 20px 18px" }}>
        <div className="composer" style={{ maxWidth: 820, margin: "0 auto", display: "flex", gap: 8, alignItems: "flex-end", background: "#fff", border: "1px solid var(--border)", borderRadius: 14, padding: 8, boxShadow: "0 2px 12px rgba(0,0,0,.05)" }}>
          <Input.TextArea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入消息试用，Enter 发送"
            autoSize={{ minRows: 1, maxRows: 5 }}
            variant="borderless"
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            disabled={streaming}
            style={{ resize: "none" }}
          />
          <Button className="send-btn" type="primary" shape="circle" icon={<SendOutlined />} onClick={send} disabled={streaming || !input.trim()} />
        </div>
      </div>
    </div>
  );
}
