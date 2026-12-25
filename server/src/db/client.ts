import { createClient } from "@supabase/supabase-js";
import { env } from "../env";

// Server-only client. Secret key RLS bypass kore, tai kokhono frontend e ba git e dibe na
export const db = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
  // Server e login session rakhar dorkar nei
  auth: { persistSession: false, autoRefreshToken: false },
});
