/**
 * 用户端布局（chat 应用）——无左侧菜单，导航全在右上角。
 * - 游客(未登录)：右上角 登录/注册。
 * - 登录用户：右上角 知识库 / API Keys / 订阅（+ 超管"管理后台"）+ 额度 + 头像菜单。
 * 内容区全屏给对话框。
 */
import { useState } from "react";
import { Layout, Dropdown, Avatar, Space, Typography, Button } from "antd";
import {
  BookOutlined,
  CrownOutlined,
  ApiOutlined,
  RobotOutlined,
  LogoutOutlined,
  UserOutlined,
  DownOutlined,
  SettingOutlined,
  KeyOutlined,
} from "@ant-design/icons";
import { Outlet, useNavigate, useLocation } from "react-router-dom";
import { useAuthStore } from "../store/auth.store";
import { UsageBadge } from "../components/UsageBadge";
import { ChangePasswordModal } from "../components/ChangePasswordModal";

const { Header, Content } = Layout;

export function ChatLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [pwdOpen, setPwdOpen] = useState(false);

  const isAdmin = user?.role === "superadmin";
  // 右上角导航项（仅登录用户）
  const nav = [
    { key: "/knowledge", icon: <BookOutlined />, label: "知识库" },
    { key: "/apikeys", icon: <ApiOutlined />, label: "API Keys" },
    { key: "/billing", icon: <CrownOutlined />, label: "订阅" },
  ];

  return (
    <Layout style={{ height: "100vh" }}>
      <Header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          paddingInline: 20,
          background: "#fff",
          borderBottom: "1px solid var(--border)",
          boxShadow: "0 1px 4px rgba(0,0,0,.04)",
        }}
      >
        {/* 左：Logo（点击回对话） */}
        <Space style={{ cursor: "pointer" }} onClick={() => navigate("/chat")}>
          <div style={{ width: 30, height: 30, borderRadius: 8, background: "linear-gradient(135deg,#009347,#00523d)", display: "grid", placeItems: "center" }}>
            <RobotOutlined style={{ fontSize: 18, color: "#fff" }} />
          </div>
          <Typography.Text strong style={{ fontSize: 16, color: "#00523d" }}>AI Agent</Typography.Text>
        </Space>

        {/* 右：导航 + 用户 */}
        {user ? (
          <Space size={4}>
            {nav.map((n) => (
              <Button
                key={n.key}
                type={location.pathname === n.key ? "primary" : "text"}
                icon={n.icon}
                onClick={() => navigate(n.key)}
              >
                {n.label}
              </Button>
            ))}
            {isAdmin && (
              <Button type="text" icon={<SettingOutlined />} onClick={() => navigate("/admin")}>
                管理后台
              </Button>
            )}
            <UsageBadge user={user} />
            <Dropdown
              menu={{
                items: [
                  { key: "role", label: isAdmin ? "超级管理员" : "普通用户", disabled: true },
                  { type: "divider" },
                  { key: "pwd", icon: <KeyOutlined />, label: "修改密码" },
                  { key: "logout", icon: <LogoutOutlined />, label: "退出登录", danger: true },
                ],
                onClick: ({ key }) => {
                  if (key === "pwd") setPwdOpen(true);
                  if (key === "logout") {
                    logout();
                    navigate("/login", { replace: true });
                  }
                },
              }}
            >
              <Space style={{ cursor: "pointer", padding: "4px 8px" }}>
                <Avatar size={30} icon={<UserOutlined />} style={{ background: "#009347" }} />
                <DownOutlined style={{ fontSize: 10, color: "#999" }} />
              </Space>
            </Dropdown>
          </Space>
        ) : (
          <Space>
            <Button onClick={() => navigate("/login")}>登录</Button>
            <Button type="primary" onClick={() => navigate("/login?mode=register")}>注册</Button>
          </Space>
        )}
      </Header>

      <Content style={{ overflow: "auto" }}>
        <Outlet />
      </Content>

      <ChangePasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
    </Layout>
  );
}
