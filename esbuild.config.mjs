/**
 * 生产打包：用 esbuild 把 TS 打成可直接 node 运行的 bundle。
 * 替代开发期的 tsx；输出到 dist/，依赖保持 external(运行时用 node_modules)。
 */
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external", // 不打包 node_modules，运行时解析
  // ESM 下需要为 require/__dirname 等做兼容垫片
  banner: {
    js: "import{createRequire as ___cr}from'module';const require=___cr(import.meta.url);",
  },
  logLevel: "info",
};

await build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/server.mjs" });
await build({ ...common, entryPoints: ["migrations/run.ts"], outfile: "dist/migrate.mjs" });
await build({ ...common, entryPoints: ["migrations/seed.ts"], outfile: "dist/seed.mjs" });
await build({ ...common, entryPoints: ["scripts/cron.ts"], outfile: "dist/cron.mjs" });

console.log("✅ 构建完成: dist/server.mjs, dist/migrate.mjs, dist/seed.mjs, dist/cron.mjs");
