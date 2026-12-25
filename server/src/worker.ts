// Eta alada process: bun run worker
// Queue theke job tole, review kore, PR e post kore.
// M10: ekhon duita queue handle kore — "reviews" (chhoto) aar "index" (lomba).
import { Worker } from "bullmq";
import { connection } from "./queue/connection";
import { REVIEW_QUEUE, type ReviewJobData } from "./queue/reviewQueue";
import {
  INDEX_QUEUE,
  type IndexJobData,
  type IndexQueueJob,
  type DeleteInstallationJobData,
  type DeleteRepoJobData,
} from "./queue/indexQueue";
import { deleteChunksForInstallation, deleteChunksForRepo } from "./db/chunks";
import { deleteRepo, deleteReposForInstallation } from "./db/repos";
import { ghApp } from "./github/app";
import { handlePullRequest } from "./review/handlePullRequest";
import { indexRepo } from "./indexing/indexRepo";
import { env } from "./env";
import { log } from "./logger";

const worker = new Worker<ReviewJobData>(
  REVIEW_QUEUE,
  async (job) => {
    log.info({ jobId: job.id, attempt: job.attemptsMade + 1 }, "Review job started");
    // Webhook er octokit ekhane nei, tai installation id diye notun client nei
    const octokit = await ghApp.getInstallationOctokit(job.data.installationId);
    await handlePullRequest(octokit, job.data);
  },
  {
    connection,
    concurrency: env.REVIEW_CONCURRENCY, // ekshathe max koyta review (default 2)
    // Rate limit: ek minute e max koyta review shuru hobe (jate LLM 429 na dey)
    limiter: { max: env.REVIEWS_PER_MINUTE, duration: 60_000 },
  }
);

// Index worker: lomba kaj (puro repo fetch + embed), tai review worker theke alada.
// Keno alada: index 2 minute chalte pare, oi shomoy review queue atkate hobe na.
// concurrency INDEX_CONCURRENCY (default 1) — ek shomoy ek repo index, jate
// Gemini free tier er rate limit e na pore.
const indexWorker = new Worker<IndexQueueJob>(
  INDEX_QUEUE,
  async (job) => {
    log.info({ jobId: job.id, jobName: job.name, attempt: job.attemptsMade + 1 }, "Index job started");

    // Uninstall / repo removal: DB cleanup only — NEVER call getInstallationOctokit (token is revoked!)
    if (job.name === "delete-installation") {
      const { installationId } = job.data as DeleteInstallationJobData;
      await deleteChunksForInstallation(installationId);
      await deleteReposForInstallation(installationId);
      return;
    }

    if (job.name === "delete-repo") {
      const { repoId } = job.data as DeleteRepoJobData;
      await deleteChunksForRepo(repoId);
      await deleteRepo(repoId);
      return;
    }

    // Oi installation er nijer token diye octokit (shudhu "index" job er jonno token lage)
    // Example: installationId 123 -> ei client er repo te kaj korar notun octokit
    const data = job.data as IndexJobData;
    const octokit = await ghApp.getInstallationOctokit(data.installationId);
    await indexRepo(octokit, data);
  },
  { connection, concurrency: env.INDEX_CONCURRENCY }
);

worker.on("completed", (job) => log.info({ jobId: job.id }, "Review job finished"));
worker.on("failed", (job, err) =>
  log.error({ jobId: job?.id, attempt: job?.attemptsMade, err }, "Review job failed")
);
worker.on("error", (err) => log.error({ err }, "Review worker error"));

indexWorker.on("completed", (job) => log.info({ jobId: job.id }, "Index job completed"));
indexWorker.on("failed", (job, err) =>
  log.error({ jobId: job?.id, attempt: job?.attemptsMade, err }, "Index job failed")
);
indexWorker.on("error", (err) => log.error({ err }, "Index worker error"));

// Ctrl+C dile cholte thaka duita worker-i shesh kore bondho hoy
async function shutdown() {
  await Promise.all([worker.close(), indexWorker.close()]);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

log.info("Worker running, waiting for review and index jobs...");
