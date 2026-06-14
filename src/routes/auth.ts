/** 认证路由：登录(公开) / 当前用户 / 改密。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { requireAuth } from "../middleware/auth";
import { registerThrottle } from "../middleware/registerThrottle";
import * as authService from "../services/auth.service";
import * as gdpr from "../services/gdpr.service";

export const authRouter = Router();

// 登录：login 可填用户名或手机号
const loginSchema = z.object({
  login: z.string().min(1),
  password: z.string().min(1), // 前端已 md5
});
authRouter.post("/auth/login", validateBody(loginSchema), async (req, res) => {
  const result = await authService.login(req.body.login, req.body.password);
  res.json(result);
});

// 手机号自助注册（公开，带 IP 风控限流）
const registerSchema = z.object({ phone: z.string().min(6), password: z.string().min(1) });
authRouter.post("/auth/register", registerThrottle, validateBody(registerSchema), async (req, res) => {
  const result = await authService.registerByPhone(req.body.phone, req.body.password);
  res.status(201).json(result);
});

// GDPR：导出我的全部数据
authRouter.get("/auth/export", requireAuth, async (req, res) => {
  res.json(await gdpr.exportData(req.user!.uid));
});

// GDPR：注销账号（需密码确认，级联删除，不可恢复）
authRouter.post(
  "/auth/delete-account",
  requireAuth,
  validateBody(z.object({ password: z.string().min(1) })),
  async (req, res) => {
    await gdpr.deleteAccount(req.user!.uid, req.body.password);
    res.status(204).end();
  },
);

authRouter.get("/auth/me", requireAuth, async (req, res) => {
  res.json(await authService.me(req.user!.uid));
});

// 登出当前设备：撤销本次 token(其它设备不受影响)
authRouter.post("/auth/logout", requireAuth, async (req, res) => {
  await authService.logout(req.user!.jti, req.user!.exp);
  res.status(204).end();
});

// 登出全部设备：吊销该用户已签发的所有 token
authRouter.post("/auth/logout-all", requireAuth, async (req, res) => {
  await authService.logoutAll(req.user!.uid);
  res.status(204).end();
});

const pwdSchema = z.object({ oldPassword: z.string().min(1), newPassword: z.string().min(1) });
authRouter.post("/auth/password", requireAuth, validateBody(pwdSchema), async (req, res) => {
  await authService.changePassword(req.user!.uid, req.body.oldPassword, req.body.newPassword);
  res.status(204).end();
});
