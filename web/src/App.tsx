/** 路由表：chat 应用(游客可用) 与 管理后台 分离。 */
import { useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Spin } from "antd";
import { useAuthStore } from "./store/auth.store";
import { RequireAuth, RequireRole } from "./router/guards";
import { ChatLayout } from "./layouts/ChatLayout";
import { AdminLayout } from "./layouts/AdminLayout";
import { Login } from "./pages/Login";
import { ChatPage } from "./pages/chat";
import { KnowledgePage } from "./pages/Knowledge";
import { BillingPage } from "./pages/Billing";
import { ApiKeysPage } from "./pages/ApiKeys";
import { UsersPage } from "./pages/admin/Users";
import { ModelsPage } from "./pages/admin/Models";
import { UsagePage } from "./pages/admin/Usage";
import { RevenuePage } from "./pages/admin/Revenue";

export function App() {
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const loading = useAuthStore((s) => s.loading);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  if (loading) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
        <Spin size="large" tip="加载中..." />
      </div>
    );
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />

        {/* chat 应用：对话页游客可用；其它用户功能需登录 */}
        <Route element={<ChatLayout />}>
          <Route index element={<Navigate to="/chat" replace />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="knowledge" element={<RequireAuth><KnowledgePage /></RequireAuth>} />
          <Route path="apikeys" element={<RequireAuth><ApiKeysPage /></RequireAuth>} />
          <Route path="billing" element={<RequireAuth><BillingPage /></RequireAuth>} />
        </Route>

        {/* 管理后台：独立布局，仅超管 */}
        <Route
          path="/admin"
          element={
            <RequireRole role="superadmin">
              <AdminLayout />
            </RequireRole>
          }
        >
          <Route index element={<Navigate to="/admin/users" replace />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="models" element={<ModelsPage />} />
          <Route path="usage" element={<UsagePage />} />
          <Route path="revenue" element={<RevenuePage />} />
        </Route>

        <Route path="*" element={<Navigate to="/chat" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
