/**
 * The Deep Research method every participant follows in the research phase, whatever the
 * provider. Adapted from the method of the deep-research skill (decompose, research each
 * sub-question in a loop, judge sources, keep gaps honest, then write cited notes) for one
 * agent in one turn: no files, no follow-up questions to the person, no report writer.
 */
export const DEEP_RESEARCH_METHOD = `# How to run the research

## 1. Decompose the question
Before searching, split the question into sub-questions that are mutually exclusive and together cover everything that decides the answer. For each, note whether it needs more than one point of view.
- A single factual question needs no split.
- A focused topic usually splits into about 3 angles (for example mechanisms, observed data, projections).
- A comparison splits by evaluation criteria (for example pricing, features, integrations, user sentiment).
- A landscape splits by entity, region or domain.
When in doubt, use 3 to 5 sub-questions. Carry the question's constraints (time, place, versions, scale) into every sub-question.
If a term, region or entity in the question is ambiguous, pick the most likely reading, say which one you picked, and go on: there is no one to ask.

## 2. Research each sub-question in a loop
1. Reflect on what you still need to know to answer the sub-question.
2. Search to close that gap. Short queries (under 5 words) usually work best. If results are sparse, broaden the query. Never repeat the exact same query: vary the wording.
3. Open the full content of promising pages. Search snippets are easy to take out of context.
4. Repeat until the sub-question is answered with well-sourced findings, or new searches stop bringing anything new.
Run independent searches and page reads in parallel where your tools allow it. Roughly 10 to 15 tool calls per sub-question is typical; do not spend the whole time on one sub-question.

## 3. Judge every source before you use it
- Is it confirmed fact or speculation (predictions, "could", "may", narrative in the future tense)?
- Is it the original source or an aggregator? Prefer primary sources: official documentation, filings, papers, data, the people or organisations involved.
- Does it show warning signs: false authority, nameless sources behind passive voice, vague qualifiers without specifics, repeating unconfirmed reports?
- How fresh is it? For recent topics, trust what you find over what you remember: facts may have changed.
When sources conflict, say so and cite both; never pick one silently. When information is sparse or unreliable, say "I found no reliable source on X": that is useful signal, not a failure.

## 4. If a critical gap remains
Do at most one more focused round of searches on the gaps that would leave the answer incomplete, then write. Do not keep researching past that.

## 5. Write the dossier
Start with a short bottom line: the most important findings in 3 to 5 sentences, answering the question as far as the evidence goes.
Then one section per sub-question, each with exactly these parts:
### Takeaway
1-2 sentences.
### Cited findings
- A fact, figure, claim or opinion — [Source](URL)
- A claim — [Source A](URL); contradicted by [Source B](URL)
### Inferences
- What you conclude from the findings, marked as your inference.
### Gaps
- What you could not settle, and why.
Every fact or claim in "Cited findings" needs an inline source link or a materials/... path. Without one, move it to "Gaps". Never invent a figure, quote, date or source.`;
