# ============================================================
# 前端独立镜像（前后端分离）：Vite 构建静态产物 → nginx 托管 SPA
# 构建上下文 = web/ 目录： docker build -f web/Dockerfile web/
# ------------------------------------------------------------
# 注意：Vite 在「构建期」把 VITE_API_BASE 烤进产物，故后端地址需在 build 时传入：
#   --build-arg VITE_API_BASE=https://api.你的域名
# 留空则前端 axios 走 /api（仅本镜像内不带后端代理，生产务必填）。
# ============================================================

# ---------- 构建阶段 ----------
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . ./
# 后端 API 地址（构建期注入，烤进静态产物）
ARG VITE_API_BASE=""
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

# ---------- 运行阶段 ----------
FROM nginx:alpine AS runtime
# SPA 专用 nginx 配置（history 路由回退 + 静态缓存 + gzip）
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
