import { Queue } from "bullmq";
import { connection } from "./connection";
import { env } from "../env";

export const REVIEW_QUEUE="reviews"; //name of the queue is review-queue and here will be pointing to that using variable REVIEW_QUEUE

//Job type for the review queue, mentioned here for type safety and to avoid any errors in the future. This will be used when adding jobs to the queue and when processing jobs from the queue.
export type ReviewJobData = {
    installationId: number ; //kon client install kreche sei installation id
    repoId: number; //GitHub er stable repo id (repo rename hole o bodlay na)
    owner: string; //owner of the repo
    repo: string; //repo name
    prNumber: number; //pr number
    title: string; //pr title
    headSha: string; //sha of the head commit of the pr like 5a6cd65r6sggjh, that us the head of the pr which is teh latest commit
    mentionLogin?: string; //pr author , if not there don't tag anyone
}

//  Creating a  queue for the review jobs(Review_Queue_Jobs), this queue will be used to add jobs to the queue and process them, along with configurations for jobs
export const reviewQueue = new Queue<ReviewJobData>(REVIEW_QUEUE, {
    connection, //connection to the redis server
    defaultJobOptions: {
        attempts: env.REVIEW_ATTEMPTS, //koybar chesta korbe (env diye, default 3). Example: 3 -> prothom + 2 retry
        backoff: {
            type: "exponential", //backoff strategy for retrying the job, exponential means the delay will increase exponentially with each retry
            delay: env.REVIEW_BACKOFF_MS, //first retry delay. Example: 10000 -> 10s, 20s, 40s
        },
    removeOnComplete: { age: 24*3600}, //completed jobs must be removed after 1 day
    removeOnFail: { age: 7*24*3600} //failed jobs must be removed after 7 days, kept 7 days for debugging
    },
});


export async function enqueueReview(data: ReviewJobData){
    //jobid is uniue id for identifying each job ... contituting to each PR number opened
    const jobId = `${data.owner}_${data.repo}_${data.prNumber}_${data.headSha}`; //job id is unique for each pr, so that we can avoid duplicate jobs for the same pr, and if the job is already in the queue, it will not be added again
    const existing = await reviewQueue.getJob(jobId); //check if the job is already in the queue, if yes then don't add it again
    if(existing && (await existing.isFailed())) await existing.remove(); //if the job is failed then remove it from the queue, so that it can be added again after github webhook event is triggered again for the same pr, and if the job is completed then don't add it again

    await reviewQueue.add("review", data, { jobId }); //add the job named "review" to the "reviews" queue with the unique jobId
}
