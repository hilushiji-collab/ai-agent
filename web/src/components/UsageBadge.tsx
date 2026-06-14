/**
 * 额度指示（三层窗口）。
 * 取三层中最紧张的一层着色：<80% 绿、80~99% 黄、>=100% 红。
 * 悬浮 Popover 展示三层明细 + 重置倒计时。
 */
import { Popover, Progress, Space, Tag } from "antd";
import type { CurrentUser, QuotaWindow } from "../types";
import { fmtNum, untilText } from "../utils/format";

function pct(w: QuotaWindow) {
  if (!w.limit) return 0; // 0=不限
  return Math.min(100, Math.round((w.used / w.limit) * 100));
}
function colorOf(p: number) {
  if (p >= 100) return "#d4380d";
  if (p >= 80) return "#e8a317";
  return "#009347";
}

function Line({ label, w }: { label: string; w: QuotaWindow }) {
  const p = pct(w);
  return (
    <div style={{ width: 240, marginBottom: 8 }}>
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <span>{label}</span>
        <span style={{ color: "#5b6b64" }}>
          {w.limit ? `${fmtNum(w.used)} / ${fmtNum(w.limit)}` : "不限"}
        </span>
      </Space>
      <Progress percent={p} strokeColor={colorOf(p)} showInfo={false} size="small" />
      {w.limit > 0 && w.resetAt && (
        <div style={{ fontSize: 12, color: "#5b6b64" }}>{untilText(w.resetAt)}</div>
      )}
    </div>
  );
}

export function UsageBadge({ user }: { user: CurrentUser }) {
  const { fiveHour, week, month } = user.quota;
  // 最紧张的一层决定徽标颜色
  const worst = Math.max(pct(fiveHour), pct(week), pct(month));

  const content = (
    <div>
      <Line label="近 5 小时" w={fiveHour} />
      <Line label="本周" w={week} />
      <Line label="本月(充值)" w={month} />
    </div>
  );

  return (
    <Popover content={content} title="我的额度" placement="bottomRight">
      <Tag color={colorOf(worst)} style={{ cursor: "pointer", margin: 0 }}>
        额度 {worst}%
      </Tag>
    </Popover>
  );
}
