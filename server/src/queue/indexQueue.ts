//In this project there must be someone that needs ro tell our worker that : Hey, this repository needs indexing. Please process it !
//This what the indexing que does , like review queue we also have index queue here, this worker is responsible for fetching repo chunks/codes from the indexing que/pipelie and then  put them in the worker to be indexed cuz anything thsts lying in the inde x queue basically isnt indexed

import { Queue } from "bullmq";
import { env } from "../env";
import { connection } from "./connection";

export const INDEX_QUEUE = "index"; //name of the queue is index and here variable INDEX_QUEUE will be pointing to that queue

// defining the job type for the index queue, this will be used when adding jobs to the queue and when processing jobs from the queue. This is for type safety and to avoid any errors in the future.
//basically for mentioning what kinds data is needed in the Index Job Data object for the worker to process the indexing of the repo
export type IndexJobData = {
  installationId: number; //kon client install kreche sei installation id
  repoId: number; //GitHub er stable repo id (repo rename hole o bodlay na)
  owner: string; //owner of the repo
  repo: string; //repo name
};

export type DeleteInstallationJobData = {
  installationId: number;
};

export type DeleteRepoJobData = {
  installationId: number;
  repoId: number;
};

export type IndexQueueJob =
  | IndexJobData
  | DeleteInstallationJobData
  | DeleteRepoJobData;

//creating the index queue
export const indexQueue = new Queue<IndexQueueJob>(INDEX_QUEUE, {
  connection, //connection to the redis server
  defaultJobOptions: {
    attempts: env.INDEX_ATTEMPTS, //koybar chesta korbe (env diye, default 2). Example: 2 -> prothom + 1 retry
    backoff: {
      type: "exponential", //backoff strategy for retrying the job, exponential means the delay will increase exponentially with each retry
      delay: env.INDEX_BACKOFF_MS, //first retry delay. Example: 10000 -> 10s, 20s, 40s
    },
    removeOnComplete: true, //completed jobs must be removed from the queue
    removeOnFail: { age: env.INDEX_KEEP_FAILED_SECONDS }, //failed jobs must be removed after 7 days, kept 7 days for debugging
  },
});

// Shared deduplicating enqueue helper for index and cleanup jobs
async function enqueueUnique(name: string, data: IndexQueueJob, jobId: string) {
  const existing = await indexQueue.getJob(jobId); //check if the job is already in the queue, if yes then don't add it again
  if (existing && (await existing.isFailed())) await existing.remove(); //if the job is failed then remove it so it can be re-queued
  await indexQueue.add(name, data, { jobId });
}

//function to add a job to the index queue, this will be called when a new repository is added to the system and needs to be indexed. This function will add a job to the index queue with the necessary data for the worker to process the indexing of the repository.
export async function enqueueIndex(data: IndexJobData) {
  await enqueueUnique("index", data, `index_${data.repoId}`);
}

// Queue cleanup when an installation is deleted (uninstall)
export async function enqueueDeleteInstallation(installationId: number) {
  await enqueueUnique("delete-installation", { installationId }, `delete_inst_${installationId}`);
}

// Queue cleanup when a single repo is removed from an installation
export async function enqueueDeleteRepo(installationId: number, repoId: number) {
  await enqueueUnique("delete-repo", { installationId, repoId }, `delete_repo_${repoId}`);
}
