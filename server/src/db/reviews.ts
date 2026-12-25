import { db } from "./client";
import { log } from "../logger";
import type { ReviewJobData } from "../queue/reviewQueue";

// installation row na thakle banay. Thakle kichu bodlay na
export async function ensureInstallation(installationId: number, accountLogin: string) {
  const { error } = await db
    .from("installations")
    .upsert(
      { installation_id: installationId, account_login: accountLogin },
      { onConflict: "installation_id", ignoreDuplicates: true }
    );
  if (error) throw new Error(`ensureInstallation: ${error.message}`);
}

// Ei installation er mashik review limit
export async function getMonthlyLimit(installationId: number): Promise<number> {
  const { data, error } = await db
    .from("installations")
    .select("monthly_review_limit")
    .eq("installation_id", installationId)
    .single();
  if (error) throw new Error(`getMonthlyLimit: ${error.message}`);
  return data.monthly_review_limit as number;
}

// Ei mashe (UTC) ei installation e koyta review "done" ba "running".
// excludeId = ekhon-kar review nijeke gunbo na. "failed" ar "skipped" gona hoy na
export async function countReviewsThisMonth(installationId: number, excludeId: number): Promise<number> {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

  const { count, error } = await db
    .from("reviews")
    .select("id", { count: "exact", head: true }) // head: true = row na anei shudhu gonti
    .eq("installation_id", installationId)
    .in("status", ["running", "done"])
    .gte("created_at", monthStart)
    .neq("id", excludeId);
  if (error) throw new Error(`countReviewsThisMonth: ${error.message}`);
  return count ?? 0;
}

// Review shuru: row banay (ba ager row "running" kore). Ager e "done" hole null dey = abar review korbo na
export async function startReview(data: ReviewJobData): Promise<number | null> {
  const key = {
    installation_id: data.installationId,
    repo_id: data.repoId,
    pr_number: data.prNumber,
    head_sha: data.headSha,
  };

  const { data: existing, error: findError } = await db
    .from("reviews")
    .select("id, status")
    .match(key)
    .maybeSingle();
  if (findError) throw new Error(`startReview find: ${findError.message}`);

  // Same PR + same commit already review hoye gele skip (permanent dedupe)
  if (existing?.status === "done") return null;

  // Ager chesta fail ba crash hoyechhilo: ei row-i abar "running" kori
  if (existing) {
    const { error } = await db
      .from("reviews")
      .update({ status: "running", error: null })
      .eq("id", existing.id);
    if (error) throw new Error(`startReview update: ${error.message}`);
    return existing.id as number;
  }

  const { data: created, error } = await db
    .from("reviews")
    .insert({ ...key, owner: data.owner, repo: data.repo, status: "running" })
    .select("id")
    .single();
  if (error) throw new Error(`startReview insert: ${error.message}`);
  return created.id as number;
}

export type ReviewOutcome = {
  status: "done" | "skipped";
  model: string | null;
  filesReviewed: number;
  filesSkipped?: number; // size limit e bad jawa file
  skipReason?: string | null; // status "skipped" hole keno
  counts: { critical: number; high: number; medium: number; low: number };
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number;
};

// Review shesh: counts, token, shomoy likhe rakhe
export async function finishReview(id: number, o: ReviewOutcome) {
  const total = o.counts.critical + o.counts.high + o.counts.medium + o.counts.low;
  const { error } = await db
    .from("reviews")
    .update({
      status: o.status,
      model: o.model,
      files_reviewed: o.filesReviewed,
      files_skipped: o.filesSkipped ?? 0,
      skip_reason: o.skipReason ?? null,
      findings_total: total,
      critical_count: o.counts.critical,
      high_count: o.counts.high,
      medium_count: o.counts.medium,
      low_count: o.counts.low,
      input_tokens: o.inputTokens,
      output_tokens: o.outputTokens,
      duration_ms: o.durationMs,
      error: null,
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(`finishReview: ${error.message}`);
}

// Review fail: chhoto error message rakhe (300 character, code na)
export async function failReview(id: number, message: string) {
  const { error } = await db
    .from("reviews")
    .update({
      status: "failed",
      error: message.slice(0, 300),
      finished_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) log.error({ reviewId: id, err: error }, "failReview failed");
}
