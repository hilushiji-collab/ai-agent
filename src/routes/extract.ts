/** 结构化抽取路由。 */
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../middleware/validate";
import { extract } from "../services/extract.service";

export const extractRouter = Router();

const schema = z.object({
  text: z.string().min(1, "text 不能为空"),
  // schema 可选：自定义要抽取的字段，如 { name:"string", age:"number" }
  schema: z.record(z.string()).optional(),
});

extractRouter.post("/extract", validateBody(schema), async (req, res) => {
  const result = await extract(req.body.text, req.body.schema);
  res.json(result);
});
