# gate-review — the milestone-end adversarial review

Why this is written down: M7 took SIX review rounds; M8 took three. The
difference was not luck — it was reviewer-prompt craft that lived only in a
chat transcript until this file. A milestone gate flips ONLY on a FLIP verdict
from this protocol (build-protocol §Gate ledger).

## The empirical law this protocol is built on

**Every DO-NOT-FLIP after round 1 has found its blocker inside a PREVIOUS
round's fix — never in original code.** True across M7 (six rounds) and M8
(rounds 2 and 3, verbatim). So round N's prompt LISTS round N-1's fixes, with
commits, as the prime suspects. A reviewer told where to dig finds in one
round what an unguided one finds in three.

## Before spawning (builder's checklist)

1. Fix EVERY prior-round finding — minors included, or log in the evidence why
   not. An unfixed minor returns as the next round's blocker.
2. RE-MEASURE every number in `gates/<id>.txt` after the fixes, from commands
   run at HEAD. Carried-forward figures were themselves a blocker (M8 round 2:
   claimed 52 tests where the tree had 53, scrubber 66 vs 72).
3. REWRITE the evidence, never amend — accumulated evidence keeps the claims
   each round refuted, which blocked M7's rounds 3 and 5. Label each figure
   with the command that produced it.
4. Refresh `gates/<id>.txt` as the LAST step before spawning — stale evidence
   alone blocked M5's fourth review.

## The spawn

One fresh-context subagent per round (`model: opus`). Never reuse a context:
the value is eyes that have not seen the excuses. The prompt MUST carry:

- The gate line verbatim, and the authority docs for what it means.
- "The builder's claim is `gates/<id>.txt`. Verify it; do not believe it."
- The prime-suspects list: every fix from the previous round, with commits.
- Hard constraints: no live LLM calls; never run spenders without `--dry-run`;
  no gate flips; no commits. Mutation testing only if the prompt explicitly
  allows it AND requires revert + a clean `git status` before finishing.
- The verdict format (below), and: "a finding you did not demonstrate is not a
  finding — mark it UNVERIFIED", plus "if nothing blocks, say FLIP — a
  manufactured blocker is worse than useless."

## The verdict format (demand it verbatim)

    FLIP | DO NOT FLIP
    BLOCKERS / MAJORS / MINORS — each with file:line and the demonstration
      actually run (commands + output, not reasoning)
    COVERAGE — what was examined, what was executed, what was NOT reached
      and why

COVERAGE is load-bearing: it is where "I did not rebuild the web bundle, so
clause 3 is UNVERIFIED" lives, and it is how the builder knows what the next
round must still cover. A review without it claims more than it checked.

## Seen-red discipline, for builder and reviewer both

Every mutation follows one dance, no exceptions:

    cp <target> /tmp/<name>.bak     # backup OUTSIDE the tree
    <mutate> ; <run> ; expect RED   # the check must actually fire
    cp /tmp/<name>.bak <target>     # restore
    git status --short              # clean — ASSERTED, not assumed

M8's rounds ran this ~15 times; the one near-miss was caught by the final
`git status`, which is why it is a step and not a habit. A green run after
restore is also required when the mutation touched what other tests read.

## Judging the verdict

- FLIP → `node scripts/gates.mjs pass <id>`, then BUILDLOG + milestone
  pointer in build-protocol, same commit.
- DO NOT FLIP → fix, and treat each finding's CLASS as the unit of work: the
  fix greps for siblings (one unguarded route means auditing every route; one
  stale figure means re-measuring all of them).
- A reviewer's "defensible" or "PLAUSIBLE" is not a pass — either demonstrate
  the claim or narrow it to what was demonstrated (M8's clause 10 was closed
  by rendering two prompt versions byte-identical, not by arguing they were).
- Take reviewer findings seriously, not on faith: round 3 of M8 corrected the
  builder AND was itself wrong once (the "stricter" wording survived only
  until checked against the reviewer's own counterexample).

## Costs, so nobody "optimizes" this away

A round is ~15 minutes of wall clock and one subagent context. M7's six
rounds cost an evening; the alternative — flipping on round 1's evidence —
would have shipped an unthrottled endpoint that spends plan-billed money and
a timezone suite red in five zones. The protocol is the cheap option.
