/**
 * 组装 Express 应用：CORS + 中间件 + 路由 + 错误处理。
 * 中间件顺序很重要（从上到下依次执行）。
 */
import express from "express";
import "express-async-errors"; // 让 async 路由里抛出的错误能被 errorHandler 捕获(否则进程崩溃)
import cors from "cors";
import { config } from "./config";
import { traceId } from "./middleware/traceId";
import { rateLimit } from "./middleware/rateLimit";
import { requireAuth, requireRole } from "./middleware/auth";
import { requireUser } from "./middleware/requireUser";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { httpRequests, httpDuration, registry } from "./metrics";

import { healthRouter } from "./routes/health";
import { authRouter } from "./routes/auth";
import { guestRouter } from "./routes/guest";
import { modelsRouter } from "./routes/models";
import { conversationsRouter } from "./routes/conversations";
import { chatRouter } from "./routes/chat";
import { agentRouter } from "./routes/agent";
import { extractRouter } from "./routes/extract";
import { billingRouter } from "./routes/billing";
import { ragRouter } from "./routes/rag";
import { apiKeysRouter } from "./routes/apikeys";
import { adminUsersRouter } from "./routes/admin/users";
import { adminModelsRouter } from "./routes/admin/models";
import { adminUsageRouter } from "./routes/admin/usage";
import { adminBillingRouter } from "./routes/admin/billing";

/** 解析 TRUST_PROXY 配置：支持 false/true/跳数/Express 预设字符串。 */
function parseTrustProxy(v: string): boolean | number | string {
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v; // Express 预设，如 "loopback, uniquelocal"
}

export function createApp() {
  const app = express();
  // 仅信任受控代理(默认私网/本机)，避免公网客户端伪造 X-Forwarded-For 绕过限流/风控。
  app.set("trust proxy", parseTrustProxy(config.trustProxy));

  // CORS：前后端分离。白名单为空时放开(开发方便)；生产务必在 .env 配 CORS_ORIGINS。
  app.use(
    cors({
      origin: config.corsOrigins.length ? config.corsOrigins : true,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Trace-Id"],
      credentials: false, // 用 Bearer 头，不用 Cookie
      maxAge: 86400,
    }),
  );

  // 30mb：容纳图像识别(多模态)的 base64 图片(单图≤5MB×4，base64 膨胀~1.37×)。
  // 默认仅 100KB，会让带图请求在进路由前就 413/500。
  app.use(express.json({ limit: "30mb" }));
  app.use(traceId);

  // 监控：统计每个请求的次数与耗时
  app.use((req, res, next) => {
    const end = httpDuration.startTimer();
    res.on("finish", () => {
      const route = req.route?.path || req.path.replace(/\/\d+/g, "/:id");
      const labels = { method: req.method, route, status: String(res.statusCode) };
      httpRequests.inc(labels);
      end(labels);
    });
    next();
  });

  // Prometheus 抓取端点(无需鉴权)
  app.get("/metrics", async (_req, res) => {
    res.set("Content-Type", registry.contentType);
    res.end(await registry.metrics());
  });

  // 健康检查：无需鉴权/限流
  app.use("/", healthRouter);

  // API 统一限流（含登录 → 防暴力破解）
  app.use("/api/v1", rateLimit);

  // 公开：认证(login/register/me等内部自带 requireAuth) + 游客试用
  app.use("/api/v1", authRouter);
  app.use("/api/v1", guestRouter);

  // 对话/Agent/会话/抽取：接受 JWT 或 API Key(可程序化调用)
  app.use("/api/v1", requireUser, conversationsRouter);
  app.use("/api/v1", requireUser, chatRouter);
  app.use("/api/v1", requireUser, agentRouter);
  app.use("/api/v1", requireUser, extractRouter);

  // 其余：仅 JWT 登录
  app.use("/api/v1", requireAuth, modelsRouter);
  app.use("/api/v1", requireAuth, billingRouter);
  app.use("/api/v1", requireAuth, ragRouter);
  app.use("/api/v1", requireAuth, apiKeysRouter);

  // 后台：需登录 + 超级管理员
  app.use("/api/v1/admin", requireAuth, requireRole("superadmin"), adminUsersRouter);
  app.use("/api/v1/admin", requireAuth, requireRole("superadmin"), adminModelsRouter);
  app.use("/api/v1/admin", requireAuth, requireRole("superadmin"), adminUsageRouter);
  app.use("/api/v1/admin", requireAuth, requireRole("superadmin"), adminBillingRouter);

  // 静态资源（保留旧的最简测试页）
  app.use(express.static("public"));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
