/**
 * 登录态全局状态（zustand）。
 * 存 user + token；token 同时持久化到 localStorage(混淆)。
 */
import { create } from "zustand";
import { tokenStore } from "../utils/tokenStore";
import * as authApi from "../api/auth";
import type { CurrentUser } from "../types";

interface AuthState {
  user: CurrentUser | null;
  loading: boolean; // 启动时恢复登录态的加载标记
  login: (loginId: string, password: string) => Promise<void>;
  register: (phone: string, password: string) => Promise<void>;
  logout: () => void;
  refreshMe: () => Promise<void>;
  bootstrap: () => Promise<void>; // 应用启动：有 token 就拉 me
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,

  async login(username, password) {
    const { token, user } = await authApi.login(username, password);
    tokenStore.save(token);
    set({ user });
  },

  async register(username, password) {
    const { token, user } = await authApi.register(username, password);
    tokenStore.save(token);
    set({ user });
  },

  logout() {
    tokenStore.clear();
    set({ user: null });
  },

  async refreshMe() {
    const user = await authApi.fetchMe();
    set({ user });
  },

  async bootstrap() {
    // 没有 token 直接结束加载
    if (!tokenStore.load()) {
      set({ loading: false });
      return;
    }
    try {
      const user = await authApi.fetchMe();
      set({ user, loading: false });
    } catch {
      // token 失效
      tokenStore.clear();
      set({ user: null, loading: false });
    }
  },
}));
