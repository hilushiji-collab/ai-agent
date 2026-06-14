/** 管理端布局（独立于 chat）。仅超管可进；含返回应用入口。 */
import { Layout, Menu, Button, Space, Typography } from "antd";
import { TeamOutlined, ApiOutlined, BarChartOutlined, FundOutlined, RollbackOutlined, SafetyOutlined } from "@ant-design/icons";
import { Outlet, useNavigate, useLocation } from "react-router-dom";
import { useAuthStore } from "../store/auth.store";

const { Header, Sider, Content } = Layout;

export function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user)!;

  const items = [
    { key: "/admin/users", icon: <TeamOutlined />, label: "用户管理" },
    { key: "/admin/models", icon: <ApiOutlined />, label: "模型管理" },
    { key: "/admin/usage", icon: <BarChartOutlined />, label: "用量看板" },
    { key: "/admin/revenue", icon: <FundOutlined />, label: "营收看板" },
  ];

  return (
    <Layout style={{ height: "100vh" }}>
      <Sider theme="dark" width={216}>
        <div style={{ height: 60, display: "flex", alignItems: "center", gap: 10, color: "#fff", padding: "0 18px", fontWeight: 700 }}>
          <SafetyOutlined style={{ fontSize: 20 }} />
          <span>管理后台</span>
        </div>
        <Menu theme="dark" mode="inline" selectedKeys={[location.pathname]} items={items} onClick={(e) => navigate(e.key)} style={{ borderInlineEnd: "none", padding: "8px 10px" }} />
      </Sider>
      <Layout>
        <Header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingInline: 24, background: "#fff", borderBottom: "1px solid var(--border)" }}>
          <Typography.Text strong style={{ color: "#00523d" }}>平台管理</Typography.Text>
          <Space>
            <Typography.Text type="secondary">{user.username}</Typography.Text>
            <Button icon={<RollbackOutlined />} onClick={() => navigate("/chat")}>
              返回应用
            </Button>
          </Space>
        </Header>
        <Content style={{ overflow: "auto", background: "var(--bg)" }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
