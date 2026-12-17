import { defineConfig } from "@playwright/test";
import { createServer, type AddressInfo } from "node:net";

// The e2e never reaches a tools service (and so never Monid): the dev proxy points at a port picked free
// here and left closed, so Scout runs on its demo data.
const closedPort = await new Promise<number>((resolve) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address() as AddressInfo;
    server.close(() => resolve(port));
  });
});

export default defineConfig({
  testDir: "e2e",
  use: { baseURL: "http://localhost:5281" },
  webServer: {
    command: "npm run dev",
    url: "http://localhost:5281",
    reuseExistingServer: false,
    env: { TOOLS_PORT: String(closedPort) },
  },
});
