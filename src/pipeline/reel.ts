import { z } from "zod";

/** One scene = one voiceover line with its own background and big on-screen text. */
export const FORMATS = ["tricks", "secrets", "pov", "news", "facts", "theory", "comparison", "tips"] as const;
export type Format = (typeof FORMATS)[number];

export const Scene = z.object({
  line: z.string().min(3).max(220),
  onscreen: z.string().min(1).max(40),
  badge: z.string().max(8).nullable().optional(),
  /** Optional animated number, e.g. { to: 40000000000, prefix: "", suffix: "" }. */
  counter: z
    .object({
      to: z.number(),
      from: z.number().optional(),
      prefix: z.string().max(4).optional(),
      suffix: z.string().max(12).optional(),
    })
    .nullable()
    .optional(),
  visual: z.string().min(5).max(400),
  stock: z.string().max(60).optional(),
});

export const ReelScript = z.object({
  title: z.string().min(5).max(100),
  description: z.string().min(10).max(1500),
  tags: z.array(z.string()).min(3).max(15),
  topic: z.string().min(3).max(160),
  format: z.enum(FORMATS),
  hook: z.string().min(3).max(40),
  scenes: z.array(Scene).min(3).max(7),
  question: z.string().max(60).optional(),
  sources: z.array(z.string()).max(8).default([]),
});

export type ReelScript = z.infer<typeof ReelScript>;
export type SceneT = z.infer<typeof Scene>;

/** What the Python renderer receives. Times in seconds on the final timeline. */
export type RenderSpec = {
  hook: string;
  cta: string;
  question?: string;
  total: number;
  voice: string;
  music?: string;
  scenes: {
    start: number;
    end: number;
    line: string;
    onscreen: string;
    counter?: { from: number; to: number; prefix: string; suffix: string } | null;
    image?: string | null;
    /** Stock video clip (already 1080x1920, at least as long as the scene). Wins over image. */
    video?: string | null;
    badge?: string | null;
    question?: boolean;
    /** Character art: text moves to the lower part of the frame so faces stay visible. */
    character?: boolean;
    words: { text: string; start: number; end: number }[];
  }[];
};
