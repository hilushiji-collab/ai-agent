/** 登录 / 注册页。登录支持用户名或手机号；注册用手机号(暂不短信验证码)。 */
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Card, Form, Input, Button, Typography, message, Tabs } from "antd";
import { UserOutlined, LockOutlined, MobileOutlined } from "@ant-design/icons";
import { useAuthStore } from "../store/auth.store";

export function Login() {
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const [loading, setLoading] = useState(false);
  
  const [mode, setMode] = useState<"login" | "register">(sp.get("mode") === "register" ? "register" : "login");

  async function onFinish(v: any) {
    setLoading(true);
    try {
      if (mode === "login") {
        await login(v.account, v.password);
        message.success("登录成功");
      } else {
        await register(v.phone, v.password);
        message.success("注册成功，已自动登录");
      }
      navigate("/chat", { replace: true });
    } catch {
      /* 拦截器已提示 */
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-bg">
      <Card style={{ width: 380, borderRadius: 16, boxShadow: "0 12px 40px rgba(0,0,0,.2)" }}>
        <div style={{ textAlign: "center", marginBottom: 16 }}>
          <img src="/image.png" alt="AI Agent" style={{ width: 56, height: 56, borderRadius: 12, objectFit: "cover" }} />
          <Typography.Title level={3} style={{ margin: "12px 0 0", color: "#00523d" }}>
            AI Agent 控制台
          </Typography.Title>
        </div>

        <Tabs
          activeKey={mode}
          onChange={(k) => setMode(k as any)}
          centered
          items={[
            { key: "login", label: "登录" },
            { key: "register", label: "手机号注册" },
          ]}
        />

        <Form onFinish={onFinish} size="large" autoComplete="off">
          {mode === "login" ? (
            <Form.Item name="account" rules={[{ required: true, message: "请输入用户名或手机号" }]}>
              <Input prefix={<UserOutlined />} placeholder="用户名或手机号" />
            </Form.Item>
          ) : (
            <Form.Item name="phone" rules={[{ required: true, pattern: /^\+?\d{6,20}$/, message: "请输入有效手机号" }]}>
              <Input prefix={<MobileOutlined />} placeholder="手机号" />
            </Form.Item>
          )}
          <Form.Item name="password" rules={[{ required: true, min: 6, message: "密码至少 6 位" }]}>
            <Input.Password prefix={<LockOutlined />} placeholder="密码" />
          </Form.Item>
          {mode === "register" && (
            <Form.Item
              name="confirm"
              dependencies={["password"]}
              rules={[
                { required: true, message: "请再次输入密码" },
                ({ getFieldValue }) => ({
                  validator: (_, val) =>
                    !val || getFieldValue("password") === val ? Promise.resolve() : Promise.reject(new Error("两次密码不一致")),
                }),
              ]}
            >
              <Input.Password prefix={<LockOutlined />} placeholder="确认密码" />
            </Form.Item>
          )}
          <Form.Item style={{ marginBottom: 8 }}>
            <Button type="primary" htmlType="submit" block loading={loading}>
              {mode === "login" ? "登 录" : "注 册"}
            </Button>
          </Form.Item>
        </Form>

        <div style={{ textAlign: "center" }}>
          <Button type="link" onClick={() => navigate("/chat")}>
            先免费试用 →
          </Button>
        </div>
      </Card>
    </div>
  );
}
