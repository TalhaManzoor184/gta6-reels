import fs from "node:fs/promises";
import { ffmpeg } from "./audio";

/**
 * Free stock video backgrounds from Pixabay (needs PIXABAY_API_KEY; free account).
 * Pixabay content may be used without attribution, including commercially.
 */

type Hit = { id: number; duration: number; tags: string; videos: Record<string, { url: string; width: number; height: number; size: number }> };

const used = new Set<number>(); // no clip twice in one reel

async function searchVideos(key: string, q: string): Promise<Hit[]> {
  const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&per_page=30&safesearch=true&order=popular`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Pixabay ${res.status}: ${(await res.text()).slice(0, 120)}`);
  return ((await res.json()) as { hits: Hit[] }).hits ?? [];
}

/** Simplify a query step by step: "miami night city skyline" → "miami night city" → "miami night". */
function variants(q: string): string[] {
  const words = q.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let n = Math.min(words.length, 4); n >= 1; n--) out.push(words.slice(0, n).join(" "));
  return [...new Set([...out, "neon city night", "sports car night"])];
}

/**
 * Download a clip for each scene and turn it into a 1080x1920 30 fps clip of at least `seconds[i]`
 * (looped if short). Never fatal: returns null where nothing usable was found.
 */
export async function stockVideos(queries: string[], seconds: number[], outPaths: string[]): Promise<(string | null)[]> {
  const key = process.env.PIXABAY_API_KEY?.trim();
  if (!key) {
    console.log("  PIXABAY_API_KEY not set; skipping stock video backgrounds");
    return queries.map(() => null);
  }
  const results: (string | null)[] = [];
  for (const [i, query] of queries.entries()) {
    let done: string | null = null;
    for (const q of variants(query)) {
      try {
        const hits = (await searchVideos(key, q)).filter((h) => !used.has(h.id) && h.duration >= 4);
        if (!hits.length) continue;
        const hit = hits[Math.floor(Math.random() * Math.min(6, hits.length))];
        const file = hit.videos.medium?.url ? hit.videos.medium : hit.videos.small ?? hit.videos.large;
        if (!file?.url) continue;
        const raw = outPaths[i].replace(/\.mp4$/, ".src.mp4");
        const res = await fetch(file.url, { signal: AbortSignal.timeout(60000) });
        if (!res.ok) continue;
        await fs.writeFile(raw, Buffer.from(await res.arrayBuffer()));
        const len = (seconds[i] + 2.5).toFixed(2); // + room for the follow card on the last scene
        await ffmpeg([
          "-stream_loop", "-1", "-i", raw, "-t", len, "-an",
          "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,eq=saturation=1.25:contrast=1.08",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", outPaths[i],
        ]);
        await fs.rm(raw, { force: true });
        used.add(hit.id);
        console.log(`  video ${i + 1}: "${q}" → pixabay #${hit.id}`);
        done = outPaths[i];
        break;
      } catch (e) {
        console.warn(`  video ${i + 1} ("${q}"): ${String((e as Error).message).slice(0, 120)}`);
      }
    }
    results.push(done);
  }
  return results;
}
