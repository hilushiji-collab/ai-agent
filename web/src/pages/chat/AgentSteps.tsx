/** Agent 工具调用过程可视化（折叠面板，实时显示每步）。 */
import { Collapse, Tag, Spin } from "antd";
import { SearchOutlined, GlobalOutlined, ToolOutlined, ClockCircleOutlined, CheckCircleTwoTone, CloseCircleTwoTone } from "@ant-design/icons";

export interface AgentStep {
  tool: string;
  args: any;
  status: "running" | "ok" | "fail";
  preview?: string;
}

const ICON: Record<string, any> = {
  web_search: <SearchOutlined />,
  fetch_url: <GlobalOutlined />,
  get_current_time: <ClockCircleOutlined />,
};
const LABEL: Record<string, string> = {
  web_search: "联网搜索",
  fetch_url: "读取网页",
  calculator: "计算器",
  get_current_time: "获取时间",
  get_weather: "查询天气",
};

export function AgentSteps({ steps }: { steps: AgentStep[] }) {
  if (!steps?.length) return null;
  const running = steps.some((s) => s.status === "running");

  return (
    <Collapse
      defaultActiveKey={running ? ["s"] : []}
      size="small"
      style={{ marginBottom: 8, background: "var(--brand-1)", borderColor: "var(--brand-3)" }}
      items={[
        {
          key: "s",
          label: (
            <span style={{ fontSize: 13 }}>
              {running ? <Spin size="small" style={{ marginRight: 6 }} /> : <ToolOutlined style={{ marginRight: 6 }} />}
              {running ? "正在思考 / 调用工具…" : `已调用 ${steps.length} 个工具`}
            </span>
          ),
          children: (
            <div style={{ fontSize: 13 }}>
              {steps.map((s, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <div>
                    {ICON[s.tool] ?? <ToolOutlined />} <b>{LABEL[s.tool] ?? s.tool}</b>{" "}
                    {s.status === "running" ? (
                      <Spin size="small" />
                    ) : s.status === "ok" ? (
                      <CheckCircleTwoTone twoToneColor="#009347" />
                    ) : (
                      <CloseCircleTwoTone twoToneColor="#d4380d" />
                    )}
                  </div>
                  {s.args && Object.keys(s.args).length > 0 && (
                    <div style={{ color: "#5b6b64" }}>参数：{JSON.stringify(s.args)}</div>
                  )}
                  {s.preview && (
                    <div style={{ color: "#5b6b64", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                      结果：{s.preview}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ),
        },
      ]}
    />
  );
}
