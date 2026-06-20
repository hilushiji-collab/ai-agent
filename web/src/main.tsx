/** 前端应用入口：挂载 React 根，注入 antd 主题与中文语言包后渲染 <App>。 */
import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { antdTheme } from "./theme/antd-theme";
import { App } from "./App";
import "antd/dist/reset.css";
import "highlight.js/styles/github.css";
import "./theme/global.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {/* ConfigProvider 注入绿色主题 + 中文 */}
    <ConfigProvider theme={antdTheme} locale={zhCN}>
      <App />
    </ConfigProvider>
  </React.StrictMode>,
);
