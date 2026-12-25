//this file is used for creating llm client and mentioning its configs like model name api key and all

import { google } from "@ai-sdk/google";
import { env } from "../env";

// The provider reads GOOGLE_GENERATIVE_AI_API_KEY automatically.
// google() takes a MODEL id, never an API key.
export const model = google(env.GEMINI_MODEL);
