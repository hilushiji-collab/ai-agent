# ============ 构建阶段 ============
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json esbuild.config.mjs ./
COPY src ./src
COPY migrations ./migrations
COPY scripts ./scripts
RUN npm run build

# ============ 运行阶段 ============
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# 只装生产依赖
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
# 拷贝产物 + 运行所需资源
COPY --from=builder /app/dist ./dist
COPY migrations ./migrations
COPY public ./public
COPY docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

EXPOSE 3000
# 启动前先迁移+种子，再起服务（单节点适用；多节点应把迁移放独立步骤）
ENTRYPOINT ["./docker-entrypoint.sh"]
