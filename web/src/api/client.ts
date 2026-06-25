/**
 * axios 实例 + 拦截器。
 * 前后端分离：baseURL 取自 VITE_API_BASE；开发期为空 → 用 /api/v1 走 Vite proxy。
 */
import axios from "axios";
import { message } from "antd";
import { tokenStore } from "../utils/tokenStore";
import type { ApiError } from "../types";

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE || "/api/v1",
  timeout: 60000,
});

// 请求拦截：自动带上 JWT
api.interceptors.request.use((cfg) => {
  const token = tokenStore.load();
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

// 响应拦截：统一错误 → Toast；401 → 清登录态(由调用方/路由感知跳转)
// 调用方可在请求 config 上加 { silent: true } 来抑制全局 toast（自行处理错误时用）。
api.interceptors.response.use(
  (res) => res,
  (err) => {
    const apiErr: ApiError = err.response?.data?.error ?? {
      code: "NETWORK",
      message: err.message || "网络错误",
    };
    const silent = (err.config as any)?.silent;
    if (err.response?.status === 401) {
      tokenStore.clear();
      if (location.pathname !== "/login") location.href = "/login";
    } else if (!silent) {
      message.error(apiErr.message);
    }
    return Promise.reject(apiErr);
  },
);
