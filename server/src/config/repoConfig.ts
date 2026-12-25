// Per-repo config: repo-r root e ".reviewrc.json" thakle seta pore, validate kore
// review behavior bodlay. File na thakle default e cholbe (fail-open).
//
// Keno env na: env puro deployment er jonno. BergeBot jodi onno repo te install hoy,
// tader "docs/**" ignore korte hobe kintu tomar "server/src/**" na. Eta per-repo jinish,
// ar repo te git-history soho thake — ke kobe ki bodlalo seta dekhа jay.
//
// Example ".reviewrc.json" (repo root e):
//   {
//     "ignorePaths": ["docs/**", "**/*.md"],
//     "extraSensitivePaths": ["prisma/schema.prisma"],
//     "limitComment": false
//   }
//
// Example output:
//   { ignorePaths: ["docs/**", "**/*.md"],
//     extraSensitivePaths: ["prisma/schema.prisma"],
//     limitComment: false }
import { z } from "zod";
import type { Octokit } from "octokit";
import { log } from "../logger";

// File name repo root e — ei naam fixed, onno kichu na
export const CONFIG_PATH = ".reviewrc.json";

// Cache: prottek PR e GitHub API call korle rate limit kharap hoy.
// 5 minute por abar porbe, tai config bodlale 5 min er moddhe effect aste pare.
const CACHE_TTL_MS = 5 * 60_000;

// Schema: sob field optional. Bhul type ashle puro config bad, default cholbe.
// Example valid:  { "ignorePaths": ["docs/**"] }
// Example invalid: { "ignorePaths": "docs/**" }  -> array na, tai default
const schema = z.object({
  // Ei path gulo LLM e jabe na (glob pattern, gitignore er moto).
  // Example: ["docs/**", "**/*.md", "evals/cases/**"]
  ignorePaths: z.array(z.string().min(1)).max(50).default([]),

  // SENSITIVE_PATHS er sathe add hobe — ei file bodlale PR e ⚠️ warning jabe.
  // Example: ["prisma/schema.prisma", "terraform/**"]
  extraSensitivePaths: z.array(z.string().min(1)).max(50).default([]),

  // Monthly limit chhuile PR e "AI review skipped" comment debe kina.
  // false = comment nei (DB row tobu skipped hoy), true = comment dey (default)
  limitComment: z.boolean().default(true),
});

export type RepoConfig = z.infer<typeof schema>;

// File nei / JSON bhul / zod fail — sob khetre ei ta use hobe
export const DEFAULT_REPO_CONFIG: RepoConfig = {
  ignorePaths: [],
  extraSensitivePaths: [],
  limitComment: true,
};

// ---- glob matching (node_modules chara, chhoto rakha hoyeche) ----
// "docs/**"     -> docs/ er shob kichu
// "*.md"        -> jekono folder e .md (slash nei, tai "**/" auto boshe)
// "src/?.ts"    -> src/a.ts, src/b.ts (ek character)
// Compiled regex cache: same pattern bar bar compile korbo na
const globCache = new Map<string, RegExp>();

// Ekta glob ke RegExp banay. Example: "docs/**" -> /^docs\/.*$/
export function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern);
  if (cached) return cached;

  // Slash na thakle jekono depth e match koro: "*.md" -> "**/*.md"
  const full = pattern.includes("/") ? pattern : `**/${pattern}`;

  let out = "";
  for (let i = 0; i < full.length; i++) {
    const ch = full[i]!;
    if (ch === "*") {
      if (full[i + 1] === "*") {
        // "**/" -> shob folder, "**" (shesh e) -> shob kichu
        out += ".*";
        i++;
        if (full[i + 1] === "/") i++;
      } else {
        // ek file/folder name er moddhe jekono kichu, "/" cross korbe na
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      // regex special char gulo escape koro (. + ( ) { } [ ] etc.)
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }

  const re = new RegExp(`^${out}$`);
  globCache.set(pattern, re);
  return re;
}

// Ekta file path kono glob list er moddhe pore kina.
// Example: matchesAnyGlob("docs/guide/intro.md", ["docs/**"]) -> true
//          matchesAnyGlob("src/auth.ts", ["docs/**"])           -> false
export function matchesAnyGlob(fileName: string, patterns: string[]): boolean {
  return patterns.some((p) => globToRegExp(p).test(fileName));
}

// repo -> config cache (repo rename hole-o problem nei, key owner/repo)
const cache = new Map<string, { config: RepoConfig; at: number }>();

// Repo-r ".reviewrc.json" pore validated config dey. Kokhono throw kore na (fail-open).
//
// Guruttopurno: file ta DEFAULT BRANCH theke pora hoy, PR er head theke na.
// Keno: keu nijer PR e ".reviewrc.json" e ignorePaths: ["**"] diye nijer review
// bondho korte parto. Default branch er version tai trusted.
//
// Example call:
//   const config = await loadRepoConfig(octokit, "SnigdhaDatta", "BergeBot");
//   config.ignorePaths -> []
export async function loadRepoConfig(
  octokit: Octokit,
  owner: string,
  repo: string,
): Promise<RepoConfig> {
  const key = `${owner}/${repo}`.toLowerCase();

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.config;

  let config = DEFAULT_REPO_CONFIG;

  try {
    // ref na dile GitHub default branch er version dey — etai amra chai
    const res = await octokit.rest.repos.getContent({ owner, repo, path: CONFIG_PATH });
    const file = res.data;

    // Folder holeo array ashte pare, file na hole config nei
    if (Array.isArray(file) || file.type !== "file") {
      throw new Error(`${CONFIG_PATH} is not a regular file`);
    }

    // content base64 e ashe. Example: "eyJpZ25vcmVQYXRocyI6W119" -> "{...}"
    const raw = Buffer.from(
      file.content,
      file.encoding === "base64" ? "base64" : "utf8",
    ).toString("utf8");

    const parsed = schema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      config = parsed.data;
    } else {
      // Example warn: "owner/repo: invalid .reviewrc.json, using defaults"
      log.warn(
        { owner, repo, configPath: CONFIG_PATH, details: z.prettifyError(parsed.error) },
        "Invalid .reviewrc.json, using defaults",
      );
    }
  } catch (err) {
    // 404 = file nei, eta normal (sob repo te config thakbe na)
    // Onno error (rate limit, network) = warn kore default e choli
    const status = (err as { status?: number }).status;
    if (status !== 404) {
      // Puro error object na, shudhu message — body/token log e jeno na jay
      // Example: "owner/repo: could not load .reviewrc.json: JSON Parse error: Expected '}'"
      const reason = err instanceof Error ? err.message : String(err);
      log.warn({ owner, repo, configPath: CONFIG_PATH, reason }, "Could not load .reviewrc.json");
    }
  }

  cache.set(key, { config, at: Date.now() });
  return config;
}

// Test/dev er jonno cache clear (production flow e dorkar nei)
export function clearRepoConfigCache() {
  cache.clear();
}
