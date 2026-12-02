/**
 * Free research source: recent gaming articles from Bing News RSS, with their page text.
 * Needs no API key, so it keeps working when Gemini's search-grounding quota is used up.
 */

export type Article = { title: string; url: string; source: string; date: string; text: string };

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : "";
}

async function get(url: string, ms = 15000): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en" }, signal: AbortSignal.timeout(ms), redirect: "follow" });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

/** Readable paragraph text from an article page (rough, no dependencies). */
function pageText(html: string): string {
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(nav|footer|header|aside|form)[\s\S]*?<\/\1>/gi, " ");
  const paras = [...body.matchAll(/<(p|li|h2|h3)[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((m) => decode(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 40 && !/cookie|subscribe|newsletter|sign up|advertis/i.test(p));
  return paras.join("\n").slice(0, 6000);
}

async function search(query: string): Promise<Omit<Article, "text">[]> {
  const xml = await get(`https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&setlang=en-US&cc=US`);
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const link = tag(m[1], "link");
    let url = link;
    try {
      url = new URL(link).searchParams.get("url") ?? link; // Bing wraps the real link
    } catch {
      /* keep as is */
    }
    return { title: tag(m[1], "title"), url, source: tag(m[1], "News:Source") || new URL(url).hostname, date: tag(m[1], "pubDate") };
  });
}

/** Up to `max` recent articles (with page text) for the queries, newest first, de-duplicated. */
export async function findArticles(queries: string[], max = 6, notTitles: string[] = []): Promise<Article[]> {
  const seen = new Set<string>();
  const found: Omit<Article, "text">[] = [];
  for (const q of queries) {
    try {
      for (const a of await search(q)) {
        const key = a.title.toLowerCase().slice(0, 60);
        if (seen.has(key) || !/gta|grand theft/i.test(a.title)) continue;
        if (notTitles.some((t) => key.includes(t.toLowerCase().slice(0, 30)))) continue;
        seen.add(key);
        found.push(a);
      }
    } catch (e) {
      console.warn(`  news search failed for "${q}": ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  found.sort((a, b) => Date.parse(b.date || "0") - Date.parse(a.date || "0"));
  const out: Article[] = [];
  for (const a of found.slice(0, max * 2)) {
    if (out.length >= max) break;
    try {
      const text = pageText(await get(a.url));
      if (text.length > 600) out.push({ ...a, text });
    } catch {
      /* site blocked us; try the next one */
    }
  }
  return out;
}
