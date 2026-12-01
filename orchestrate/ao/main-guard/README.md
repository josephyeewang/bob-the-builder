# main-guard

A GitHub Action a product repo installs. When anyone not on the repo's allowed-merger list pushes to `main`, it puts `main` back to the commit it held before that push and opens an issue naming the commit and the pusher. It is the backstop in the merge plan for free private repos, where anyone with write access can push `main` (no branch rules without a paid plan).

What it does on each push to `main`:

| Who pushed | What happens |
|---|---|
| A login in `MAIN_GUARD_ALLOWED` | Nothing. |
| Anyone else | `main` is force-pushed back to the commit before the push, but only if `main` still holds the pushed commit (so a newer push is never thrown away). An issue names the commit and the pusher and mentions the allowed mergers, so they get a phone and email notice. The pushed commit is not lost; the issue says how to keep it through a pull request. |
| The guard itself (its restore push, as `github-actions[bot]`) | Nothing. |
| Anyone, while `MAIN_GUARD_ALLOWED` is unset or not a list of logins | Nothing is undone. One issue says the guard is not set up (opened once, not on every push). |

If putting `main` back fails, the issue says so and the run is marked failed.

## Install in a product repo

1. Copy both files into the product repo's `.github/workflows/` folder:
   - `main-guard.yml`
   - `main-guard.mjs`

   The script must sit in `.github/workflows/`: GitHub refuses a push that changes any file there from a token without the "workflows" permission, so the worker's robot token can't change or switch off the guard.
2. Set the allowed mergers: on GitHub, the repo → Settings → Secrets and variables → Actions → Variables tab → New repository variable. Name `MAIN_GUARD_ALLOWED`, value the GitHub logins allowed to push `main`, separated by commas (for example the owner's login, plus the merge gate's login if it is a different one).
3. Let the guard push, as a precaution: the repo → Settings → Actions → General → Workflow permissions → "Read and write permissions" → Save. The workflow also asks for `contents: write` and `issues: write` itself; whether those job-level permissions alone suffice is untested, so keep the setting. (An organisation setting can still cap it.)
4. Do steps 2 and 3 first, then commit and push both files to `main` as an allowed merger, or merge a pull request that adds them as an allowed login. If the variable is not set when the install push lands, the guard opens its "not set up" issue.
5. Check it: from a login not on the list (the robot account), push an empty commit to `main`. Within about a minute `main` should be back where it was and an issue should be open. Close the issue. To push as the robot without exposing its token, write a one-off credential helper script that reads the token from its file and prints the login details, then pass it for that one command only: `git -c credential.helper= -c credential.helper=<script> push ...` (the empty first setting clears any other helper). In a live test the guard undid such a push in about 11 seconds.

Requirement to check: the robot's token must not have the `workflow` scope (classic token) or the Workflows permission (fine-grained token); with it, the robot could change or remove the guard. Fine-grained tokens cannot reach a repo on another user's personal account where the robot is only a collaborator, so use a classic token with only the `repo` scope.

## Limits

- The window: the pushed commit is on `main` for the minute before the guard runs. Anything that deploys from `main` on push sees it; set production to deploy from the merge gate instead.
- A login with the "workflows" permission (the owner's own) can change or remove the guard. The guard protects against the robot token, not against an owner's login.
- If the bad push changed files in `.github/workflows/`, the guard's own token may not be allowed to push those files back; the restore then fails and the issue says so.
- Other workflows triggered by pushes to `main` also run on the bad commit before the guard undoes it.
- GitHub must run Actions for the repo. Free private repos have a monthly minutes budget; each guard run takes seconds.

## Files

- `main-guard.mjs`: the decision (`decide`) and the run (`guard`). Plain Node, no dependencies; git and gh are the runner's own.
- `main-guard.yml`: the workflow template.
- `main-guard.test.mjs`: the tests, including a real-git run against a local remote. Run with `node --test orchestrate/ao/main-guard/main-guard.test.mjs`.
