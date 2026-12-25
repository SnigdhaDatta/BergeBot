import { App } from "octokit";
import { env } from "../env";
import { log } from "../logger";
import { enqueueReview } from "../queue/reviewQueue";
import { enqueueIndex, enqueueDeleteInstallation, enqueueDeleteRepo } from "../queue/indexQueue";
import { deleteChunksForInstallation, deleteChunksForRepo } from "../db/chunks";
import { deleteRepo, deleteReposForInstallation } from "../db/repos";

// .pem file ta text hishebe pori (Bun er file pora)
const privateKey = await Bun.file(env.GITHUB_PRIVATE_KEY_PATH).text();

// ghApp = tomar bot er manager: App ID, private key, webhook secret ei object e thake
export const ghApp = new App({
  appId: env.GITHUB_APP_ID,
  privateKey,
  webhooks: { secret: env.GITHUB_WEBHOOK_SECRET },
});

// Rule: PR khulle review job queue te rakho. Asol kaj Worker (src/worker.ts) kore
ghApp.webhooks.on("pull_request.opened", async ({ payload }) => {
  const owner = payload.repository.owner.login;
  const repo = payload.repository.name;
  const prNumber = payload.pull_request.number;

  // Installation id na thakle Worker token nite parbe na
  const installationId = payload.installation?.id;
  if (!installationId) {
    log.warn({ prNumber }, "PR has no installation id, skipping");
    return;
  }

  // Author ke tag korbo shudhu jodi se manush hoy (bot ba deleted account na)
  const author = payload.pull_request.user;
  const mentionLogin = author?.type === "User" ? author.login : undefined;

  // Ekhon "await" kora thik: queue te rakha onek fast, tai webhook sathe sathe "ok" dey
  await enqueueReview({
    installationId,
    repoId: payload.repository.id, // GitHub er stable repo id, DB er reviews.repo_id
    owner,
    repo,
    prNumber,
    title: payload.pull_request.title,
    headSha: payload.pull_request.head.sha,
    mentionLogin,
  });
  log.info({ prNumber, owner, repo }, "PR opened, review queued");
});

// M10: install ashle shob repo index korte hobe. Ei helper ek ek kore job queue kore.
// Example: app 3 ta repo te install hole -> 3 ta index job (index_<repoId> jobId diye dedupe hoy)
async function queueIndexFor(installationId: number, repos: { id: number; full_name: string }[]) {
  for (const r of repos) {
    // GitHub "owner/repo" dey, amra duita alada value chai
    // Example: "SnigdhaDatta/BergeBot" -> owner "SnigdhaDatta", repo "BergeBot"
    const [owner, repo] = r.full_name.split("/");
    if (!owner || !repo) continue;

    await enqueueIndex({ installationId, repoId: r.id, owner, repo });
    log.info({ owner, repo, repoId: r.id }, "Index queued");
  }
}

// App ke abar notun kore install korle shob repo index kori
ghApp.webhooks.on("installation.created", async ({ payload }) => {
  await queueIndexFor(payload.installation.id, payload.repositories ?? []);
});

// Age theke install kora app e notun repo add korle shudhu oi notun repo gulo index kori
ghApp.webhooks.on("installation_repositories.added", async ({ payload }) => {
  await queueIndexFor(payload.installation.id, payload.repositories_added);
});

// M12 (Point 4): Queue cleanup when app is uninstalled (keeps installations + reviews history)
ghApp.webhooks.on("installation.deleted", async ({ payload }) => {
  const installationId = payload.installation.id;
  await enqueueDeleteInstallation(installationId);
  log.info({ installationId }, "Installation deletion cleanup queued");
});

// Queue cleanup when specific repos are removed from an installation
ghApp.webhooks.on("installation_repositories.removed", async ({ payload }) => {
  const installationId = payload.installation.id;
  for (const r of payload.repositories_removed) {
    await enqueueDeleteRepo(installationId, r.id);
  }
  log.info(
    { installationId, count: payload.repositories_removed.length },
    "Repository removal cleanup queued",
  );
});

//basically we are subscribing to push events in default branch so the index stays fresh automatically.
// When pr is merged or there is any change commited to the main(default) branch then also repo should be indexed again but only the change dpart
//This is to update the rag memeory with every commit to the main branch so that repo's context remains updated everytime in the vector db
ghApp.webhooks.on("push", async ({payload})=> {
  if(payload.deleted) return; // Ignore deleted branches

  const defaultRef = `refs/heads/${payload.repository.default_branch}`; // Shudhu default branch (jemon refs/heads/main) holei index korbo
  if(payload.ref !== defaultRef) return;
  
  const installationId = payload.installation?.id; // Installation id na thakle Worker token nite parbe na
  if (!installationId) {
    log.warn({ repo: payload.repository.full_name }, "Push has no installation id, skipping");
    return;
  }
  await queueIndexFor(installationId, [payload.repository]); // Only index the repo where the push happened
});


// App uninstall hole shob repo-r chunks aar repos row delete kori.
// installations row rakhbo (usage history + reviews FK thakar jonno).
ghApp.webhooks.on("installation.deleted", async ({ payload }) => {
  const installationId = payload.installation.id;
  await deleteChunksForInstallation(installationId);
  await deleteReposForInstallation(installationId);
  log.info({ installationId }, "Installation deleted, cleaned up chunks and repos");
});

// App install thaka obosthay keu specific repo remove korle tar chunks aar repos row delete kori.
ghApp.webhooks.on("installation_repositories.removed", async ({ payload }) => {
  const installationId = payload.installation.id;
  for (const r of payload.repositories_removed) {
    await deleteChunksForRepo(r.id);
    await deleteRepo(r.id);
  }
  log.info(
    { installationId, count: payload.repositories_removed.length },
    "Repositories removed, cleaned up chunks and repos",
  );
});

ghApp.webhooks.onError((err) => log.error({ err }, "Webhook error"));
