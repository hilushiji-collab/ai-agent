/**
 * ============================================================
 * 图像识别（多模态）辅助 — 2.0
 * ============================================================
 * 把「文字 + 图片」拼成 OpenAI/Qwen-VL 兼容的多模态 content：
 *   [{type:"text",text}, {type:"image_url",image_url:{url}}]
 *
 * MVP 取舍（啊吉 2026-06-25 拍板）：图片**仅用于当轮识别、不持久化**——
 * 给模型的当轮消息带图，但存库/历史仍只存文字（content: string）。
 * 故无需对象存储/OSS；图片走 base64 内联：浏览器 → 后端 → 模型。
 * ============================================================
 */
import { Errors } from "../errors";

const MAX_IMAGES = 4; // 单次最多图片数
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 单图原始上限 ~5MB
const IMAGE_TOKEN_COST = 1024; // 每张图的粗略视觉 token 估值（仅用于预扣，真实用量由上游 usage 对账）

// 仅允许 data URL 形式的常见图片类型
const DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i;

export type VisionPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** 校验图片入参（data URL 格式 + 数量/大小上限）。违规抛 400。 */
export function validateImages(images?: string[]): string[] {
  if (!images || images.length === 0) return [];
  if (images.length > MAX_IMAGES) throw Errors.badRequest(`一次最多上传 ${MAX_IMAGES} 张图片`);
  for (const img of images) {
    if (typeof img !== "string" || !DATA_URL_RE.test(img)) {
      throw Errors.badRequest("图片格式不支持，请上传 png/jpg/webp 等图片");
    }
    // base64 长度 ≈ 原始字节 × 4/3，留点冗余
    if (img.length > Math.ceil(MAX_IMAGE_BYTES * 1.4)) {
      throw Errors.badRequest("单张图片过大（上限约 5MB），请压缩后重试");
    }
  }
  return images;
}

/** 拼装当轮 user 消息内容：有图 → 图文数组（vision）；无图 → 纯文本（零回归）。 */
export function buildUserContent(text: string, images?: string[]): string | VisionPart[] {
  const imgs = validateImages(images);
  if (imgs.length === 0) return text;
  return [
    { type: "text", text },
    ...imgs.map((url) => ({ type: "image_url" as const, image_url: { url } })),
  ];
}

/** 图片的预扣 token 估值（粗略上界；结束后按上游真实 usage 对账多退少补）。 */
export function estimateImageTokens(images?: string[]): number {
  return (images?.length ?? 0) * IMAGE_TOKEN_COST;
}
