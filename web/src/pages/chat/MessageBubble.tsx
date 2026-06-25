/**
 * 单条消息气泡（带头像）+ 悬浮操作。
 *  - 用户消息：编辑并重发（进入内联编辑）
 *  - AI 消息：复制、重新生成
 */
import { useState } from "react";
import { Avatar, Button, Input, Space, Tooltip, message as antdMsg } from "antd";
import {
  CopyOutlined,
  EditOutlined,
  ReloadOutlined,
  CheckOutlined,
  CloseOutlined,
  UserOutlined,
  RobotOutlined,
} from "@ant-design/icons";
import { Markdown } from "../../components/Markdown";
import { TypingIndicator } from "../../components/TypingIndicator";
import type { Message } from "../../types";

interface Props {
  msg: Message;
  disabled?: boolean;
  loading?: boolean; // 流式首字到达前 / 重新生成中：显示"思考中"
  onResendEdit: (newContent: string) => void;
  onRegenerate: () => void;
}

export function MessageBubble({ msg, disabled, loading, onResendEdit, onRegenerate }: Props) {
  const isUser = msg.role === "user";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(msg.content || "");
  const [hover, setHover] = useState(false);

  function copy() {
    navigator.clipboard
      .writeText(msg.content || "")
      .then(() => antdMsg.success("已复制"))
      .catch(() => antdMsg.error("复制失败"));
  }

  const avatar = isUser ? (
    <Avatar className="avatar-ring" size={34} icon={<UserOutlined />} style={{ background: "var(--brand-6)", flexShrink: 0 }} />
  ) : (
    <Avatar className="avatar-ring" size={34} icon={<RobotOutlined />} style={{ background: "var(--brand-9)", flexShrink: 0 }} />
  );

  // 用户消息的编辑态
  if (isUser && editing) {
    return (
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 18 }}>
        <div style={{ width: "78%" }}>
          <Input.TextArea value={draft} onChange={(e) => setDraft(e.target.value)} autoSize={{ minRows: 2, maxRows: 6 }} />
          <Space style={{ marginTop: 8, justifyContent: "flex-end", width: "100%" }}>
            <Button size="small" icon={<CloseOutlined />} onClick={() => { setEditing(false); setDraft(msg.content || ""); }}>
              取消
            </Button>
            <Button size="small" type="primary" icon={<CheckOutlined />} disabled={!draft.trim()} onClick={() => { setEditing(false); onResendEdit(draft.trim()); }}>
              重发
            </Button>
          </Space>
        </div>
      </div>
    );
  }

  return (
    <div
      className="msg-in"
      style={{
        display: "flex",
        gap: 10,
        flexDirection: isUser ? "row-reverse" : "row",
        marginBottom: 18,
        alignItems: "flex-start",
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {avatar}
      <div style={{ maxWidth: "76%", minWidth: 0, display: "flex", flexDirection: "column", alignItems: isUser ? "flex-end" : "flex-start" }}>
        <div className={isUser ? "bubble-user" : "bubble-ai"} style={{ padding: "10px 14px" }}>
          {isUser ? (
            <span style={{ whiteSpace: "pre-wrap" }}>{msg.content}</span>
          ) : loading && !msg.content ? (
            <TypingIndicator />
          ) : (
            <Markdown text={msg.content || ""} />
          )}
        </div>

        <div style={{ height: 22, marginTop: 3, visibility: hover && !disabled ? "visible" : "hidden" }}>
          <Space size={2}>
            {isUser ? (
              <Tooltip title="编辑并重发">
                <Button type="text" size="small" icon={<EditOutlined />} onClick={() => setEditing(true)} />
              </Tooltip>
            ) : (
              <>
                <Tooltip title="复制">
                  <Button type="text" size="small" icon={<CopyOutlined />} onClick={copy} />
                </Tooltip>
                <Tooltip title="重新生成">
                  <Button type="text" size="small" icon={<ReloadOutlined />} onClick={onRegenerate} />
                </Tooltip>
              </>
            )}
          </Space>
        </div>
      </div>
    </div>
  );
}
