import type { ThemeConfig } from "antd";
import { brand, neutral, functional } from "./tokens";

/**
 * antd 5 主题配置：注入到 <ConfigProvider theme={...}>。
 * 全局组件风格统一从品牌色板派生。
 */
export const antdTheme: ThemeConfig = {
  token: {
    colorPrimary: brand[6],
    colorSuccess: functional.success,
    colorWarning: functional.warning,
    colorError: functional.error,
    colorInfo: brand[6],
    colorLink: brand[7],
    colorTextBase: neutral.text,
    colorBgLayout: neutral.bg,
    borderRadius: 8,
    fontSize: 14,
  },
  components: {
    Layout: {
      headerBg: brand[9], // 页头墨绿
      siderBg: brand[9], // 侧栏墨绿
      headerColor: "#ffffff",
      bodyBg: neutral.bg,
    },
    Menu: {
      darkItemBg: brand[9],
      darkSubMenuItemBg: brand[10],
      darkItemSelectedBg: brand[6], // 选中翠绿
      darkItemHoverBg: brand[8],
    },
    Button: {
      colorPrimaryHover: brand[7],
      colorPrimaryActive: brand[8],
    },
    Table: {
      headerBg: brand[1],
      rowSelectedBg: brand[1],
      rowHoverBg: brand[1],
    },
    Input: { activeBorderColor: brand[6], hoverBorderColor: brand[5] },
  },
};
