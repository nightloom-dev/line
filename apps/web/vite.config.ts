import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const toolsPort = process.env.TOOLS_PORT ?? "5302";

export default defineConfig({
  plugins: [react()],
  server: { port: 5281, strictPort: true, proxy: { "/api/tools": `http://127.0.0.1:${toolsPort}` } },
  preview: { port: 5281, strictPort: true },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});
