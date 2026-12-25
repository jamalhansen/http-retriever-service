import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";

export interface ExtractedArticle {
  title: string;
  description: string;
  content: string;
  author: string;
  publishedDate: string;
}

const EMPTY: ExtractedArticle = { title: "", description: "", content: "", author: "", publishedDate: "" };

function metaContent(doc: Document, selector: string): string {
  return doc.querySelector(selector)?.getAttribute("content")?.trim() ?? "";
}

/**
 * Extracts title/description/author/date from <meta> tags (og:*, standard
 * fallbacks), the same priority order as local_first_common.html.extract_metadata.
 */
function extractMetaOnly(doc: Document): Pick<ExtractedArticle, "title" | "description" | "author" | "publishedDate"> {
  const title = metaContent(doc, 'meta[property="og:title"]') || doc.querySelector("title")?.textContent?.trim() || "";
  const description =
    metaContent(doc, 'meta[property="og:description"]') || metaContent(doc, 'meta[name="description"]');
  const author = metaContent(doc, 'meta[name="author"]') || metaContent(doc, 'meta[property="article:author"]');
  const publishedDate =
    metaContent(doc, 'meta[property="article:published_time"]') ||
    metaContent(doc, 'meta[itemprop="datePublished"]');
  return { title, description, author, publishedDate };
}

// Twice the "thin" bar: a longer extraction is unlikely to be a stray block.
const DOUBTFUL_CONTENT_CHARS = 2_400;

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * Catches Readability choosing the wrong block. The page's own description
 * usually quotes the start of the article, so if that text is on the page but
 * not in what Readability chose, and the choice is short and under half of the
 * page, return the smallest element that holds it and is longer than the choice.
 * Found 2026-12-20: a Thread Reader page yielded an unrelated promoted thread
 * of 1,426 characters, long enough to pass as "ok".
 *
 * Long choices are left alone: on 115 recent pages (2026-12-24) the rule also
 * fired on a few good extractions whose description was a site tagline or
 * summary, and every one of those was over the limit.
 *
 * Must run on a document Readability has not touched, since parse() mutates it.
 * Returns "" when there is nothing to correct.
 */
export function describedBlock(doc: Document, description: string, chosen: string): string {
  // Drop a leading "@handle: " and the last words, which are often cut mid-word.
  const quotesPost = /^@\w+:\s/.test(squash(description));
  const probe = squash(description).replace(/^@\w+:\s*/, "").slice(0, 60);
  if (probe.length < 40 || squash(chosen).includes(probe)) return "";
  // "@handle: text" is a quotation, never a tagline, so there length proves nothing.
  if (!quotesPost && chosen.length > DOUBTFUL_CONTENT_CHARS) return "";

  doc.querySelectorAll("script, style, noscript, template").forEach((el) => el.remove());
  const chosenLength = squash(chosen).length;
  const pageText = squash(doc.body?.textContent ?? "");
  if (!pageText.includes(probe) || (!quotesPost && chosenLength * 2 >= pageText.length)) return "";

  let best: Element = doc.body;
  for (;;) {
    const next = Array.from(best.children).find((child) => {
      const text = squash(child.textContent ?? "");
      return text.length > (quotesPost ? EMPTY_CONTENT_CHARS + probe.length : chosenLength) && text.includes(probe);
    });
    if (!next) break;
    // One post in a run of posts: the thread is the container, not its opening.
    const inRun = Array.from(best.children).some(
      (child) => child !== next && next.className !== "" && child.className === next.className && squash(child.textContent ?? "") !== "",
    );
    if (inRun) break;
    best = next;
  }
  return best === doc.body ? "" : (best.textContent ?? "").trim();
}

/**
 * Full extraction: real Mozilla Readability for main-content cleanup (the
 * actual Firefox Reader View algorithm -- the whole reason this service is
 * TypeScript rather than Python's hand-rolled BeautifulSoup heuristic),
 * plus <meta>-tag metadata the Readability output doesn't carry.
 */
export function extractArticle(html: string, url: string): ExtractedArticle {
  const dom = new JSDOM(html, { url });
  const meta = extractMetaOnly(dom.window.document);

  let content = "";
  try {
    const reader = new Readability(dom.window.document as unknown as Document);
    const parsed = reader.parse();
    content = parsed?.textContent?.trim() ?? "";
    content = describedBlock(new JSDOM(html, { url }).window.document, meta.description, content) || content;
    if (!meta.title && parsed?.title) {
      meta.title = parsed.title;
    }
    if (!meta.description && parsed?.excerpt) {
      meta.description = parsed.excerpt;
    }
  } catch {
    // Untrusted third-party HTML -- any Readability failure degrades to meta-only, never throws.
    content = "";
  }

  return { ...meta, content };
}

// Genuinely nothing usable -- a captcha/login/JS-required wall, not a short
// article. Below this even a real title doesn't make the extraction worth
// anything.
const EMPTY_CONTENT_CHARS = 50;

// Matches content-discovery-agent's own THIN_BODY_CHARS bar so both sides
// agree on what "thin" means, rather than silently disagreeing about the
// number that decides whether an item is worth a second, more expensive
// attempt. Below this is more likely navigation chrome than article prose.
export const THIN_CONTENT_CHARS = 1_200;

export type ExtractionQuality = "ok" | "thin" | "empty";

/**
 * The render-fallback trigger: true whenever there isn't enough real content
 * yet, regardless of title. Found live 2026-09-20: the old check required
 * `!article.title` too, and LessWrong, Alignment Forum, and X all serve a
 * real <title> tag even when the article body needs JS to render -- that
 * condition let exactly those pages through as "good enough" at 49-288
 * characters of nav chrome, and the render this service has available never
 * ran for them.
 */
export function isThin(article: ExtractedArticle): boolean {
  return article.content.length < THIN_CONTENT_CHARS;
}

/**
 * Quality tier of the best extraction attempt (plain fetch or, if that was
 * thin, the rendered retry) -- what a caller checks to decide whether to
 * keep, flag, or discard a result. "empty" means essentially nothing was
 * recovered even after a real browser render (a genuine dead end, not just
 * a short article); "thin" means real but likely-incomplete content --
 * still usable, just flagged; "ok" means a normal article body.
 */
export function assessQuality(article: ExtractedArticle): ExtractionQuality {
  if (article.content.length < EMPTY_CONTENT_CHARS) return "empty";
  if (article.content.length < THIN_CONTENT_CHARS) return "thin";
  return "ok";
}

export { EMPTY as EMPTY_ARTICLE };
