/** 认证相关后端接口封装：登录/注册/获取当前用户/改密/导出数据/注销账号。 */
import { api } from "./client";
import { md5 } from "../utils/md5";
import type { CurrentUser } from "../types";

/** 登录：loginId 可为用户名或手机号；密码前端 MD5。 */
export async function login(loginId: string, password: string) {
  const { data } = await api.post<{ token: string; user: CurrentUser }>("/auth/login", {
    login: loginId,
    password: md5(password),
  });
  return data;
}

/** 手机号自助注册：密码前端 MD5。 */
export async function register(phone: string, password: string) {
  const { data } = await api.post<{ token: string; user: CurrentUser }>("/auth/register", {
    phone,
    password: md5(password),
  });
  return data;
}

/** 拉取当前登录用户信息（含三层额度）。 */
export async function fetchMe() {
  const { data } = await api.get<CurrentUser>("/auth/me");
  return data;
}

/** 修改自己的密码（前后都 MD5）。 */
export async function changePassword(oldPassword: string, newPassword: string) {
  await api.post("/auth/password", {
    oldPassword: md5(oldPassword),
    newPassword: md5(newPassword),
  });
}

/** GDPR：导出我的全部数据。 */
export async function exportMyData() {
  const { data } = await api.get("/auth/export");
  return data;
}

/** GDPR：注销账号（需密码，前端 MD5）。 */
export async function deleteMyAccount(password: string) {
  await api.post("/auth/delete-account", { password: md5(password) });
}
