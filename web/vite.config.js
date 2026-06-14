import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
// 前后端分离：
// - 开发期为了省去 CORS，用 Vite proxy 把 /api 转发到本地后端(3000)。
// - 生产期前端独立部署，axios 用 VITE_API_BASE 直连后端域名(走 CORS)。
export default defineConfig({
    plugins: [react()],
    resolve: { alias: { "@": path.resolve(__dirname, "src") } },
    server: {
        port: 5173,
        proxy: {
            "/api": { target: "http://localhost:3000", changeOrigin: true },
        },
    },
    build: { outDir: "dist" },
});
