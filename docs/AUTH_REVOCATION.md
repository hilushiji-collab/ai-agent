# 鉴权吊销设计（JWT Revocation）

> 状态：已实现（migration 009）。专项测试 `tests/auth-revocation.mjs`（19 项）。

## 背景 / 问题
原鉴权为纯无状态 JWT（`{uid, role}`，有效期 7 天），导致：
- 无法登出（token 一直有效）；
- 管理员封号后用户仍可用 7 天；
- 改套餐/改角色不即时生效（`role` 烤死在 token 里）；
- 改密/重置密码后旧 token 仍有效。

## 机制：token 版本号（全局） + jti 撤销名单（单设备）

| 维度 | 手段 | 适用动作 |
|---|---|---|
| 批量失效一个用户的全部 token | `token_version`（每用户一个整数，+1 即全废） | 封号 / 改密 / 重置密码 / 改角色 / 全部登出 / 删除用户 |
| 只失效当前这枚 token | `jti` 撤销名单（Redis，TTL=token 剩余寿命） | 单设备登出 |

JWT payload：`{ uid, role, tv, jti }`，有效期不变（`JWT_EXPIRES_IN`，默认 7d）。

## 存储
| Key | 含义 | 持久源 |
|---|---|---|
| `auth:tv:<uid>`（Redis，TTL 1h） | 当前版本号，热路径每请求读 1 次 | `users.token_version`（PG，持久） |
| `auth:revoked:<jti>`（Redis，TTL=剩余寿命） | 单 token 撤销标记 | 仅 Redis，到期自动清 |

## 校验流程（`verifyAccessToken`，被 `requireAuth` 与 `requireUser` 的 JWT 分支共用）
1. `jwt.verify` 校验签名 + 过期；失败 → 401。
2. `jti` 命中撤销名单 → 401（已登出）。
3. 读当前 `tv`（Redis 优先，缺失/故障回源 PG 并回填）；`token.tv !== 当前 tv` → 401（已被全局失效）。
4. 通过 → 挂 `req.user = { uid, role, jti, exp }`。

> 性能：正常每请求 +1~2 次 Redis GET（亚毫秒），不额外访问 PG。

## 触发点（落地位置）
| 动作 | 代码 | 操作 |
|---|---|---|
| 单设备登出 `POST /api/auth/logout` | `auth.service.logout` | `revokeJti(jti, exp)` |
| 全部登出 `POST /api/auth/logout-all` | `auth.service.logoutAll` | `bumpTokenVersion(uid)` |
| 改密 `POST /api/auth/password` | `auth.service.changePassword` | `bumpTokenVersion(uid)` |
| 管理员重置密码 | `user.service.resetPassword` | `bumpTokenVersion(id)` |
| 管理员改角色/禁用 | `user.service.update` | `bumpTokenVersion(id)`（仅当改了 role/status） |
| 管理员删除用户 / 自助注销 | `user.service.remove` / `gdpr.deleteAccount` | 删除前 `bumpTokenVersion(id)` |

`bumpTokenVersion` = `UPDATE users SET token_version+1` + 写穿 `redis.set(auth:tv:uid)` → 即时生效。

## 降级（Redis 故障）
- 读 `tv` 时 Redis 不可用 → 回源 PG 读 `token_version`，鉴权保持可用（不因缓存宕机全员掉线）。
- `jti` 撤销名单读不到 → 视为未撤销（单设备登出在 Redis 宕机期短暂失效）；封号/改密走 `tv` 路径、PG 兜底仍生效，**安全侧不降级**。

## 兼容性说明
- 迁移后所有用户 `token_version=0`；**存量旧 token 无 `tv` 字段 → 校验 `tv(undefined) !== 0` → 一律失效**，等价一次性全局登出（需重新登录一次）。这是有意选择（更干净，不留旧 token 尾巴）。
- API Key 路径不受影响：其吊销由 `api_keys.revoked` + 登录态 `status=active` 联表控制，与 JWT 吊销正交。

## 测试
`node tests/auth-revocation.mjs`：单设备登出 / 全部登出 / 封号即时断访 / 改密失效旧 token / 改角色即时生效 / 正常态不误伤，共 19 项；自带测试用户清理。
