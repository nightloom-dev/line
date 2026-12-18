import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const toolsPort = process.env.TOOLS_PORT ?? "5302";
const callPort = process.env.CALL_PORT ?? "5303";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5281,
    strictPort: true,
    proxy: {
      "/api/tools": `http://127.0.0.1:${toolsPort}`,
      "/ws/call": { target: `ws://127.0.0.1:${callPort}`, ws: true },
    },
  },
  preview: { port: 5281, strictPort: true },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});
