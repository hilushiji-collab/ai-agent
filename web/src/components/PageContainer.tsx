/** 后台页面统一容器：标题栏 + 右侧操作 + 白色卡片内容区。 */
import type { ReactNode } from "react";

interface Props {
  title: string;
  extra?: ReactNode; // 右上角操作区(如"新建"按钮)
  children: ReactNode;
}

export function PageContainer({ title, extra, children }: Props) {
  return (
    <div style={{ padding: 24, maxWidth: 1200, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
        <h2 style={{ margin: 0, color: "#00523d", fontWeight: 700 }}>{title}</h2>
        <div>{extra}</div>
      </div>
      <div
        style={{
          background: "#fff",
          borderRadius: 12,
          padding: 20,
          boxShadow: "0 2px 12px rgba(0,0,0,.05)",
          border: "1px solid var(--border)",
        }}
      >
        {children}
      </div>
    </div>
  );
}
