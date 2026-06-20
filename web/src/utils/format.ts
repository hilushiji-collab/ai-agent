/** 格式化工具：数字千分位、时间格式化、倒计时文案。 */
import dayjs from "dayjs";

/** 数字千分位，如 12345 → "12,345"。 */
export const fmtNum = (n: number) => (n ?? 0).toLocaleString("en-US");

/** 时间格式化。 */
export const fmtTime = (t?: string | Date) => (t ? dayjs(t).format("MM-DD HH:mm") : "");

/** 距离某时间的倒计时文案，如 "2小时15分后重置"。 */
export function untilText(target?: string | Date): string {
  if (!target) return "";
  const diff = dayjs(target).diff(dayjs(), "minute");
  if (diff <= 0) return "即将重置";
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return `${h > 0 ? `${h}小时` : ""}${m}分后重置`;
}
