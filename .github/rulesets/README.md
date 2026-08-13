# Branch protection, as code

`protect-main.json` is the ruleset guarding the default branch. It is exported
from the live ruleset, not hand-written, so this file and GitHub agree.

Configuration that exists only in a web UI is unrecorded infrastructure: it
cannot be reviewed in a diff, cannot be restored after someone "just tries
something", and cannot be explained at a whiteboard. This is the same argument
the repo makes for the outbox and for topic creation — the thing that owns a
decision should be readable.

## What it enforces

- **pull_request** — no direct pushes to `main`. Zero approvals required (one
  maintainer), but the PR must exist, so every change has a diff and a run.
- **required_status_checks** — `ci` must pass, `strict` (the branch must be up
  to date with `main` first, so the check that passed is the check for the code
  that will actually land).
- **deletion** and **non_fast_forward** — `main` cannot be deleted or
  force-pushed.

Verified by attempting the thing it forbids, not by reading the setting:

```
$ git push origin HEAD:main
remote: - Changes must be made through a pull request.
remote: - Required status check "ci" is expected.
 ! [remote rejected] (push declined due to repository rule violations)
```

`bypass_actors` is empty and `current_user_can_bypass` is `never` — the
maintainer is subject to it too. That is deliberate: a guardrail with an owner
exception is a guardrail that fails exactly when someone is in a hurry.

## Re-assert or restore

```sh
# inspect what is live
gh api repos/adam-s/saasparilla/rulesets --jq '.[] | {id, name, enforcement}'

# create from this file (a NEW ruleset)
gh api -X POST repos/adam-s/saasparilla/rulesets --input protect-main.json

# update the existing one in place (ID from the inspect command)
gh api -X PUT repos/adam-s/saasparilla/rulesets/<id> --input protect-main.json

# re-export after an intentional UI change, so this file stays the truth
gh api repos/adam-s/saasparilla/rulesets/<id> \
  --jq '{name,target,enforcement,conditions,rules}' > protect-main.json
```

Nothing automated applies this: a workflow that could rewrite its own branch
protection is a workflow that can remove it. Re-assertion is a deliberate
human-run command.
