import { chromium, type Browser } from "playwright";

let sharedBrowser: Browser | null = null;

/**
 * One warm Chromium instance shared across every request -- the actual
 * resource-duplication win over running Playwright per-tool: each caller no
 * longer pays a fresh browser cold-start.
 */
async function getBrowser(): Promise<Browser> {
  if (!sharedBrowser || !sharedBrowser.isConnected()) {
    // --disable-gpu: headless Chromium's default ("new headless") mode still
    // touches GPU compositing paths unless told not to. The artist-agent
    // launchd/Metal investigation this week found launchd-spawned GPU work
    // hangs indefinitely with near-zero CPU, root cause unconfirmed but
    // reproducible on demand. This service will run under launchd once its
    // LaunchAgent exists, so avoiding GPU compositing here isn't optional --
    // it's the same category of risk that cost a week to diagnose once.
    sharedBrowser = await chromium.launch({ headless: true, args: ["--disable-gpu"] });
  }
  return sharedBrowser;
}

export async function closeBrowser(): Promise<void> {
  if (sharedBrowser) {
    await sharedBrowser.close();
    sharedBrowser = null;
  }
}

export interface RenderResult {
  html: string | null;
  errorMessage: string | null;
}

/**
 * Waits for the document, then gives scripts a bounded time to settle and
 * takes whatever is there. Waiting for "networkidle" as the condition for
 * success threw away pages that had loaded: sites with constant ad or
 * analytics traffic never go idle (HBR, 2026-12-05: readable in 3.5 s,
 * discarded at 20 s).
 */
export async function fetchRendered(url: string, timeoutMs = 20_000, settleMs = 5_000): Promise<RenderResult> {
  let context;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({
      userAgent: "Mozilla/5.0 (compatible; http-retriever-service/0.1; local-first personal tool)",
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    await page.waitForLoadState("networkidle", { timeout: settleMs }).catch(() => undefined);
    const html = await page.content();
    return { html, errorMessage: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { html: null, errorMessage: message };
  } finally {
    await context?.close();
  }
}
