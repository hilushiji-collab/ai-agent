/**
 * 知识库管理(RAG)。
 * 左：知识库列表(新建/删除)；右：选中库的文档(上传文本/粘贴) + 状态。
 * 在对话页顶部可"挂载"某个知识库，模型回答会优先依据其内容。
 */
import { useEffect, useState } from "react";
import { Button, Input, List, Empty, Modal, Form, Popconfirm, Tag, Upload, message, Typography } from "antd";
import { PlusOutlined, DeleteOutlined, UploadOutlined, FileTextOutlined } from "@ant-design/icons";
import { rag, type Kb, type Doc } from "../api/rag";

export function KnowledgePage() {
  const [kbs, setKbs] = useState<Kb[]>([]);
  const [activeKb, setActiveKb] = useState<Kb | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [form] = Form.useForm();
  const [upForm] = Form.useForm();
  const [busy, setBusy] = useState(false);

  async function loadKbs() {
    const list = await rag.listKb().catch(() => []);
    setKbs(list);
    if (!activeKb && list[0]) setActiveKb(list[0]);
  }
  useEffect(() => {
    loadKbs();
  }, []);
  useEffect(() => {
    if (activeKb) rag.listDocs(activeKb.id).then(setDocs).catch(() => setDocs([]));
  }, [activeKb]);

  async function createKb() {
    const v = await form.validateFields();
    try {
      const kb = await rag.createKb(v.name);
      message.success("已创建");
      setCreateOpen(false);
      form.resetFields();
      await loadKbs();
      setActiveKb(kb);
    } catch {
      /* ignore */
    }
  }
  async function delKb(kb: Kb) {
    await rag.deleteKb(kb.id);
    message.success("已删除");
    if (activeKb?.id === kb.id) setActiveKb(null);
    loadKbs();
  }
  async function doUpload() {
    const v = await upForm.validateFields();
    setBusy(true);
    try {
      await rag.ingest(activeKb!.id, v.filename || "文档.txt", v.text);
      message.success("已入库");
      setUploadOpen(false);
      upForm.resetFields();
      rag.listDocs(activeKb!.id).then(setDocs);
      loadKbs();
    } catch {
      /* ignore */
    } finally {
      setBusy(false);
    }
  }

  // 读取本地 .txt/.md 文件内容填入文本框
  function beforeUpload(file: File) {
    const reader = new FileReader();
    reader.onload = () => upForm.setFieldsValue({ text: String(reader.result), filename: file.name });
    reader.readAsText(file);
    return false; // 阻止自动上传
  }

  return (
    <div style={{ display: "flex", height: "100%" }}>
      <div style={{ width: 260, borderRight: "1px solid var(--border)", background: "#fff", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: 12 }}>
          <Button type="primary" icon={<PlusOutlined />} block onClick={() => setCreateOpen(true)}>
            新建知识库
          </Button>
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          {kbs.length === 0 ? (
            <Empty description="还没有知识库" style={{ marginTop: 40 }} />
          ) : (
            <List
              dataSource={kbs}
              renderItem={(k) => (
                <List.Item
                  className={`conv-item ${k.id === activeKb?.id ? "conv-active" : ""}`}
                  style={{ padding: "10px 14px", cursor: "pointer" }}
                  onClick={() => setActiveKb(k)}
                  actions={[
                    <Popconfirm key="d" title="删除该知识库？" onConfirm={() => delKb(k)}>
                      <DeleteOutlined onClick={(e) => e.stopPropagation()} style={{ color: "#999" }} />
                    </Popconfirm>,
                  ]}
                >
                  <List.Item.Meta
                    avatar={<FileTextOutlined style={{ color: "#009347", fontSize: 18 }} />}
                    title={k.name}
                    description={`${k.docCount} 个文档`}
                  />
                </List.Item>
              )}
            />
          )}
        </div>
      </div>

      <div style={{ flex: 1, padding: 24, overflow: "auto" }}>
        {!activeKb ? (
          <Empty description="选择或新建一个知识库" style={{ marginTop: 80 }} />
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h2 style={{ margin: 0, color: "#00523d" }}>{activeKb.name}</h2>
              <Button type="primary" icon={<UploadOutlined />} onClick={() => setUploadOpen(true)}>
                上传文档
              </Button>
            </div>
            <Typography.Paragraph type="secondary">
              在对话页顶部"知识库"下拉里挂载本库，AI 回答会优先依据库内文档并标注来源。
            </Typography.Paragraph>
            <List
              bordered
              dataSource={docs}
              locale={{ emptyText: "还没有文档，点右上角上传" }}
              renderItem={(d) => (
                <List.Item>
                  <List.Item.Meta avatar={<FileTextOutlined />} title={d.filename} description={`${d.chunk_count} 个分块`} />
                  <Tag color={d.status === "ready" ? "green" : d.status === "failed" ? "red" : "orange"}>{d.status}</Tag>
                </List.Item>
              )}
            />
          </>
        )}
      </div>

      <Modal title="新建知识库" open={createOpen} onOk={createKb} onCancel={() => setCreateOpen(false)} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="如 公司制度 / 产品手册" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="上传文档"
        open={uploadOpen}
        onOk={doUpload}
        confirmLoading={busy}
        onCancel={() => setUploadOpen(false)}
        okText="入库"
        destroyOnClose
        width={600}
      >
        <Form form={upForm} layout="vertical">
          <Form.Item label="选择 .txt/.md 文件（或直接粘贴）">
            <Upload beforeUpload={beforeUpload} maxCount={1} accept=".txt,.md">
              <Button icon={<UploadOutlined />}>选择文件</Button>
            </Upload>
          </Form.Item>
          <Form.Item name="filename" label="文档名">
            <Input placeholder="文档.txt" />
          </Form.Item>
          <Form.Item name="text" label="文档内容" rules={[{ required: true, message: "请粘贴或选择文件" }]}>
            <Input.TextArea rows={10} placeholder="粘贴文本内容…" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
