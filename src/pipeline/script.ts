import { GoogleGenAI } from "@google/genai";
import fs from "node:fs/promises";
import { config, req } from "./config";
import type { HistoryEntry } from "./history";
import { FORMATS, ReelScript, type Format } from "./reel";
import { shouldFallBack, withRetry } from "./retry";
import { findArticles } from "./web";

const REEL_SCHEMA = {
  type: "object",
  required: ["title", "description", "tags", "topic", "format", "hook", "scenes", "question", "sources"],
  properties: {
    title: {
      type: "string",
      description: "YouTube Shorts title, max 70 characters. Curiosity-driven but truthful, includes 'GTA 6', ends with one emoji. e.g. '3 GTA 6 Tricks Nobody Told You 🤫'.",
    },
    description: { type: "string", description: "2–3 sentences summarising the reel. No links." },
    tags: { type: "array", items: { type: "string" }, description: "6–12 search tags." },
    topic: { type: "string", description: "The single idea of this reel in a few words." },
    format: { type: "string", enum: [...FORMATS] },
    hook: {
      type: "string",
      description: "Big on-screen text from the first frame, max 30 characters, e.g. '3 TRICKS NOBODY TOLD YOU', 'SECRET MONEY TRICK', 'YOU MISSED THIS'.",
    },
    scenes: {
      type: "array",
      description: "4–6 scenes in order. Total spoken words 50–80 so the reel is 18–30 seconds.",
      items: {
        type: "object",
        required: ["line", "onscreen", "visual", "stock"],
        properties: {
          line: { type: "string", description: "Voiceover sentence, 6–18 words, punchy spoken English, second person ('you') where it fits." },
          onscreen: { type: "string", description: "Big text on screen, max 24 characters: the key word, number or action of the line." },
          badge: { type: "string", description: "Only for list items: '#1', '#2', '#3' (or 'TIP', 'SECRET'). Omit for hook and outro scenes." },
          counter: {
            type: "object",
            description: "Optional. Only when the scene's key fact is one big number worth animating.",
            required: ["to"],
            properties: { to: { type: "number" }, prefix: { type: "string" }, suffix: { type: "string" } },
          },
          visual: {
            type: "string",
            description:
              "AI image prompt: a GENERIC cinematic shot that fits the line (neon tropical city, unbranded sports car, beach boulevard, police lights at night, cash stack, swamp airboat, gamer setup). No game characters, logos, text, real brands or screenshots.",
          },
          stock: {
            type: "string",
            description: "2–3 plain English words to search a stock VIDEO library for this scene, e.g. 'miami night city', 'sports car drifting', 'police lights night', 'money counting', 'swamp airboat', 'gamer controller'.",
          },
        },
      },
    },
    question: { type: "string", description: "Comment-bait question shown and spoken at the end, max 40 characters, e.g. 'Which one did you know?', 'Did you find #3?'. No character names." },
    sources: { type: "array", items: { type: "string" }, description: "Article URLs from the research notes that back the facts used." },
  },
} as const;

function ai() {
  return new GoogleGenAI({ apiKey: req("GEMINI_API_KEY") });
}

async function generate(build: (model: string) => Promise<{ text?: string }>, label: string): Promise<string> {
  const call = (model: string) => withRetry(`${label} (${model})`, () => build(model), 3);
  let res;
  try {
    res = await call(config.geminiTextModel);
  } catch (err) {
    if (!shouldFallBack(err) || !config.geminiTextFallback) throw err;
    console.warn(`  ${config.geminiTextModel} is busy or out of quota; using ${config.geminiTextFallback}`);
    res = await call(config.geminiTextFallback);
  }
  if (!res.text) throw new Error(`Gemini returned no text for ${label}.`);
  return res.text;
}

/** Tricks and secrets get most days now: they are what GTA viewers search and share. */
function pickFormat(history: HistoryEntry[]): Format {
  const last = history[history.length - 1]?.format;
  // POV comedy needs real moving footage, so it is only picked when stock video is available.
  const pov = process.env.PIXABAY_API_KEY?.trim() ? 4 : 0;
  const weights: Record<Format, number> = { tricks: 4, secrets: 3, pov, news: 2, facts: 1, theory: 1, comparison: 1, tips: 0 };
  const pool = FORMATS.flatMap((f) => (f === last && f !== "tricks" ? [] : Array<Format>(weights[f]).fill(f)));
  return pool[Math.floor(Math.random() * pool.length)];
}

const QUERIES: Record<Format, string[]> = {
  tricks: ["GTA 6 tips and tricks", "GTA 6 hidden mechanics", "GTA 6 tips you didn't know", "GTA 6 beginner tips"],
  secrets: ["GTA 6 easter eggs", "GTA 6 secrets hidden", "GTA 6 secret locations", "GTA 6 hidden details"],
  news: ["GTA 6 news", "GTA 6 update", "Rockstar GTA 6"],
  facts: ["GTA 6 details", "GTA 6 map Leonida", "GTA 6 record"],
  theory: ["GTA 6 fan theory", "GTA 6 community discovered"],
  comparison: ["GTA 6 vs GTA 5", "GTA 6 Vice City comparison"],
  tips: ["GTA 6 tips"],
  pov: [],
};

const RULES = `Use ONLY what the source text says. Never invent a trick, button combo, location, cheat, number or date.
Tricks must be legit gameplay tips, hidden mechanics or easter eggs. No cheats, glitches/exploits for online money, mods or piracy.
Fan theories must be called theories. No story-ending spoilers.`;

/** Step 1: research notes. Free news articles first, then Gemini search grounding, then evergreen facts. */
async function research(format: Format, history: HistoryEntry[]): Promise<{ notes: string; format: Format }> {
  const today = new Date().toISOString().slice(0, 10);
  const done = history.slice(-40).map((h) => `- ${h.topic} (${h.title})`).join("\n") || "- none yet";

  // POV comedy is jokes, not facts: no research needed, only a fresh angle.
  if (format === "pov") {
    const ideas = [
      "your first 10 minutes in GTA 6", "you finally get a sports car in GTA 6", "you try to obey traffic laws in GTA 6",
      "a 5-star wanted level in Vice City", "you go to the beach in GTA 6 to relax", "the police in GTA 6 when you jaywalk once",
      "you spend all your money in GTA 6 on day one", "you try to take a selfie in Vice City", "NPC drivers in GTA 6",
      "you said 'one more mission' at 2 AM", "you crash the car you just bought", "you try to escape the cops on foot",
    ].filter((i) => !done.includes(i));
    const angle = ideas[Math.floor(Math.random() * ideas.length)] ?? "a normal day in Vice City";
    return {
      notes: `Comedy reel. Angle: "POV: ${angle}". Relatable gamer humour about open-world crime-game life in sunny,
chaotic Vice City / Leonida (a Florida-like state). It is a joke reel, not news: do NOT state any game facts,
mechanics, numbers, dates or features as real. No character names, no story spoilers.`,
      format,
    };
  }

  // 1) Recent articles from gaming sites (no API quota needed for the search itself).
  const articles = await findArticles(QUERIES[format], 6);
  console.log(`  news articles with text: ${articles.length}${articles.length ? ` (${articles.map((a) => a.source).join(", ")})` : ""}`);
  if (articles.length >= 2) {
    const corpus = articles.map((a, i) => `[${i + 1}] ${a.title} — ${a.source}, ${a.date}\n${a.url}\n${a.text}`).join("\n\n---\n\n");
    const prompt = `Today is ${today}. You research ONE topic for a GTA 6 Shorts channel. Format: ${format}.
Topics already covered recently (pick something clearly different):
${done}

From the articles below, pick the strongest ${format === "tricks" ? "3 tricks/tips that viewers can use right away" : format === "secrets" ? "2–3 hidden secrets or easter eggs" : "topic"}.
Return research notes: the topic, the concrete details (exactly as the articles say), and the article URL for each.
${RULES}

<articles>
${corpus}
</articles>`;
    try {
      return { notes: await generate((model) => ai().models.generateContent({ model, contents: prompt, config: { temperature: 0.5 } }), "research"), format };
    } catch (err) {
      if (!shouldFallBack(err)) throw err;
    }
  }

  // 2) Gemini with Google Search grounding.
  try {
    const prompt = `Today is ${today}. You research topics for a daily GTA 6 (Grand Theft Auto VI) Shorts channel. Format: ${format}.
Topics already covered (pick something different):
${done}
Search the web and find ONE strong topic for this format with the newest information. Return research notes:
the topic, 4–8 concrete verified details, and the source (outlet + URL) for each.
${RULES}`;
    return {
      notes: await generate(
        (model) => ai().models.generateContent({ model, contents: prompt, config: { tools: [{ googleSearch: {} }], temperature: 0.7 } }),
        "research (search)",
      ),
      format,
    };
  } catch (err) {
    if (!shouldFallBack(err)) throw err;
  }

  // 3) No sources at all: only stable, well-known facts. Tricks/secrets need sources, so switch format.
  const safe: Format = format === "tricks" || format === "secrets" || format === "news" ? "facts" : format;
  console.warn(`  No web sources today; writing a "${safe}" reel from well-known facts.`);
  if (process.env.GITHUB_ACTIONS) console.log("::warning title=No web sources::News feeds and search grounding both unavailable; reel uses well-known facts.");
  const offline = `You prepare notes for a GTA 6 (Grand Theft Auto VI) Shorts channel. Web search is unavailable today.
Pick ONE evergreen topic for the format "${safe}" that is NOT in this list:
${done}
Use only facts officially announced by Rockstar Games / Take-Two or widely and consistently reported (setting, the state of Leonida
and its places, trailer view records, the GTA series' history, sales records of earlier games).
NEVER mention release dates, release windows, delays, platforms, prices, editions or "coming soon". No rumours as facts.
Return the topic, 4–8 facts, and the outlet or official source each is known from.`;
  return { notes: await generate((model) => ai().models.generateContent({ model, contents: offline, config: { temperature: 0.6 } }), "research (offline)"), format: safe };
}

/** Step 2: turn the notes into a reel script (strict JSON). */
async function writeFromNotes(notes: string, format: Format): Promise<unknown> {
  const brief = await fs.readFile(config.paths.brief, "utf8");
  const shape =
    format === "pov"
      ? `Structure: a funny escalating POV story in 5–6 scenes. Scene 1 hook = "POV: ..." (hook text max 30 chars).
Each next scene is one beat that escalates the chaos (calm → small mistake → bigger mess → absurd peak), short punchy
lines (5–12 words) like a meme. Last scene = the punchline. onscreen text = the beat in 2–4 words.
stock: concrete, filmable 2–3 word searches for REAL footage (e.g. "miami traffic", "police car lights", "palm tree street",
"sports car night", "beach crowd", "flamingo", "alligator", "car wash", "helicopter city"). No badges, no counters.`
      : format === "tricks" || format === "secrets"
      ? `Structure: scene 1 = hook ("3 GTA 6 ${format === "tricks" ? "tricks" : "secrets"} you NEED to know" style, no badge),
then one scene per item with badge "#1", "#2", "#3" (make #3 the best one, or count down #3 → #1),
last scene = short punchline that sets up the question. 5–6 scenes.`
      : "Structure: scene 1 = hook with the most surprising detail, then one detail per scene, last scene = strong line that sets up the question. 4–6 scenes.";
  const prompt = `You write daily vertical Shorts/Reels for a faceless GTA 6 channel. Viewers swipe in 1 second if it's boring:
every line must be a payoff, no filler, no "in this video".

<channel_brief>
${brief}
</channel_brief>

<research_notes>
${notes}
</research_notes>

Write today's reel (format: ${format}) using ONLY details in the research notes.
${shape}
- 50–80 spoken words total. Numbers in the voiceover are written as words a narrator says naturally.
- onscreen text is short and big, not a copy of the line.
- Use counter only for a single big number.
- visual and stock follow the copyright rules in the brief exactly (generic scenes, no game characters or logos).
- question: a short comment-bait question (no character names).
Return JSON matching the schema.`;
  const text = await generate(
    (model) =>
      ai().models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: "application/json", responseJsonSchema: REEL_SCHEMA, temperature: 0.9 },
      }),
    "script",
  );
  return JSON.parse(text);
}

export async function writeReel(history: HistoryEntry[]): Promise<{ script: ReelScript; notes: string }> {
  const picked = pickFormat(history);
  console.log(`  format: ${picked}`);
  const { notes, format } = await research(picked, history);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const parsed = ReelScript.safeParse(await writeFromNotes(notes, format));
      if (parsed.success) return { script: parsed.data, notes };
      console.warn(`Script attempt ${attempt} failed validation:`, parsed.error.issues.slice(0, 3));
    } catch (e) {
      if (attempt === 3) throw e;
      console.warn(`Script attempt ${attempt} failed:`, String(e).slice(0, 300));
    }
  }
  throw new Error("Could not get a valid reel script after 3 attempts.");
}
