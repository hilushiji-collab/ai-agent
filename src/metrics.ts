/** Prometheus 监控指标（/metrics 暴露给 Prometheus 抓取）。 */
import client from "prom-client";

client.collectDefaultMetrics({ prefix: "aiagent_" }); // 进程/内存/GC 等默认指标

export const httpRequests = new client.Counter({
  name: "aiagent_http_requests_total",
  help: "HTTP 请求总数",
  labelNames: ["method", "route", "status"],
});

export const httpDuration = new client.Histogram({
  name: "aiagent_http_request_duration_seconds",
  help: "HTTP 请求耗时(秒)",
  labelNames: ["method", "route", "status"],
  buckets: [0.05, 0.1, 0.3, 0.5, 1, 2, 5],
});

export const registry = client.register;
