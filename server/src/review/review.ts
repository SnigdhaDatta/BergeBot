// Ei file ta holo asol LLM call. Ei porjonto shob kichu text format chilo,
// ekhane prothom bar Gemini ke call kora hoy.
import { generateText, Output } from "ai";
import type { ChangedFile } from "../github/files";
import { ReviewSchema, type Review } from "./schema";
import { SYSTEM_PROMPT, buildPrompt } from "./prompt";
import { model } from "./llm";
import { env } from "../env";
import type { RelatedChunk } from "./related";
import { filterFindings } from "./filter";


// Input:
//   title = PR er title, example: "Fix race in token refresh"
//   files = changed file list, example:
//     [{ fileName: "src/auth.ts", status: "modified", patch: "@@ ..." }]
//
// Output: ReviewResult (review + koto toka laglo tar hisab)
//   {
//     review: { summary: "This PR fixes ...", findings: [{ file, line, severity, ... }] },
//     model: "gemini-3.5-flash-lite",
//     inputTokens: 15230,
//     outputTokens: 480
//   }
//
// Keno Review er bodole ReviewResult: M6 te DB row e model naam ar token
// usage rakhte hoi. Ei tinta jinis Review schema er bhitor nei (seta LLM er
// uttor, ei gulo SDK er metadata), tai wrapper object e phiriye dei.

export type ReviewResult = {
  review: Review;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
}; // Review er sathe model naam ar token usage o pherot dey (DB te rakhar jonno)

export async function reviewPullRequest(
  title: string,
  files: ChangedFile[],
  relatedCode: RelatedChunk[] = []
): Promise<ReviewResult> {
  // generateText = AI SDK er main call. Eta Gemini ke prompt pathay
  // ar answer niye ashe. `usage` er modhe token count thake.
  const { output, usage } = await generateText({
    // model = "./llm" theke ashe (google + env.GEMINI_MODEL).
    // Ekhane API key ba model name hardcode kora hoy na,
    // sob env.ts diye validate kora thake.
    model,
    temperature: 0, // deterministic output (same prompt always same answer) , donot give random answer and always choose the one with max confidence score to gurentee acurracy and recall value also remains good and not compromised

    // Output.object mane: LLM ke bolo "JSON e uttor dao, ar ei zod schema
    // moto hote hobe". SDK nijei JSON parse kore, zod diye check kore.
    // Bhul format ashle SDK nijei retry kore.
    //
    // Example valid answer:
    //   { summary: "Adds null check", findings: [{ file: "src/auth.ts", line: 13, ... }] }
    output: Output.object({ schema: ReviewSchema }),

    // system = fixed rules. Ei text protibar same thake (prompt.ts e ache).
    // Example rule: "Report only real problems... at most 5 findings".
    system: SYSTEM_PROMPT,

    // prompt = dynamic data for ei PR. buildPrompt title + numbered diffs
    // joda kore banay.
    // Example:
    //   <pr_title>Fix race</pr_title>
    //   <file path="src/auth.ts" status="modified">
    //     12  ...
    //     13 +...
    //   </file>
    //   <related_code>
    //     // Some related code from the default branch
    //   </related_code>
    prompt: buildPrompt(title, files, relatedCode),

    // 90s er moddhe uttor na ele chhere dei — noyto ekta atke thaka call worker block kore rakhe
    // (env.LLM_TIMEOUT_MS diye bodlano jay, default 90_000)
    abortSignal: AbortSignal.timeout(env.LLM_TIMEOUT_MS),
  });

  return {
    // Prompt e "max 5" bolechi, kintu LLM bhule 7 ta dite pare.
    // Tai code e abar kete dei - prompt er upor bhorosha na kore.
    //
    // Example: output.findings length 7 -> 5 ta rakha hoy
    //          output.summary jemon ache temon thake
    review: { ...output, findings: filterFindings(output.findings, 5) },

    // DB te kon model review ta koreche seta rakhi. Example: "gemini-3.5-flash-lite"
    model: env.GEMINI_MODEL,

    // Token usage. Kono provider na dile undefined ashte pare, tai null kore dei
    // (DB column nullable). Example: inputTokens 15230, outputTokens 480
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
  };
}
