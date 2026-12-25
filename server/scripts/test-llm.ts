import { generateText } from "ai";
import { model } from "../src/review/llm";;

const { text, usage } = await generateText({
  model: model,
  prompt: "Write a short poem about the beauty of nature.",
});

console.log(text,usage);
