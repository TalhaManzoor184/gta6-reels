import fs from "node:fs/promises";
import { ffmpeg } from "./audio";

/**
 * Clips get a "GTA look" grade: punchy saturation, teal shadows / warm highlights, vignette, sharpening.
 *
 * Free stock video backgrounds from Pixabay (needs PIXABAY_API_KEY; free account).
 * Pixabay content may be used without attribution, including commercially.
 */

type Hit = { id: number; duration: number; tags: string; videos: Record<string, { url: string; width: number; height: number; size: number }> };

const used = new Set<number>(); // no clip twice in one reel

export const GTA_GRADE =
  "eq=saturation=1.3:contrast=1.06:brightness=0.03:gamma=1.05,colorbalance=rs=0.04:bs=0.06:rh=0.06:bh=-0.04,vignette=PI/7,unsharp=5:5:0.5";

/** Any clip → 1080x1920, 30 fps, GTA look, at least `seconds` long (looped if short), no audio. */
export async function prepareClip(src: string, seconds: number, out: string): Promise<void> {
  await ffmpeg([
    "-stream_loop", "-1", "-i", src, "-t", (seconds + 2.5).toFixed(2), "-an",
    "-vf", `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,${GTA_GRADE}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", out,
  ]);
}

/** Your own clips in assets/clips (mp4/mov/webm): used first, each at most once per reel. */
export async function ownClips(dir: string, seconds: number[], outPaths: string[], skip: Set<number>): Promise<(string | null)[]> {
  const files = await fs
    .readdir(dir)
    .then((f) => f.filter((x) => /\.(mp4|mov|webm)$/i.test(x)).sort(() => Math.random() - 0.5))
    .catch(() => [] as string[]);
  const out: (string | null)[] = outPaths.map(() => null);
  let k = 0;
  for (let i = 0; i < outPaths.length && k < files.length; i++) {
    if (skip.has(i)) continue;
    try {
      await prepareClip(`${dir}/${files[k]}`, seconds[i], outPaths[i]);
      out[i] = outPaths[i];
      console.log(`  video ${i + 1}: own clip ${files[k]}`);
    } catch (e) {
      console.warn(`  own clip ${files[k]} failed: ${String((e as Error).message).slice(0, 120)}`);
    }
    k++;
  }
  return out;
}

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
export async function stockVideos(queries: string[], seconds: number[], outPaths: string[], skip = new Set<number>()): Promise<(string | null)[]> {
  const key = process.env.PIXABAY_API_KEY?.trim();
  if (!key) {
    console.log("  PIXABAY_API_KEY not set; skipping stock video backgrounds");
    return queries.map(() => null);
  }
  const results: (string | null)[] = [];
  for (const [i, query] of queries.entries()) {
    let done: string | null = null;
    if (skip.has(i)) {
      results.push(null);
      continue;
    }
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
        await prepareClip(raw, seconds[i], outPaths[i]);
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
