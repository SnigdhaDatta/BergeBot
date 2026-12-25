import type { Octokit } from "octokit";
import { UnrecoverableError } from "bullmq";
import { getChangedFiles } from "../github/files";
import { postReview } from "../github/postReview";
import { reviewPullRequest } from "./review";
import { fitToBudget } from "./budget";
import { isPermanentError } from "./errors";
import { loadRepoConfig, matchesAnyGlob } from "../config/repoConfig";
import { needsIndex } from "../db/repos";
import { enqueueIndex } from "../queue/indexQueue";
import type { ReviewJobData } from "../queue/reviewQueue";
import { findRelatedCode } from "./related";
import {
  ensureInstallation,
  startReview,
  finishReview,
  failReview,
  getMonthlyLimit,
  countReviewsThisMonth,
} from "../db/reviews";
import { log } from "../logger";

// Bot er nijer config/prompt/CI/dependency change hole human review dorkar.
// Example match: ".env.example", "server/src/env.ts", "server/src/review/prompt.ts",
//               "package.json", "server/package.json", ".github/workflows/deploy.yml"
const SENSITIVE_PATHS = [
  /(^|\/)\.env($|\.)/, // .env, .env.example, .env.local
  /(^|\/)env\.ts$/, // validated config
  /(^|\/)prompt\.ts$/, // LLM rules
  /(^|\/)package\.json$/, // dependencies + install scripts (preinstall/postinstall)
  /^\.github\/workflows\//, // CI/CD
  /^\.github\/CODEOWNERS$/, // ei file ta nijei
  /(^|\/)\.reviewrc\.json$/, // per-repo config (review behavior bodlay)
];

// Je file gulo sensitive, tar path list (max kono limit nei, caller 5 ta dekhay)
// extraPatterns = ".reviewrc.json" er extraSensitivePaths (glob).
// Example: findSensitiveFiles(files, ["prisma/**"]) -> ["prisma/schema.prisma"]
function findSensitiveFiles(files: { fileName: string }[], extraPatterns: string[] = []): string[] {
  return files
    .filter(
      (f) =>
        SENSITIVE_PATHS.some((re) => re.test(f.fileName)) ||
        matchesAnyGlob(f.fileName, extraPatterns),
    )
    .map((f) => f.fileName);
}

// Asol kaj: limit check -> file ane -> LLM review -> PR e post -> DB te metadata rakhe
export async function handlePullRequest(octokit: Octokit, data: ReviewJobData) {
  const { owner, repo, prNumber, title, headSha, mentionLogin } = data;
  const startedAt = Date.now();
  const noCounts = { critical: 0, high: 0, medium: 0, low: 0 };

  // Installation row ache kina dekhi, na thakle banai
  await ensureInstallation(data.installationId, owner);

  // ---- M10: repo er index ache kina ----
  // Test repo already install kora, tai install event ashbe na. Ei jonne
  // prothom PR er shomoy index job queue kori.
  // Example: repos row nei -> needsIndex true -> index job queued
  // Ei review ta code context CHHARA cholbe (index shesh hote shomoy lagbe),
  // porer PR theke RAG context pabe.
  //
  // NOTE: ei block startReview er AGE, karon index queue kora review dedupe er
  // upor depend kora uchit na (already-reviewed PR e-o index dorkar hote pare).
  // RAG bonus, tai index check fail korle review bondho hobe na — shudhu warn.
  try {
    if (await needsIndex(data.repoId)) {
      await enqueueIndex({
        installationId: data.installationId,
        repoId: data.repoId,
        owner,
        repo,
      });
      log.info({ prNumber, owner, repo }, "Repo not indexed yet, index job queued");
    }
  } catch (err) {
    log.warn({ prNumber, err }, "Index check failed, continuing without RAG");
  }

  // Review row "running" kori. null mane ei PR + commit already review hoye geche
  const reviewId = await startReview(data);
  if (reviewId === null) {
    log.info({ prNumber }, "PR already reviewed, skipping");
    return;
  }

  try {
    // ---- M8: per-repo config (.reviewrc.json). File na thakle default ----
    // Example: { ignorePaths: ["docs/**"], extraSensitivePaths: [], limitComment: true }
    const config = await loadRepoConfig(octokit, owner, repo);
    const hasCustomConfig =
      config.ignorePaths.length > 0 ||
      config.extraSensitivePaths.length > 0 ||
      config.limitComment !== true;
    if (hasCustomConfig) {
      log.info(
        {
          prNumber,
          ignoreCount: config.ignorePaths.length,
          extraSensitiveCount: config.extraSensitivePaths.length,
          limitComment: config.limitComment,
        },
        "Repo config loaded",
      );
    }

    // ---- M7: mashik limit check (LLM call er age, jate taka nosto na hoy) ----
    const limit = await getMonthlyLimit(data.installationId);
    const used = await countReviewsThisMonth(data.installationId, reviewId);
    if (used >= limit) {
      log.info({ prNumber, used, limit }, "Monthly review limit reached, skipping");
      // PR e janiye dei keno review hocche na. Comment fail korle-o skip record korbo.
      // limitComment: false dile comment ta jabe na (DB row same skipped hoy).
      if (config.limitComment) {
        await octokit.rest.issues
          .createComment({
            owner,
            repo,
            issue_number: prNumber,
            body: `AI review skipped: this installation has reached its monthly limit of ${limit} reviews.`,
          })
          .catch((e) => log.error({ prNumber, err: e }, "Limit comment failed"));
      }
      await finishReview(reviewId, {
        status: "skipped",
        model: null,
        filesReviewed: 0,
        skipReason: "monthly_limit",
        counts: noCounts,
        inputTokens: null,
        outputTokens: null,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    // M2: PR er changed file gulo ane (files.ts er built-in list e lockfile, image,
    // .env*, .pem, node_modules/ ityadi shobsomoy bad jay — config theke off kora jay na)
    const changedFiles = await getChangedFiles(octokit, owner, repo, prNumber);

    // M8: tar UPOR repo-r nijer extra ignore (.reviewrc.json -> ignorePaths).
    // built-in list ke replace kore na, shudhu aro bad dey.
    // Example: ignorePaths ["**/*.md"] -> 45 file er PR e 5 ta .md bad
    const allFiles = changedFiles.filter((f) => !matchesAnyGlob(f.fileName, config.ignorePaths));
    if (changedFiles.length !== allFiles.length) {
      log.info(
        { prNumber, ignoredCount: changedFiles.length - allFiles.length },
        "Files ignored by .reviewrc.json",
      );
    }

    // Sensitive change hole comment e warning jabe (LLM er agei, budget e bad hole-o count hobe)
    // SENSITIVE_PATHS + .reviewrc.json er extraSensitivePaths dutoi dekhe
    const sensitiveFiles = findSensitiveFiles(allFiles, config.extraSensitivePaths);
    if (sensitiveFiles.length > 0) {
      log.info({ prNumber, sensitiveFiles }, "Sensitive file(s) changed");
    }

    // M7: boro PR hole kichu file bad dei (max file + max total size)
    const { kept: files, dropped } = fitToBudget(allFiles);
    log.info({ prNumber, filesToReview: files.length, droppedOverLimit: dropped }, "PR files budgeted");

    // Review korar kichu na thakle LLM call kore taka nosto korbo na
    if (files.length === 0) {
      log.info({ prNumber }, "No reviewable files, skipping");
      await finishReview(reviewId, {
        status: "skipped",
        model: null,
        filesReviewed: 0,
        filesSkipped: dropped,
        skipReason: "no_reviewable_files",
        counts: noCounts,
        inputTokens: null,
        outputTokens: null,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    const relatedCode= await findRelatedCode(data.repoId, files).catch((err) => {
      log.warn({err}, "Related code lookup failed, reviewing without it" );
      return [];
    }); // Find related code chunks for the changed files in the pull request. This function queries the database for relevant code chunks based on the changes in the PR and returns an array of RelatedChunk objects.
    log.info({ related: relatedCode.length, topSimilarity: relatedCode[0]?.similarity ?? null }, "Related code selected");

    // M3: LLM theke structured findings (+ model naam, token usage)
    const { review, model, inputTokens, outputTokens } = await reviewPullRequest(title, files, relatedCode);
    log.info({ prNumber, findingsCount: review.findings.length }, "Findings received from LLM");

    // M4: PR e review post. File bad gele summary te sheta bole dei
    const note =
      dropped > 0
        ? `Reviewed ${files.length} of ${files.length + dropped} files; the rest were over the size limit.`
        : undefined;
    await postReview(octokit, {
      owner,
      repo,
      prNumber,
      headSha,
      review,
      files,
      mentionLogin,
      note,
      sensitiveFiles,
    });

    // M6: DB te shudhu metadata, finding er text na
    const counts = { ...noCounts };
    for (const f of review.findings) counts[f.severity]++;
    await finishReview(reviewId, {
      status: "done",
      model,
      filesReviewed: files.length,
      filesSkipped: dropped,
      counts,
      inputTokens,
      outputTokens,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await failReview(reviewId, message);
    } catch (dbErr) {
      log.error({ reviewId, err: dbErr }, "failReview also failed");
    }
    // M7: key/model bhul hole retry kore labh nei, tai BullMQ ke bole dei "ar chesta korio na"
    if (isPermanentError(err)) throw new UnrecoverableError(message);
    throw err;
  }
}
