/**
 * 用户管理（超管）：列表 + 新建/编辑(选套餐) + 重置密码 + 充值 + 删除。
 * P1 起额度由"套餐"决定，不再手填三档数字。
 */
import { useEffect, useState } from "react";
import { Table, Button, Modal, Form, Input, Select, Space, Tag, Popconfirm, message } from "antd";
import { PlusOutlined, EditOutlined, KeyOutlined, ThunderboltOutlined, DeleteOutlined } from "@ant-design/icons";
import { adminUsers, adminPlans, type AdminUser, type Plan } from "../../api/admin";
import { md5 } from "../../utils/md5";
import { PageContainer } from "../../components/PageContainer";

const PLAN_COLORS: Record<string, string> = { free: "default", standard: "#009347", pro: "#00523d" };

export function UsersPage() {
  const [data, setData] = useState<AdminUser[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [form] = Form.useForm();

  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetForm] = Form.useForm();

  async function load() {
    setLoading(true);
    try {
      setData((await adminUsers.list()).items);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
    adminPlans.list().then(setPlans).catch(() => {});
  }, []);

  const planName = (code: string | null) => plans.find((p) => p.code === code)?.name ?? code ?? "-";

  function openCreate() {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ role: "user", plan: "free" });
    setOpen(true);
  }
  function openEdit(u: AdminUser) {
    setEditing(u);
    form.setFieldsValue({ ...u, plan: u.plan ?? "free" });
    setOpen(true);
  }
  async function onOk() {
    const v = await form.validateFields();
    try {
      if (editing) await adminUsers.update(editing.id, v);
      else await adminUsers.create({ ...v, password: md5(v.password) });
      message.success("已保存");
      setOpen(false);
      load();
    } catch {
      /* ignore */
    }
  }
  async function doReset() {
    const v = await resetForm.validateFields();
    try {
      await adminUsers.resetPassword(resetTarget!.id, md5(v.newPassword));
      message.success(`已重置 ${resetTarget!.username} 的密码`);
      setResetTarget(null);
      resetForm.resetFields();
    } catch {
      /* ignore */
    }
  }
  async function doRecharge(u: AdminUser) {
    await adminUsers.recharge(u.id);
    message.success(`已为 ${u.username} 充值（本月额度已重置）`);
    load();
  }
  async function doDelete(u: AdminUser) {
    await adminUsers.remove(u.id);
    message.success("已删除");
    load();
  }

  const columns = [
    { title: "用户名", dataIndex: "username" },
    {
      title: "角色",
      dataIndex: "role",
      render: (r: string) => <Tag color={r === "superadmin" ? "#00523d" : "#009347"}>{r === "superadmin" ? "超管" : "用户"}</Tag>,
    },
    {
      title: "状态",
      dataIndex: "status",
      render: (s: string) => <Tag color={s === "active" ? "green" : "red"}>{s === "active" ? "启用" : "禁用"}</Tag>,
    },
    {
      title: "套餐",
      dataIndex: "plan",
      render: (p: string | null) => <Tag color={PLAN_COLORS[p ?? ""] ?? "default"}>{planName(p)}</Tag>,
    },
    {
      title: "操作",
      width: 240,
      render: (_: any, u: AdminUser) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(u)}>
            编辑
          </Button>
          <Button type="link" size="small" icon={<KeyOutlined />} onClick={() => setResetTarget(u)}>
            重置密码
          </Button>
          <Popconfirm title={`为 ${u.username} 充值？将重置本月已用额度`} onConfirm={() => doRecharge(u)}>
            <Button type="link" size="small" icon={<ThunderboltOutlined />}>
              充值
            </Button>
          </Popconfirm>
          <Popconfirm title={`删除用户 ${u.username}？其会话将一并删除`} onConfirm={() => doDelete(u)}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const planOptions = plans.map((p) => ({
    label: `${p.name}（额度 ${p.quota_tokens ? p.quota_tokens.toLocaleString() : "不限"}）`,
    value: p.code,
  }));

  return (
    <PageContainer
      title="用户管理"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新建用户
        </Button>
      }
    >
      <Table rowKey="id" loading={loading} dataSource={data} columns={columns as any} pagination={{ pageSize: 10 }} />

      <Modal
        title={`重置密码 · ${resetTarget?.username ?? ""}`}
        open={!!resetTarget}
        onOk={doReset}
        onCancel={() => setResetTarget(null)}
        okText="确认重置"
        destroyOnClose
      >
        <Form form={resetForm} layout="vertical" requiredMark={false}>
          <Form.Item name="newPassword" label="新密码" rules={[{ required: true, min: 6, message: "至少 6 位" }]}>
            <Input.Password placeholder="为该用户设置新密码（至少 6 位）" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={editing ? "编辑用户" : "新建用户"} open={open} onOk={onOk} onCancel={() => setOpen(false)} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="username" label="用户名" rules={[{ required: true }]}>
            <Input disabled={!!editing} />
          </Form.Item>
          {!editing && (
            <Form.Item name="password" label="初始密码" rules={[{ required: true }]}>
              <Input.Password />
            </Form.Item>
          )}
          <Form.Item name="role" label="角色" rules={[{ required: true }]}>
            <Select options={[{ label: "普通用户", value: "user" }, { label: "超级管理员", value: "superadmin" }]} />
          </Form.Item>
          {editing && (
            <Form.Item name="status" label="状态">
              <Select options={[{ label: "启用", value: "active" }, { label: "禁用", value: "disabled" }]} />
            </Form.Item>
          )}
          <Form.Item name="plan" label="套餐（决定额度与可用模型）" rules={[{ required: true }]}>
            <Select options={planOptions} placeholder="选择套餐" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
