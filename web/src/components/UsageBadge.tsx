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
  const { fiveHour, week, month, overage } = user.quota;
  // 最紧张的一层决定徽标颜色
  const worst = Math.max(pct(fiveHour), pct(week), pct(month));
  // 月额度已用尽但可超量：钱包还能续命，不算“红”，降到黄色提示。
  const monthExhausted = month.limit > 0 && month.used >= month.limit;
  const badgeColor = monthExhausted && overage?.enabled && overage.balanceCents > 0 ? "#e8a317" : colorOf(worst);

  const content = (
    <div>
      <Line label="近 5 小时" w={fiveHour} />
      <Line label="本周" w={week} />
      <Line label="本月" w={month} />
      {overage?.enabled && (
        <div style={{ width: 240, fontSize: 12, color: "#5b6b64", borderTop: "1px solid #f0f0f0", paddingTop: 6 }}>
          钱包余额 ¥{(overage.balanceCents / 100).toFixed(2)}
          {monthExhausted ? "（额度已尽，正按量从余额扣费）" : "（超额后按量扣费）"}
        </div>
      )}
    </div>
  );

  return (
    <Popover content={content} title="我的额度" placement="bottomRight">
      <Tag color={badgeColor} style={{ cursor: "pointer", margin: 0 }}>
        额度 {worst}%
      </Tag>
    </Popover>
  );
}
