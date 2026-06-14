/** 用量看板（超管）：概览卡片 + 按用户/模型聚合表。 */
import { useEffect, useState } from "react";
import { Card, Col, Row, Statistic, Segmented, Table } from "antd";
import { adminUsage } from "../../api/admin";
import { fmtNum } from "../../utils/format";

export function UsagePage() {
  const [groupBy, setGroupBy] = useState<"day" | "user" | "model">("day");
  const [data, setData] = useState<any>({ summary: {}, groups: [] });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    adminUsage
      .get({ groupBy })
      .then(setData)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [groupBy]);

  return (
    <div style={{ padding: 24, maxWidth: 1200, margin: "0 auto" }}>
      <h2 style={{ margin: "0 0 16px", color: "#00523d", fontWeight: 700 }}>用量看板</h2>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic title="总 Token" value={data.summary?.totalTokens ?? 0} formatter={(v) => fmtNum(Number(v))} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="估算费用(元)" value={data.summary?.estimatedCost ?? 0} precision={2} valueStyle={{ color: "#009347" }} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="活跃用户" value={data.summary?.activeUsers ?? 0} />
          </Card>
        </Col>
      </Row>

      <Segmented
        value={groupBy}
        onChange={(v) => setGroupBy(v as any)}
        options={[
          { label: "按天", value: "day" },
          { label: "按用户", value: "user" },
          { label: "按模型", value: "model" },
        ]}
        style={{ marginBottom: 12 }}
      />

      <Table
        rowKey="key"
        loading={loading}
        dataSource={data.groups ?? []}
        columns={[
          { title: "维度", dataIndex: "key" },
          { title: "Token", dataIndex: "totalTokens", render: (n: number) => fmtNum(n) },
          { title: "估算费用(元)", dataIndex: "estimatedCost", render: (n: number) => (n ?? 0).toFixed(2) },
        ]}
      />
    </div>
  );
}
