# 部署与运维手册

适用于 AI Agent SaaS 的生产部署。涵盖：部署方式、配置、CI/CD、监控、备份恢复、升级回滚、扩容、上线检查、故障排查。

---

## 0. 总览

| 环境 | 启动方式 | 依赖编排 | 入口 |
|---|---|---|---|
| 开发 | `npm run dev`（tsx 热重载） | `docker-compose.yml`（pg/redis/nginx） | localhost:3000 / 前端 5173 |
| 生产(本地构建) | 容器 `node dist/server.mjs` | `docker-compose.prod.yml`（含 app） | localhost:8090 |
| 生产(镜像部署) | 同上，拉 CI 镜像 | `docker-compose.deploy.yml` | 同上 |

- 应用为**无状态**（JWT + 共享 Redis），可水平多实例。
- app 容器启动自动执行**迁移 + 种子**（`docker-entrypoint.sh`，幂等）。
- 端口刻意用 5433/6380/8090，避免与其它本地服务冲突。

---

## 1. 生产部署（两种方式）

### 方式 A：服务器上本地构建
```bash
# 必填环境变量
export JWT_SECRET=$(openssl rand -hex 32)
export MASTER_KEY=$(openssl rand -hex 32)        # 密钥信封加密主密钥，务必离线妥善备份
export DEEPSEEK_API_KEY=sk-xxxx
export SEED_ADMIN_PASSWORD='换成强密码'
export CORS_ORIGINS=https://app.yourdomain.com   # 前端域名(分离部署时)
export PG_PASSWORD=$(openssl rand -hex 16)

docker-compose -f docker-compose.prod.yml up -d --build
curl http://localhost:8090/health                # 期望 {"status":"ok"...}
```

### 方式 B：用 CI 构建好的镜像（推荐，服务器不编译）
```bash
export IMAGE=ghcr.io/<owner>/<repo>:latest
export JWT_SECRET=... MASTER_KEY=... DEEPSEEK_API_KEY=... SEED_ADMIN_PASSWORD=... CORS_ORIGINS=... PG_PASSWORD=...

docker-compose -f docker-compose.deploy.yml pull
docker-compose -f docker-compose.deploy.yml up -d
```

### 前端
```bash
cd web
echo "VITE_API_BASE=https://api.yourdomain.com" > .env   # 后端域名
npm ci && npm run build
# 把 web/dist 托管到 CDN / 对象存储 / Nginx；SPA 需配 try_files $uri /index.html
```

---

## 2. 配置参考
完整环境变量见 `README.md#配置项环境变量`。**生产必改清单**：

| 变量 | 为什么必改 |
|---|---|
| `JWT_SECRET` | 默认值会让任何人伪造登录态 |
| `MASTER_KEY` | 密钥加密主密钥；丢失=已加密的模型密钥无法解密，泄露=可解密 |
| `SEED_ADMIN_PASSWORD` | 默认 admin12345 是公开弱口令 |
| `DEEPSEEK_API_KEY` | 真实可用的 LLM 密钥 |
| `CORS_ORIGINS` | 限定前端域名，勿留空 |
| `PG_PASSWORD` | 数据库密码 |

> `MASTER_KEY` 建议通过密管/KMS 注入，不要写进 compose 文件或提交 git。轮换 MASTER_KEY 需先用旧值解密、新值重新加密所有模型密钥（编写迁移脚本）。

---

## 3. CI/CD（GitHub Actions）

`.github/workflows/ci.yml` 三个 job：
1. **backend**：起 pgvector+redis 服务容器 → `npm ci` → 类型检查 → 生产构建 → 迁移+种子。
2. **web**：前端类型检查 + 构建。
3. **docker**：前两者通过后构建镜像；`push` 到默认分支时推送到 **GHCR**（`ghcr.io/<repo>:latest` 与 `:<sha>`），PR 只构建不推。

> 完整回归（`npm run test:system`）需真实 LLM key，建议在带密钥的预发环境用计划任务跑，CI 默认只验证构建/迁移。

部署流（推荐）：CI 推镜像 → 服务器 `docker-compose -f docker-compose.deploy.yml pull && up -d`。

---

## 4. 数据库迁移

- 迁移文件：`migrations/001~007.sql`，执行器记录在 `schema_migrations` 表，幂等。
- 生产：app 容器启动自动 `node dist/migrate.mjs`；也可手动：
  ```bash
  docker exec ai-agent-app node dist/migrate.mjs
  ```
- **多实例注意**：自动迁移在每个实例启动时都会跑（幂等安全），但破坏性变更应改为独立的发布前置步骤，避免并发迁移。
- 原则：**先备份，再迁移**。

---

## 5. 监控

- **指标**：`GET /metrics`（Prometheus 格式）——请求总数、耗时直方图、Node 进程指标。
  - Prometheus 抓取配置示例：
    ```yaml
    scrape_configs:
      - job_name: ai-agent
        metrics_path: /metrics
        static_configs: [{ targets: ['app:3000'] }]
    ```
  - Grafana 导入 Node.js / 自定义面板看 QPS、P95 时延、错误率。
- **日志**：生产为 JSON 结构化（pino），每条带 traceId；接日志聚合（Loki/ELK）按 traceId 串联。
- **错误追踪**：预留 Sentry（设 `SENTRY_DSN` 后在入口初始化，待接）。
- **建议告警**：可用性、5xx 率、支付失败率、审核服务不可用、额度异常、对账差异。
- **关键业务可观测**：用量看板 `/api/admin/usage`、营收看板 `/api/admin/revenue`、审计 `/api/admin/audit`。

---

## 6. 备份与恢复

```bash
# 备份（建议 cron：0 3 * * *）
PG_CONTAINER=ai-agent-pg-prod BACKUP_DIR=/data/backups KEEP_DAYS=14 ./scripts/backup.sh

# 恢复
gunzip -c /data/backups/ai_agent_YYYYMMDD_HHMMSS.sql.gz \
  | docker exec -i ai-agent-pg-prod psql -U aiagent -d ai_agent
```
- 备份内容含业务数据 + 向量(chunks)。对象存储(若启用)单独做版本化。
- **定期演练恢复**，别让备份只躺着。

---

## 6.5 定时任务（自动续费 / 到期提醒）

收入引擎的续费与提醒由外部定时器触发（应用本身不内置调度，便于多实例下只跑一份）。

```bash
# 容器内/服务器上（生产用构建产物）
node dist/cron.mjs reminders   # 给即将到期、未开自动续费的用户发提醒
node dist/cron.mjs renewals    # 对到期订阅发起免密代扣续费
# 开发期等价：npm run cron all

# crontab 示例（每日各一次）
30 9 * * *  cd /app && node dist/cron.mjs reminders
0  3 * * *  cd /app && node dist/cron.mjs renewals
```

- **可插拔 Provider**：通知走 `NOTIFY_PROVIDER`（默认 `log` 仅打日志、不外发），自动续费走支付 Provider 的 `chargeOffSession`（免密代扣）。接入真实**云短信/邮件**与**支付免密代扣签约**后，仅实现并注册对应 Provider，业务与 cron 脚本零改动。
- 窗口：`RENEW_BEFORE_DAYS`（到期前几天续费）、`REMIND_BEFORE_DAYS`（到期前几天提醒）。
- 排障：超管可手动催跑 `POST /api/admin/billing/{run-renewals,run-reminders}`。
- 任务**幂等**：到期提醒按周期去重；续费失败置订单 `failed` 并通知用户，可安全重复运行。

---

## 7. 升级与回滚

**升级**
1. 备份数据库。
2. 拉新镜像：`docker-compose -f docker-compose.deploy.yml pull`。
3. `up -d`（app 重建并自动迁移）。
4. 验证 `/health` 与关键流程（可跑 `BASE=<入口> npm run test:system`）。

**回滚**
- 应用：把 `IMAGE` 指回上一个 `:<sha>` 标签，`up -d`。
- 数据库：若新迁移破坏性，从备份恢复；故破坏性迁移须谨慎、可回退。

---

## 7.5 域名 + HTTPS 上线（深圳大陆 ECS：<YOUR_DOMAIN>）

> 目标：`https://<YOUR_DOMAIN>` → 深圳 ECS（`<ECS_IP>`）上的 `aichat-web`。
> 当前线上已用 **IP + 80 端口** 跑通；下列为接入域名与 HTTPS 的增量步骤。

### 前置（按顺序，前两项是硬阻塞）
1. **域名实名认证**：阿里云控制台 → 域名 → `<YOUR_ROOT_DOMAIN>` → 实名（已完成）。
2. **ICP 备案**：大陆 ECS 必需，否则域名走 80/443 会被阿里云/管局拦截（仅 IP 直连不受影响）。
   - ECS 需**包月 ≥ 3 个月**且有固定公网 IP；阿里云控制台领「备案服务号」→ App 核验 → 管局审核（约 7~20 天）。
   - 备案主体填主域名 `<YOUR_ROOT_DOMAIN>`，子域名 `<YOUR_DOMAIN>` 自动覆盖。
3. **DNS 解析**：阿里云云解析 `<YOUR_ROOT_DOMAIN>` 加 A 记录 `aiagent → <ECS_IP>`（实名后即可加）。

### HTTPS 证书（推荐阿里云免费 DV 证书）
1. 阿里云「数字证书管理服务」→ 申请免费证书 → 绑定 `<YOUR_DOMAIN>` → 签发。
2. 下载 **Nginx 格式**，得到 `xxx.pem` + `xxx.key`，重命名并放到服务器：
   ```bash
   mkdir -p /root/aichat/certs
   # 上传后重命名：
   #   /root/aichat/certs/<YOUR_DOMAIN>.pem
   #   /root/aichat/certs/<YOUR_DOMAIN>.key
   ```

### 启用 HTTPS（运行时覆盖，免重建镜像）
`web/nginx.https.conf` 已随仓库提供。给 `aichat-web` 挂载它 + 证书目录，并暴露 443：
```yaml
# docker-compose.split.yml 的 aichat-web 片段（备案 + 证书就绪后再改）
  aichat-web:
    image: ${WEB_IMAGE}
    ports: ["80:80", "443:443"]
    volumes:
      - ./web/nginx.https.conf:/etc/nginx/conf.d/default.conf:ro
      - ./certs:/etc/nginx/certs:ro
```
然后 `docker compose -f docker-compose.split.yml --env-file .env up -d aichat-web`。
> ⚠️ 证书文件不存在时 nginx 会启动失败 —— 务必先放好证书再挂载该配置。

## 7.6 豆包·视觉（火山方舟）生产开启

模型靠 **api 容器启动时跑 seed 落库**。生产库要有豆包，需在 `/root/aichat/.env` 补：
```ini
ARK_API_KEY=ark-xxxxxxxx
DOUBAO_VISION_ENDPOINT=ep-xxxxxxxxxxxxxx-xxxxx
# 下面两项可省略，用 compose 默认值
# DOUBAO_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
# DOUBAO_VISION_ALIAS=豆包·视觉(Doubao-Seed)
```
`docker-compose.split.yml` 的 `aichat-api` 环境块已透传这些变量。`up -d` 重建 api 容器时，
entrypoint 的幂等 seed 会把豆包模型**信封加密入库**（密钥不落明文）。验证：登录后台「模型」列表应出现「豆包·视觉(Doubao-Seed)」。

---

## 8. 扩容与高可用（演进）
- 应用无状态 → 多副本 + 负载均衡（K8s Deployment 或 compose scale + 上游 LB）。
- Redis：会话上下文缓存/限流/额度计数共享态，需独立高可用 Redis。
- PostgreSQL：主从 + 定期备份；向量量大时评估专用向量库（pgvector 已抽象，便于迁移）。
- 迁移改为独立 Job，避免多副本并发迁移。

---

## 9. 上线检查清单（Go-Live）
- [ ] 改 `JWT_SECRET` / `MASTER_KEY` / `SEED_ADMIN_PASSWORD` / `PG_PASSWORD`
- [ ] 配真实 `DEEPSEEK_API_KEY`（及 GLM/Kimi 等，在后台模型管理加）
- [ ] `CORS_ORIGINS` 仅含正式前端域名
- [ ] 全程 HTTPS（Nginx/网关签证书）
- [ ] **国内**：接云内容安全（替换 local 审核）+ 完成生成式AI/算法备案 + ICP 备案
- [ ] 接真实支付渠道（商户号）替换沙箱
- [ ] RAG 换真实嵌入模型并重建索引（如需高质量检索）
- [ ] 配置每日备份 cron + 验证恢复
- [ ] 接监控告警（Prometheus/Grafana/Sentry）
- [ ] 首登后立即修改超管密码
- [ ] 跑一遍 `npm run test:system` 对生产入口回归

---

## 10. 故障排查

| 现象 | 排查 |
|---|---|
| `/health` 里 postgres/redis = down | 检查容器是否 Up、连接串、网络；`docker logs ai-agent-pg-prod` |
| 登录返回 401 / 全新部署登录失败 | 确认种子已建超管账户（日志含"补建账户"）；`JWT_SECRET` 是否在重启间变化 |
| 对话报"模型调用失败/繁忙" | 上游限流或 key 无效；看 app 日志 status；DeepSeek 高峰期偶发(已自动重试) |
| 模型调用连错地址 | 后台模型的 base_url/密钥是否正确；非 deepseek 模型必须配自己的 key |
| 内容被误拦 | local 审核关键词命中；切真实云审核并调阈值 |
| 流式不逐字、攒成一坨 | Nginx 需 `proxy_buffering off`（prod.conf 已配） |
| 注册总是 429 | 注册风控 `REGISTER_LIMIT_PER_DAY` 触发；同 IP/NAT 多用户需调高 |
| 额度对不上 | 以 `usage_logs` 为准；月度 `accounts.month_used` 可被对账任务校正 |

---

## 11. 重要安全提示
- `MASTER_KEY` 与数据库备份要**分开保管**：两者同时泄露才可解密，分开存可降低风险。
- 删除用户走 GDPR 注销接口（级联删除 + 用量匿名化），勿直接删表。
- 审计日志(`audit_logs`)、审核日志(`moderation_logs`)按合规要求保留，便于追溯。
