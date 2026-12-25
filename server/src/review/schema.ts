//this file is used to define the schema of the answers that we are getting from the llm models so basically we are validating and alao reviewing the review answers schema 
import { z } from "zod";

//schema of the bug found by the llm model in the code review
export const findingSchema = z.object({
    file: z.string().describe("File path , exactly as in the <file path=...> tag"), //file path of the file where the bug is found
    line: z.number().int().describe("Line number from the left column of the diff"), //line number of the bug found in the file
    severity: z.enum(["critical","high","medium","low"]),//severity of the bug found by the llm model
    title: z.string().describe("A short title for the finding, max 50 characters").max(50), //title of the bug found by the llm model
    explanation: z.string().describe("What is wrong and why it matters, 1-3 sentences"), //explanation of the bug found by the llm model
    suggestion: z.string().describe("How to fix it. Empty string if no clear fix"),
    suggestedCode: z
    .string()
    .describe(
      "The corrected version of ONLY the line given in 'line', as a single line of code. Empty string if the fix is not a simple one-line replacement"
    ),
})

//schema of the review answer: one summary + findings(bug) list
export const ReviewSchema = z.object({
    summary: z.string().describe("1-2 sentence summary of what this PR does"), //summary of the review answer
    findings: z.array(findingSchema), //list of findings(bugs) found in the code review
})


export type Review = z.infer<typeof ReviewSchema>; //type of the review schema which is the answer of the llm model after reviewing the code
export type Finding = z.infer<typeof findingSchema>; //type of the findings(bugs) schema found in the code review