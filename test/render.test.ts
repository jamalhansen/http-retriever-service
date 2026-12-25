import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeBrowser, fetchRendered } from "../src/render.js";

// Regression 2026-12-05: a page that never goes network-idle was discarded
// after it had loaded. "/busy" keeps requests in flight for good.
describe("fetchRendered", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/never") return; // left open on purpose
      res.setHeader("Content-Type", "text/html");
      res.end(`<body><p id="p"></p><script>
        fetch("/never"); setTimeout(() => { document.getElementById("p").textContent = "rendered by script"; }, 100);
      </script></body>`);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await closeBrowser();
    server.closeAllConnections();
    server.close();
  });

  it("returns a page whose network never goes idle", async () => {
    const result = await fetchRendered(`${base}/busy`, 5_000, 500);
    expect(result.errorMessage).toBeNull();
    expect(result.html).toContain("rendered by script</p>");
  }, 15_000);
});
