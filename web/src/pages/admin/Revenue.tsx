/** 营收看板（超管）：订阅收入 vs token 成本 → 毛利 + 套餐分布。 */
import { useEffect, useState } from "react";
import { Card, Col, Row, Statistic, Table } from "antd";
import { adminRevenue, type Revenue } from "../../api/admin";

export function RevenuePage() {
  const [data, setData] = useState<Revenue | null>(null);
  useEffect(() => {
    adminRevenue.get().then(setData).catch(() => {});
  }, []);

  return (
    <div style={{ padding: 24, maxWidth: 1100, margin: "0 auto" }}>
      <h2 style={{ color: "#00523d", fontWeight: 700 }}>营收看板</h2>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={6}>
          <Card>
            <Statistic title="订阅收入(元)" value={data?.revenueYuan ?? 0} precision={2} valueStyle={{ color: "#009347" }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="Token 成本(估算,元)" value={data?.costYuan ?? 0} precision={2} valueStyle={{ color: "#e8a317" }} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="毛利(估算,元)"
              value={data?.grossYuan ?? 0}
              precision={2}
              valueStyle={{ color: (data?.grossYuan ?? 0) >= 0 ? "#00523d" : "#d4380d" }}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="付费用户数" value={data?.payingUsers ?? 0} />
          </Card>
        </Col>
      </Row>

      <Card title="按套餐分布" style={{ borderRadius: 12 }}>
        <Table
          rowKey="plan"
          pagination={false}
          dataSource={data?.byPlan ?? []}
          columns={[
            { title: "套餐", dataIndex: "plan" },
            { title: "付费订单数", dataIndex: "count" },
            { title: "收入(元)", dataIndex: "yuan", render: (v: number) => `¥${v.toFixed(2)}` },
          ]}
        />
      </Card>
    </div>
  );
}
