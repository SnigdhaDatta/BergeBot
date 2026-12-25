import { APICallError } from "ai";

// Je error e retry kore labh nei: key bhul (401/403), model naam bhul (404), request bhul (400).
// 429 (rate limit) ar 5xx (server error) retry korbo, ta ekhane "false"
export function isPermanentError(err: unknown): boolean {
  if (APICallError.isInstance(err)) {
    const s = err.statusCode;
    return s === 400 || s === 401 || s === 403 || s === 404;
  }
  return false;
}
