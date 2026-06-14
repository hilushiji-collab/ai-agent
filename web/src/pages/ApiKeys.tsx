/** API Key 管理（用户）。创建后明文仅展示一次。 */
import { useEffect, useState } from "react";
import { Button, Table, Modal, Form, Input, Tag, Popconfirm, Typography, message, Alert } from "antd";
import { PlusOutlined, CopyOutlined } from "@ant-design/icons";
import { apikeys, type ApiKey } from "../api/apikeys";
import { fmtTime } from "../utils/format";

export function ApiKeysPage() {
  const [data, setData] = useState<ApiKey[]>([]);
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();
  const [newKey, setNewKey] = useState<string | null>(null);

  async function load() {
    setData(await apikeys.list().catch(() => []));
  }
  useEffect(() => {
    load();
  }, []);

  async function create() {
    const v = await form.validateFields();
    try {
      const r = await apikeys.create(v.name);
      setNewKey(r.key); // 仅此一次
      setOpen(false);
      form.resetFields();
      load();
    } catch {
      /* ignore */
    }
  }
  async function revoke(k: ApiKey) {
    await apikeys.revoke(k.id);
    message.success("已吊销");
    load();
  }

  return (
    <div style={{ padding: 24, maxWidth: 1000, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h2 style={{ margin: 0, color: "#00523d", fontWeight: 700 }}>API Keys</h2>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)}>
          创建 Key
        </Button>
      </div>
      <Typography.Paragraph type="secondary">
        用 API Key 以 <Typography.Text code>Authorization: Bearer sk-...</Typography.Text> 调用对话/Agent 接口，按你的账户额度计费。
      </Typography.Paragraph>

      {newKey && (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 16 }}
          message="Key 创建成功，请立即复制保存（仅显示一次）"
          description={
            <Typography.Text code copyable={{ icon: <CopyOutlined /> }}>
              {newKey}
            </Typography.Text>
          }
          closable
          onClose={() => setNewKey(null)}
        />
      )}

      <Table
        rowKey="id"
        dataSource={data}
        pagination={false}
        columns={[
          { title: "名称", dataIndex: "name" },
          { title: "前缀", dataIndex: "prefix", render: (p: string) => <Typography.Text code>{p}</Typography.Text> },
          { title: "状态", dataIndex: "revoked", render: (r: boolean) => <Tag color={r ? "default" : "green"}>{r ? "已吊销" : "有效"}</Tag> },
          { title: "最近使用", dataIndex: "lastUsedAt", render: (t: string) => (t ? fmtTime(t) : "未使用") },
          { title: "创建时间", dataIndex: "createdAt", render: (t: string) => fmtTime(t) },
          {
            title: "操作",
            render: (_: any, k: ApiKey) =>
              k.revoked ? null : (
                <Popconfirm title="吊销该 Key？使用它的调用将失败" onConfirm={() => revoke(k)}>
                  <a style={{ color: "#d4380d" }}>吊销</a>
                </Popconfirm>
              ),
          },
        ]}
      />

      <Modal title="创建 API Key" open={open} onOk={create} onCancel={() => setOpen(false)} okText="创建" destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称(便于识别用途)" rules={[{ required: true }]}>
            <Input placeholder="如 我的脚本 / 生产环境" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
