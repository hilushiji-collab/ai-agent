/** 修改自己密码的弹窗。新旧密码都在 api 层 md5 后提交。 */
import { Modal, Form, Input, message } from "antd";
import { changePassword } from "../api/auth";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ChangePasswordModal({ open, onClose }: Props) {
  const [form] = Form.useForm();

  async function onOk() {
    const v = await form.validateFields();
    try {
      await changePassword(v.oldPassword, v.newPassword);
      message.success("密码已修改");
      form.resetFields();
      onClose();
    } catch {
      /* 拦截器已提示 */
    }
  }

  return (
    <Modal title="修改密码" open={open} onOk={onOk} onCancel={onClose} okText="确认修改" destroyOnClose>
      <Form form={form} layout="vertical" requiredMark={false}>
        <Form.Item name="oldPassword" label="原密码" rules={[{ required: true, message: "请输入原密码" }]}>
          <Input.Password placeholder="请输入原密码" />
        </Form.Item>
        <Form.Item name="newPassword" label="新密码" rules={[{ required: true, min: 6, message: "新密码至少 6 位" }]}>
          <Input.Password placeholder="至少 6 位" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="确认新密码"
          dependencies={["newPassword"]}
          rules={[
            { required: true, message: "请再次输入新密码" },
            ({ getFieldValue }) => ({
              validator: (_, value) =>
                !value || getFieldValue("newPassword") === value
                  ? Promise.resolve()
                  : Promise.reject(new Error("两次输入的密码不一致")),
            }),
          ]}
        >
          <Input.Password placeholder="再次输入新密码" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
