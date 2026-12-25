import type { ChangedFile } from "../github/files";
import { env } from "../env";

// Ekta PR e max koyta file review korbo. Default 40 (env.MAX_FILES diye bodlano jay)
export const MAX_FILES = env.MAX_FILES;

// Shob file er diff mile max koto character LLM ke pathabo. Default 45_000.
// prompt.ts e line number jog hole text proy 15% bare, tai env.MAX_PATCH_CHARS er
// upper bound 60_000 (prompt.ts er cap) rakha hoyeche -- noyto file budget e thakleo prompt e kete jabe.
export const MAX_TOTAL_PATCH_CHARS = env.MAX_PATCH_CHARS;

// Boro PR hole kichu file bad dei. kept = review hobe, dropped = koyta bad gelo
export function fitToBudget(files: ChangedFile[]): { kept: ChangedFile[]; dropped: number } {
  const kept: ChangedFile[] = [];
  let used = 0;

  for (const f of files) {
    // File beshi ba budget shesh: ei file skip, kintu porer chhoto file dhukte pare, tai "continue"
    if (kept.length >= MAX_FILES || used + f.patch.length > MAX_TOTAL_PATCH_CHARS) continue;
    kept.push(f);
    used += f.patch.length;
  }
  return { kept, dropped: files.length - kept.length };
}
