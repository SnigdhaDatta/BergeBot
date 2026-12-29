# Eval & LLM Metrics Explained

Beginner-friendly reference covering how LLMs choose answers (`temperature`), how eval scorecards work (confusion matrix, Recall, Precision, FPR, F1, ROC), and why BergeBot pairs prompts with a deterministic Noise Filter (`filter.ts`).

---

## 1. What `temperature` does (`0` → `2`)

Every LLM predicts odds for its next choice — for example, when reviewing safe code:
- `85%` *"No issues found"*
- `12%` *"Maybe `user.profile` could be null"*
- `3%` *"Extra semicolon nitpick"*

`temperature` is the **"randomness / creativity dial"** controlling how the model picks from those odds:

| Setting | Behavior | Best use case |
|---|---|---|
| **Higher (`~1.0`, default)** | Rolls the dice more often so smaller (`12%` / `3%`) guesses randomly win. The same PR can **PASS** once and **FAIL** next run. | Creative writing, brainstorming |
| **`temperature: 0`** | Always picks the **#1 highest-confidence prediction** (`85%`). Makes code reviews and eval runs consistent and repeatable. | Code reviews, JSON extraction, grading |

### Does higher temperature burn more tokens?
- **Not directly per word:** Gemini computes the probability distribution **once** per output token either way (`temperature` only changes which option gets sampled).
- **Indirectly in BergeBot:** yes, higher randomness can invent extra false-positive findings (more output tokens) or occasionally break JSON structure and trigger SDK retries.

---

## 2. Confusion Matrix (mapped to BergeBot)

Every test in `server/evals/cases/` checks one corner of a **Confusion Matrix**:

| Reality \ BergeBot says | Bot reports a bug | Bot stays silent (`0` findings) |
|---|---|---|
| **PR actually has a bug** (`shouldCatch` non-empty) | **True Positive (TP)** — caught the real bug | **False Negative (FN)** — missed a real bug |
| **PR is clean** (`shouldCatch: []`) | **False Positive (FP)** — cried wolf / noisy nitpick | **True Negative (TN)** — stayed quiet properly |

---

## 3. Core Metrics (`R`, `P`, `A`, `F1`, `Confidence`, `ROC`)

### Recall (`Bug Recall` in `score.ts`)
Out of **all real bugs**, how many did the bot catch?
- Formula: `TP / (TP + FN)` = `caughtBugs / totalBugs`
- Example: `8/8 = 100.0%` means zero missed bugs.

### Precision
Out of **all comments the bot posted**, how many were *real* bugs (not false alarms)?
- Formula: `TP / (TP + FP)`
- High precision = developers trust every notification instead of muting the bot.

### False Positive Rate (`Clean-PR False Positives` in `score.ts`)
Out of **clean PRs**, how often did the bot complain unnecessarily?
- Formula: `FP / (FP + TN)` = `cleanFalsePositives / cleanCases`
- Example: `1/3 = 33.3%` means 1 out of 3 clean PRs got noisy comments.

### Accuracy
Total percentage of cases passed (`passedCases / totalCases`, e.g. `10/11`).
- *Why Accuracy alone can mislead:* if 95% of PRs are clean, a broken bot that stays silent everywhere gets `95%` accuracy while catching `0%` of bugs! Tracking **Bug Recall + Clean-PR False Positives** prevents that trap.

### F1-Score
A single combined metric balancing **Precision** and **Recall**. It is only high when the bot *both* catches real bugs *and* stays quiet on clean code.

### Confidence Score vs Severity
- **Confidence score (`0.0–1.0`):** how sure an AI feels before speaking; reviewers can drop anything below a threshold (say `0.8`).
- In BergeBot, `severity` (`"critical" | "high" | "medium" | "low"`) acts like priority/confidence tiers — our Phase 4b filter drops `"low"` nitpicks and sorts `"critical"` → `"high"` → `"medium"`.

### ROC Curve & ROC-AUC (`0.5` → `1.0`)
- **Vertical axis (Y):** **Recall** (higher up = catches more real bugs)
- **Horizontal axis (X):** **False Positive Rate** (further left = fewer false alarms)
- **Target corner:** **TOP-LEFT** (`100% Bug Recall` + `0% Clean-PR False Positives`).
- **ROC-AUC** is the area under that curve across thresholds (`0.5` = random coin flip, `1.0` = perfect top-left corner).

---

## 4. Why BergeBot uses BOTH Prompts + Code Filter (`filter.ts`)

1. **Prompts (`server/src/review/prompt.ts`)** guide reasoning (like checking ownership/IDOR, fail-closed auth checks, and trusting TypeScript types) — concrete negative examples work much better than vague rules.
2. **Code Noise Filter (`server/src/review/filter.ts`)** handles what prompts alone cannot guarantee:
   - LLMs can rephrase around a rule (`"Syntax error: duplicate semicolon"` → `"Fix duplicate semicolon"`).
   - Plain TypeScript deterministically drops `"low"` nits, language-specific JS/TS extra-`;` false alarms, cosmetic lint complaints, deduplicates near-identical findings (`normalizeTitle`), sorts highest severity first (`b - a`), and caps at `5` comments per PR.
