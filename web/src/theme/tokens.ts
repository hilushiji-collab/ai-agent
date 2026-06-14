/**
 * 品牌色板（基于 #00523d 墨绿 + #009347 翠绿）。
 * 这里集中定义，antd 主题与 CSS 变量都从这里取，改色只改一处。
 */
export const brand = {
  1: "#e8f6ee", // 最浅：选中底、AI 气泡
  2: "#c3e9d4", // hover 背景、标签
  3: "#97d9b6", // 边框、禁用主色
  4: "#63c693", // 次要按钮、icon
  5: "#2faf6c", // 过渡
  6: "#009347", // ⭐ 主色
  7: "#007d3c", // 主色 hover
  8: "#006631", // 主色 active
  9: "#00523d", // ⭐ 深色：侧栏/页头
  10: "#003b2b", // 最深：浅绿底上的字
} as const;

export const neutral = {
  text: "#1f2d28",
  text2: "#5b6b64",
  border: "#e3ebe7",
  bg: "#f4f8f6",
};

export const functional = {
  success: "#009347",
  warning: "#e8a317",
  error: "#d4380d",
  info: "#0a7d9e",
};
