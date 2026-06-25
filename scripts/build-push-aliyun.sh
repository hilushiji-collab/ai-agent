#!/usr/bin/env bash
# ============================================================
# 打包并推送到阿里云容器镜像服务（个人版）— 前后端分开两个镜像
# ------------------------------------------------------------
#   后端：crpi-...personal.cr.aliyuncs.com/qzcloud-lsj/aichat:api1.0
#   前端：crpi-...personal.cr.aliyuncs.com/qzcloud-lsj/aichat:web1.0
#
# 关键：本机若是 Mac(arm64)，而服务器是 linux/amd64 —— 必须交叉构建，
#       否则镜像架构不符，服务器上起不来。脚本默认 buildx --platform linux/amd64。
#
# 用法：
#   # 1) 配置登录凭据（首次）：
#   export ALIYUN_CR_USER="你的阿里云账号/RAM子账号"
#   export ALIYUN_CR_PASSWORD="容器镜像服务的访问凭证密码"
#   # 2) 前端必须指定后端地址（烤进静态产物）：
#   export VITE_API_BASE="https://api.你的域名"
#   # 3) 一键打包推送：
#   ./scripts/build-push-aliyun.sh                # 用默认 tag：api1.0 / web1.0
#   ./scripts/build-push-aliyun.sh api1.1 web1.1  # 自定义 tag
#   ./scripts/build-push-aliyun.sh --only api     # 只打后端
#   ./scripts/build-push-aliyun.sh --only web     # 只打前端
# ============================================================
set -euo pipefail

# ---------- 仓库配置 ----------
REGISTRY="crpi-ygcwubnyyzzauxn6.cn-shenzhen.personal.cr.aliyuncs.com"
NAMESPACE="qzcloud-lsj"
REPO="aichat"
IMAGE="${REGISTRY}/${NAMESPACE}/${REPO}"

# ---------- 可调参数（环境变量可覆盖） ----------
API_TAG="api1.0"
WEB_TAG="web1.0"
ONLY=""                                   # api | web | 空(两者都打)
PLATFORM="${PLATFORM:-linux/amd64}"       # 服务器架构；如服务器是 arm64 改 linux/arm64
VITE_API_BASE="${VITE_API_BASE:-}"        # 前端构建期注入的后端地址

# ---------- 解析参数 ----------
POSITIONAL=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --only) ONLY="$2"; shift 2 ;;
    --platform) PLATFORM="$2"; shift 2 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) POSITIONAL+=("$1"); shift ;;
  esac
done
[[ ${#POSITIONAL[@]} -ge 1 ]] && API_TAG="${POSITIONAL[0]}"
[[ ${#POSITIONAL[@]} -ge 2 ]] && WEB_TAG="${POSITIONAL[1]}"

# 项目根目录（脚本在 scripts/ 下）
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

log()  { printf "\033[36m▶ %s\033[0m\n" "$*"; }
ok()   { printf "\033[32m✔ %s\033[0m\n" "$*"; }
warn() { printf "\033[33m⚠ %s\033[0m\n" "$*"; }
die()  { printf "\033[31m✘ %s\033[0m\n" "$*" >&2; exit 1; }

# ---------- 环境检查 ----------
command -v docker >/dev/null || die "未找到 docker，请先安装 Docker Desktop"
docker buildx version >/dev/null 2>&1 || die "未找到 docker buildx（Docker Desktop 自带；旧版请升级）"

# ---------- 登录阿里云镜像仓库 ----------
if grep -q "$REGISTRY" "${HOME}/.docker/config.json" 2>/dev/null; then
  ok "检测到已登录 ${REGISTRY}，跳过登录"
elif [[ -n "${ALIYUN_CR_PASSWORD:-}" && -n "${ALIYUN_CR_USER:-}" ]]; then
  log "登录镜像仓库 ${REGISTRY} ..."
  echo "$ALIYUN_CR_PASSWORD" | docker login "$REGISTRY" -u "$ALIYUN_CR_USER" --password-stdin
  ok "登录成功"
else
  warn "未设置 ALIYUN_CR_USER / ALIYUN_CR_PASSWORD，改用交互式登录"
  docker login "$REGISTRY"
  ok "登录成功"
fi

# ---------- 准备 buildx 构建器（交叉构建到目标架构） ----------
BUILDER="aichat-builder"
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  log "创建 buildx 构建器 $BUILDER ..."
  docker buildx create --name "$BUILDER" --use >/dev/null
else
  docker buildx use "$BUILDER"
fi

# ---------- 打后端 ----------
build_api() {
  local tag="${IMAGE}:${API_TAG}"
  log "构建并推送【后端】$tag  (platform=$PLATFORM)"
  docker buildx build \
    --platform "$PLATFORM" \
    -f Dockerfile \
    -t "$tag" \
    --push \
    .
  ok "后端已推送：$tag"
}

# ---------- 打前端 ----------
build_web() {
  local tag="${IMAGE}:${WEB_TAG}"
  if [[ -z "$VITE_API_BASE" ]]; then
    warn "VITE_API_BASE 为空：前端将走 /api（本镜像无后端代理），生产环境通常需要填后端域名"
    warn "如需取消，Ctrl-C 后  export VITE_API_BASE=https://api.你的域名  再重试"
  else
    log "前端后端地址 VITE_API_BASE=$VITE_API_BASE"
  fi
  log "构建并推送【前端】$tag  (platform=$PLATFORM)"
  docker buildx build \
    --platform "$PLATFORM" \
    -f web/Dockerfile \
    --build-arg VITE_API_BASE="$VITE_API_BASE" \
    -t "$tag" \
    --push \
    web
  ok "前端已推送：$tag"
}

# ---------- 执行 ----------
case "$ONLY" in
  api) build_api ;;
  web) build_web ;;
  "")  build_api; build_web ;;
  *)   die "--only 仅支持 api 或 web，收到：$ONLY" ;;
esac

echo
ok "全部完成 🎉"
echo "  后端镜像：${IMAGE}:${API_TAG}"
echo "  前端镜像：${IMAGE}:${WEB_TAG}"
echo
echo "服务器拉取示例："
echo "  docker pull ${IMAGE}:${API_TAG}"
echo "  docker pull ${IMAGE}:${WEB_TAG}"
