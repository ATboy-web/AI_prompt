/** 独立开发/测试服务入口：node --import tsx src/server/dev.ts（或编译后运行） */
import path from "node:path";
import { startServer } from "./index";

const root = process.cwd();

async function main() {
  const port = Number(process.env.PORT || 3001);
  const dataDir = process.env.DATA_DIR || path.join(root, "data");
  const templatesDir = process.env.TEMPLATES_DIR || path.join(root, "src/server/templates");
  const publicDir = process.env.PUBLIC_DIR || path.join(root, "dist/web");
  const server = await startServer({
    host: process.env.HOST || "127.0.0.1",
    port,
    dataDir,
    publicDir,
    templatesDir,
    logLevel: process.env.LOG_LEVEL || "info",
    mockLlm: process.env.MOCK_LLM === "1",
    autoSeedLibrary: true,
    mockSearch: process.env.MOCK_SEARCH === "1",
  });
  console.log(`[dev] server ready at ${server.url}`);
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("[dev] server failed:", e);
  process.exit(1);
});
