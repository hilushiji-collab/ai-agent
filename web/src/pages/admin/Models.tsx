/** 模型管理（超管）：多供应商——每个模型自带服务地址 + 密钥。 */
import { useEffect, useState } from "react";
import { Table, Button, Modal, Form, Input, InputNumber, Switch, Tag, Space, Typography, message } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import { adminModels, type AdminModel } from "../../api/admin";
import { PageContainer } from "../../components/PageContainer";

// 常用供应商预设（点一下自动填地址；模型名/价格仍需自己填）
const PRESETS: Record<string, { baseUrl: string; hint: string }> = {
  DeepSeek: { baseUrl: "https://api.deepseek.com", hint: "deepseek-chat / deepseek-reasoner" },
  "Kimi(月之暗面)": { baseUrl: "https://api.moonshot.cn/v1", hint: "moonshot-v1-8k / kimi-k2-0711-preview" },
  "GLM(智谱)": { baseUrl: "https://open.bigmodel.cn/api/paas/v4", hint: "glm-4-plus / glm-4-flash" },
};

export function ModelsPage() {
  const [data, setData] = useState<AdminModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<AdminModel | null>(null);
  const [form] = Form.useForm();

  async function load() {
    setLoading(true);
    try {
      setData(await adminModels.list());
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  function openCreate() {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ enabled: true, inputPrice: 0, outputPrice: 0, baseUrl: PRESETS.DeepSeek.baseUrl });
    setOpen(true);
  }
  function openEdit(m: AdminModel) {
    setEditing(m);
    form.setFieldsValue({ ...m, apiKey: "" }); // 密钥不回填，留空表示不修改
    setOpen(true);
  }
  async function onOk() {
    const v = await form.validateFields();
    try {
      if (editing) await adminModels.update(editing.id, v);
      else await adminModels.create(v);
      message.success("已保存");
      setOpen(false);
      load();
    } catch {
      /* ignore */
    }
  }
  async function toggleEnabled(m: AdminModel, enabled: boolean) {
    try {
      await adminModels.update(m.id, { enabled });
      load();
    } catch {
      load();
    }
  }
  async function remove(m: AdminModel) {
    await adminModels.remove(m.id);
    message.success("已删除");
    load();
  }

  const columns = [
    { title: "展示名", dataIndex: "alias" },
    { title: "模型(API名)", dataIndex: "name", render: (n: string) => <Typography.Text code>{n}</Typography.Text> },
    {
      title: "服务地址",
      dataIndex: "baseUrl",
      render: (u: string | null) => <span style={{ fontSize: 12, color: "#5b6b64" }}>{u || "默认(DeepSeek)"}</span>,
    },
    {
      title: "密钥",
      dataIndex: "hasKey",
      render: (h: boolean, m: AdminModel) =>
        m.baseUrl && !h ? <Tag color="red">未配置</Tag> : <Tag color="green">已配置</Tag>,
    },
    {
      title: "启用",
      dataIndex: "enabled",
      render: (e: boolean, m: AdminModel) => <Switch checked={e} onChange={(c) => toggleEnabled(m, c)} />,
    },
    { title: "输入/输出价", render: (_: any, m: AdminModel) => `${m.inputPrice} / ${m.outputPrice}` },
    {
      title: "操作",
      render: (_: any, m: AdminModel) => (
        <Space>
          <a onClick={() => openEdit(m)}>编辑</a>
          <a style={{ color: "#d4380d" }} onClick={() => remove(m)}>
            删除
          </a>
        </Space>
      ),
    },
  ];

  return (
    <PageContainer
      title="模型管理"
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新增模型
        </Button>
      }
    >
      <Table rowKey="id" loading={loading} dataSource={data} columns={columns as any} pagination={false} />

      <Modal title={editing ? "编辑模型" : "新增模型"} open={open} onOk={onOk} onCancel={() => setOpen(false)} destroyOnClose width={560}>
        <Form form={form} layout="vertical">
          <Form.Item label="供应商预设(点击自动填地址)">
            <Space wrap>
              {Object.entries(PRESETS).map(([k, v]) => (
                <Button key={k} size="small" onClick={() => form.setFieldsValue({ baseUrl: v.baseUrl })}>
                  {k}
                </Button>
              ))}
            </Space>
          </Form.Item>
          <Form.Item name="baseUrl" label="服务地址 (Base URL)" rules={[{ required: true, message: "请填写或选择供应商地址" }]}>
            <Input placeholder="如 https://api.moonshot.cn/v1" />
          </Form.Item>
          <Form.Item
            name="name"
            label="模型 API 名"
            rules={[{ required: true }]}
            extra="各家文档里的模型 id，如 deepseek-chat、moonshot-v1-8k、glm-4-plus"
          >
            <Input disabled={!!editing} placeholder="如 glm-4-plus" />
          </Form.Item>
          <Form.Item name="alias" label="展示名(给用户看)" rules={[{ required: true }]}>
            <Input placeholder="如 GLM-4 / Kimi" />
          </Form.Item>
          <Form.Item
            name="apiKey"
            label="API 密钥"
            rules={editing ? [] : [{ required: true, message: "请填写该供应商的密钥" }]}
            extra={editing ? "留空表示不修改原密钥" : "该供应商控制台申请的 key"}
          >
            <Input.Password placeholder={editing ? "留空保持不变" : "sk-..."} />
          </Form.Item>
          <Space>
            <Form.Item name="inputPrice" label="输入单价(元/千token)">
              <InputNumber min={0} step={0.001} />
            </Form.Item>
            <Form.Item name="outputPrice" label="输出单价(元/千token)">
              <InputNumber min={0} step={0.001} />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </PageContainer>
  );
}
