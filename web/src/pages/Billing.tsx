/**
 * 我的订阅 + 套餐购买（B2C）。
 * 流程：选套餐 → 下单 → (沙箱)模拟支付 → 套餐升级。
 * 真实支付接入后，这里把"模拟支付"换成跳转支付/扫码即可。
 */
import { useEffect, useState } from "react";
import { Card, Col, Row, Button, Tag, Statistic, Table, message, Modal, Input, Space, InputNumber, Switch } from "antd";
import { CheckOutlined, DownloadOutlined, ExclamationCircleOutlined, WalletOutlined } from "@ant-design/icons";
import { billing, type Plan, type Subscription, type Order } from "../api/billing";
import { exportMyData, deleteMyAccount } from "../api/auth";
import { useAuthStore } from "../store/auth.store";
import { useNavigate } from "react-router-dom";
import { fmtNum, fmtTime } from "../utils/format";

export function BillingPage() {
  const refreshMe = useAuthStore((s) => s.refreshMe);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();

  // GDPR：导出数据(下载 JSON)
  async function doExport() {
    const data = await exportMyData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `my-data-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    message.success("已导出");
  }

  // GDPR：注销账号(密码确认)
  function doDeleteAccount() {
    let pwd = "";
    Modal.confirm({
      title: "注销账号",
      icon: <ExclamationCircleOutlined />,
      content: (
        <div>
          <p style={{ color: "#d4380d" }}>此操作不可恢复，将永久删除你的会话、知识库等全部数据。</p>
          <Input.Password placeholder="输入密码确认" onChange={(e) => (pwd = e.target.value)} />
        </div>
      ),
      okText: "确认注销",
      okButtonProps: { danger: true },
      onOk: async () => {
        await deleteMyAccount(pwd);
        message.success("账号已注销");
        logout();
        navigate("/login", { replace: true });
      },
    });
  }
  const [plans, setPlans] = useState<Plan[]>([]);
  const [sub, setSub] = useState<Subscription | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [buying, setBuying] = useState<string | null>(null);
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [rechargeYuan, setRechargeYuan] = useState<number>(50);
  const [recharging, setRecharging] = useState(false);

  async function load() {
    setSub(await billing.subscription().catch(() => null));
    setOrders(await billing.orders().catch(() => []));
  }
  useEffect(() => {
    billing.plans().then(setPlans).catch(() => {});
    load();
  }, []);

  async function buy(plan: Plan) {
    setBuying(plan.code);
    try {
      const order = await billing.createOrder(plan.code);
      // 沙箱：弹窗确认"支付"。真实渠道这里应跳转/扫码。
      Modal.confirm({
        title: `购买 ${plan.name}`,
        content: `应付 ¥${(order.amountCents / 100).toFixed(2)}。当前为沙箱环境，点击"确认支付"模拟支付成功。`,
        okText: "确认支付",
        onOk: async () => {
          await billing.mockPay(order.orderId);
          message.success("支付成功，套餐已升级");
          await load();
          await refreshMe(); // 刷新顶部额度
        },
      });
    } catch {
      /* ignore */
    } finally {
      setBuying(null);
    }
  }

  // 钱包充值（沙箱：下单后立即模拟支付到账）。真实渠道接入后改为跳转/扫码。
  async function doRecharge() {
    const yuan = Math.floor(rechargeYuan || 0);
    if (yuan < 1) {
      message.warning("充值金额至少 1 元");
      return;
    }
    setRecharging(true);
    try {
      const order = await billing.recharge(yuan * 100);
      await billing.mockPay(order.orderId);
      message.success(`充值成功，到账 ¥${yuan.toFixed(2)}`);
      setRechargeOpen(false);
      await load();
      await refreshMe();
    } catch {
      /* 错误已由全局拦截器提示 */
    } finally {
      setRecharging(false);
    }
  }

  // 自动续费开关（沙箱即时生效；真实支付接入后这里会拿到 signUrl 引导用户签约）
  async function toggleAutoRenew(enabled: boolean) {
    try {
      const r = await billing.setAutoRenew(enabled, sub?.plan?.code);
      if (r.signUrl) {
        window.open(r.signUrl, "_blank"); // 真实渠道：跳转签约授权
      }
      message.success(enabled ? "已开启自动续费" : "已关闭自动续费");
      await load();
    } catch {
      /* 错误已由全局拦截器提示 */
    }
  }

  const overageRate = sub?.overagePricePerToken ?? 0;
  const isPaid = (sub?.plan?.code ?? "free") !== "free";

  return (
    <div style={{ padding: 24, maxWidth: 1000, margin: "0 auto" }}>
      <h2 style={{ color: "#00523d", fontWeight: 700 }}>我的订阅</h2>

      <Card style={{ marginBottom: 24, borderRadius: 12 }}>
        <Row gutter={24} align="middle">
          <Col span={5}>
            <Statistic title="当前套餐" value={sub?.plan?.name ?? "—"} valueStyle={{ color: "#009347" }} />
          </Col>
          <Col span={5}>
            <Statistic title="月度额度" value={sub?.quotaTokens ? fmtNum(sub.quotaTokens) : "不限"} />
          </Col>
          <Col span={4}>
            <Statistic title="本月已用" value={fmtNum(sub?.monthUsed ?? 0)} />
          </Col>
          <Col span={5}>
            <Statistic
              title="钱包余额"
              value={((sub?.balanceCents ?? 0) / 100).toFixed(2)}
              prefix="¥"
              valueStyle={{ color: "#00523d" }}
            />
            <Button size="small" icon={<WalletOutlined />} style={{ marginTop: 4 }} onClick={() => setRechargeOpen(true)}>
              充值
            </Button>
          </Col>
          <Col span={5}>
            <Statistic title="到期时间" value={sub?.planExpiresAt ? fmtTime(sub.planExpiresAt) : "长期"} />
          </Col>
        </Row>
        <div style={{ marginTop: 12, fontSize: 13, color: "#5b6b64" }}>
          {overageRate > 0 ? (
            <>
              💡 本月额度用尽后无需中断，将按 <b>¥{(overageRate * 1000).toFixed(3)}/千 token</b> 自动从钱包余额扣费（用多少扣多少，按真实用量结算）。
            </>
          ) : (
            <>当前套餐不支持超量；月额度用尽需等待重置或升级套餐。</>
          )}
        </div>
        {isPaid && (
          <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8 }}>
            <Switch checked={!!sub?.autoRenew} onChange={toggleAutoRenew} />
            <span style={{ fontSize: 13, color: "#5b6b64" }}>
              到期自动续费 —— 开启后到期前免密续费、不中断服务（当前为沙箱演示，接入真实支付后生效）。
            </span>
          </div>
        )}
      </Card>

      <h2 style={{ color: "#00523d", fontWeight: 700 }}>选择套餐</h2>
      <Row gutter={16} style={{ marginBottom: 24 }}>
        {plans.map((p) => {
          const current = sub?.plan?.code === p.code;
          return (
            <Col span={8} key={p.code}>
              <Card
                style={{ borderRadius: 12, border: current ? "2px solid #009347" : undefined }}
                title={
                  <span>
                    {p.name} {current && <Tag color="#009347">当前</Tag>}
                  </span>
                }
              >
                <div style={{ fontSize: 28, fontWeight: 700, color: "#00523d" }}>
                  ¥{(p.price_cents / 100).toFixed(0)}
                  <span style={{ fontSize: 14, color: "#999", fontWeight: 400 }}> /月</span>
                </div>
                <ul style={{ paddingLeft: 18, color: "#5b6b64", minHeight: 90 }}>
                  <li>月额度 {p.quota_tokens ? fmtNum(p.quota_tokens) : "不限"} token</li>
                  <li>可用模型：{(p.features?.models ?? ["*"]).includes("*") ? "全部" : "基础"}</li>
                  <li>超量单价：{Number(p.overage_price) > 0 ? `¥${p.overage_price}/token` : "不支持超量"}</li>
                </ul>
                <Button
                  type={current ? "default" : "primary"}
                  block
                  disabled={current || p.price_cents === 0}
                  loading={buying === p.code}
                  icon={current ? <CheckOutlined /> : undefined}
                  onClick={() => buy(p)}
                >
                  {current ? "当前套餐" : p.price_cents === 0 ? "免费" : "购买/升级"}
                </Button>
              </Card>
            </Col>
          );
        })}
      </Row>

      <h2 style={{ color: "#00523d", fontWeight: 700 }}>订单记录</h2>
      <Table
        rowKey="id"
        dataSource={orders}
        pagination={false}
        columns={[
          { title: "套餐", dataIndex: "planCode" },
          { title: "金额", dataIndex: "amountCents", render: (c: number) => `¥${(c / 100).toFixed(2)}` },
          {
            title: "状态",
            dataIndex: "status",
            render: (s: string) => <Tag color={s === "paid" ? "green" : s === "pending" ? "orange" : "default"}>{s}</Tag>,
          },
          { title: "渠道", dataIndex: "provider" },
          { title: "时间", dataIndex: "createdAt", render: (t: string) => fmtTime(t) },
        ]}
      />

      <h2 style={{ color: "#00523d", fontWeight: 700, marginTop: 24 }}>账户与隐私（GDPR）</h2>
      <Card style={{ borderRadius: 12 }}>
        <Space size="large">
          <Button icon={<DownloadOutlined />} onClick={doExport}>
            导出我的全部数据
          </Button>
          <Button danger onClick={doDeleteAccount}>
            注销账号
          </Button>
        </Space>
        <div style={{ color: "#5b6b64", marginTop: 12, fontSize: 13 }}>
          导出：以 JSON 下载你的资料、会话、订单、知识库（数据可携带权）。注销：永久删除全部数据（被遗忘权）。
        </div>
      </Card>

      <Modal
        title="钱包充值"
        open={rechargeOpen}
        onCancel={() => setRechargeOpen(false)}
        onOk={doRecharge}
        okText="确认充值"
        confirmLoading={recharging}
      >
        <p style={{ color: "#5b6b64" }}>充值余额用于月额度用尽后的超量计费，按真实用量扣费、多退少补。</p>
        <Space style={{ marginBottom: 12 }}>
          {[10, 50, 100, 200].map((v) => (
            <Button
              key={v}
              type={rechargeYuan === v ? "primary" : "default"}
              onClick={() => setRechargeYuan(v)}
            >
              ¥{v}
            </Button>
          ))}
        </Space>
        <div>
          <InputNumber
            addonBefore="¥"
            min={1}
            max={10000}
            precision={0}
            value={rechargeYuan}
            onChange={(v) => setRechargeYuan(Number(v) || 0)}
            style={{ width: 180 }}
          />
          <span style={{ marginLeft: 12, color: "#999", fontSize: 13 }}>当前为沙箱环境，点击确认即模拟支付到账。</span>
        </div>
      </Modal>
    </div>
  );
}
