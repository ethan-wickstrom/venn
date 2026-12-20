# Release the static site

Pull requests and pushes to `main` only verify. The [workflow](.github/workflows/pages.yml) uses two manual runs on `main`: one to prepare a candidate and one for the owner to publish the reviewed tar. **There is no independent reviewer and no protection against self-review.** Binding the tar hash to a source run and commit establishes byte identity, not correctness. Keep deployment stopped until the owner has verified the final source and artifact and reviewed the workflow and pinned actions.

Use [Actions artifacts](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) to ship only the checked `build/` directory. [Branch publishing](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) would require committing generated files at the branch root or in `docs/` and skipping Jekyll for `_app`. Serving this repository root would expose the wrong files.

## Check the candidate before authorizing a release

1. Review the exact source on `ethan-wickstrom/venn` at `main`. Confirm `gh api repos/ethan-wickstrom/venn/hash-algorithm --jq .hash_algorithm` returns `sha256`. Set `SITE_REVISION` to that repository's full 64-hex commit ID, never a local SHA-1 ID. Use a clean copy of that revision outside any running Vite tree with its own `node_modules`. Record Node, Bun and Chrome versions. Run `bun install --frozen-lockfile`, then `SITE_REVISION="${SITE_REVISION:?}" VITE_FIXTURES=0 bun run verify`. Compare file hashes on a second build. Without `SITE_REVISION`, SvelteKit generates a version at build time.
2. Inspect the file list and sizes. `bun run check:pages` rejects unexpected files, links, sites at or above 1 GB, and production JS containing fixture markers (`VITE_FIXTURES=1` leaks). It serves the build locally at `/project/` and intercepts the engine's Q3123 lookup. Chrome must retain the prerendered `main` node, replace the supplied Moon label with Io and ask for another example after the slash redirect and again after reload at 320 pixels. Removing Io must replace the hash without adding a history entry. Back must leave the app and Forward must return to the edited URL. This samples hydration and interaction. It cannot establish full DOM reuse, GitHub’s routing or live service health.
3. Test live separately. Search for Io and Europa. Check the item links (Q3123 and Q3143), answer for the Galilean moons, and verify the four result IDs: Q3123, Q3143, Q3169, Q3134. Inspect partial results before accepting. Reload the link and compare the CSV with the displayed rows. Check keyboard replay, reduced motion, and a narrow screen. Record unexpected questions, failed requests, and console errors with the revision. Avoid repeated live retries.
4. Review `notices.json` against bundled packages and fonts and `NOTICE.txt` against Paper Shaders. Check rights for generated text and course materials before making them public. The repository has no project-wide license. Third-party notices do not grant rights to the project. The owner must decide what others may reuse.

**Known partial result:** Io and Europa can yield the four expected rows while “I couldn’t check Wikipedia list criteria” remains visible. The engine asks WDQS for qualifiers on category and list statements (P4224 and P360). Each batch has an eight-second deadline after queueing. A timeout leaves a gap without an immediate retry. A later answer can start a background repair while keeping the current list. The warning means coverage is incomplete, even when the rows match. The offline recording has a successful empty response and no timing data.

For offline input checks with an existing `agent-browser`, start `VITE_FIXTURES=1 bun run dev` in an isolated checkout and run `bun scripts/check-arrival.ts <local-url>` against it. Stop the server afterward. Check focus through the transition, including when the user moves to another control, and the next question after pointer, Enter and Space input.

## Shipped content

Runtime descriptions come only from [Wikidata structured data](https://www.wikidata.org/wiki/Wikidata:Licensing) (CC0). Search keeps Wikipedia ranking, titles and disambiguation flags, but shows a description only for a matching Wikidata item ID. [English Wikipedia short descriptions](https://en.wikipedia.org/wiki/Template:Short_description) are edited locally and can differ. Neither spreadsheet format includes descriptions. The app and fixtures use initials. Any future [Commons photos](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia) need file-specific author, license, source and modification checks.

**Owner review before publication:** `scripts/build-titles.ts` derives templates from Wikidata labels and qualified P4224/P360 statements. It also uses English Wikipedia intro extracts to override which IDs take “the” (`the`) or omit it (`bare`). The bundle includes the classifications and wording, not the extracts. The original `build-titles.mjs` is unavailable, so the current generator cannot establish per-ID provenance for the shipped `src/lib/data/titles.json`. Review those outputs separately. [Wikimedia Terms of Use §7](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use#7._Licensing_of_Content) describes retaining the applicable license and crediting reused text via a page link or another permitted method. Check [Wikipedia’s reuse terms](https://en.wikipedia.org/wiki/Wikipedia:Copyrights) before deciding what applies to the generated material.

## First launch: keep the repository private

**The site will be public on personal GitHub Pro, even though the [repository stays private](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).** [Private Pages publishing](https://docs.github.com/en/pages/getting-started-with-github-pages/changing-the-visibility-of-your-github-pages-site) requires an organization on Enterprise Cloud. Stop unless the owner authorizes that audience and each write below. These commands are a plan, not a record of a hosted test.

Use Bash with `jq`, `gh` and `jj` in the isolated, verified **SHA-256** release repository. Do not push from the SHA-1 workspace. Keep other writers and background fetches out. To convert a local SHA-1 `main` into a fresh SHA-256 repository, export **only** `refs/heads/main` (never `--all`, which pulls obsolete `refs/jj/keep/*` history):

```bash
git init --object-format=sha256 -b main /path/to/venn-sha256
git -C /path/to/sha1-repo fast-export --reencode=no --signed-tags=verbatim refs/heads/main \
  | git -C /path/to/venn-sha256 fast-import
git -C /path/to/venn-sha256 reset --hard main
(cd /path/to/venn-sha256 && jj git init --colocate)
jj -R /path/to/venn-sha256 git remote add origin https://github.com/ethan-wickstrom/venn.git
```

Verify the commit count, root tree entry count, preserved `git-subtree-dir`/`git-subtree-split` trailers, and `jj debug object commit`, then re-run `SITE_REVISION=<64-hex-sha256> VITE_FIXTURES=0 bun run verify` in that checkout before any remote write. The reported starting state is private, size zero, `has_pages=false`, Pages GET 404. Recheck it. The reported classic `repo` and `workflow` scopes cover private repository access and workflow changes; `read:user` is absent but not needed here. Scopes alone do not establish admin access, push credentials or permission to run the pinned actions. Stop on unexpected output. After an uncertain write, read back before retrying.

```bash
set -euo pipefail
repo=ethan-wickstrom/venn
r=repos/$repo
api() { gh api --hostname github.com -H 'X-GitHub-Api-Version: 2026-03-10' "$@"; }
gh auth status --hostname github.com
api user | jq -e '.login == "ethan-wickstrom"'
api "$r" | jq -e '.private and .permissions.admin and .size == 0 and .has_pages == false'
api "$r/hash-algorithm" | jq -e '.hash_algorithm == "sha256"'
api "$r/actions/permissions"                 # enabled, pins allowed
api "$r/branches?per_page=1" | jq -e 'length == 0'
api "$r/environments" --paginate --jq '.environments[].name'
jj --ignore-working-copy git remote list    # origin must target only this repository
jj --ignore-working-copy bookmark list --all-remotes main
SHA=$(jj --ignore-working-copy log -r main --no-graph -T commit_id)
[[ $SHA =~ ^[0-9a-f]{64}$ && $SHA == "${SITE_REVISION:?verified commit required}" ]]
jj --ignore-working-copy debug object commit "$SHA"
read -rp 'Verified root tree ID from that commit: ' TREE
[[ $TREE =~ ^[0-9a-f]{64}$ ]]
jj --ignore-working-copy git push --remote origin --bookmark main --dry-run
```

Require a single resolved root tree, no `main@origin` and **only creation** of `main` in the preview. An absent destination supplies an empty [jj lease](https://github.com/jj-vcs/jj/blob/v0.48.0/lib/src/git.rs#L352-L360). Never proceed with an update, deletion or conflict. With approval, push once and verify both Git object IDs:

```bash
prior=$(jj --ignore-working-copy log --no-graph -r 'remote_bookmarks(exact:"main", exact:"origin")' -T commit_id)
test -z "$prior"
test "$(jj --ignore-working-copy log -r main --no-graph -T commit_id)" = "$SHA"
api "$r/branches?per_page=1" | jq -e 'length == 0'
jj --ignore-working-copy git push --remote origin --bookmark main
check_tip() {
  api "$r/git/ref/heads/main" | jq -e --arg s "$SHA" '.object.sha == $s'
  api "$r/git/commits/$SHA" | jq -e --arg s "$SHA" --arg t "$TREE" '.sha == $s and .tree.sha == $t'
  api "$r" | jq -e '.private and .default_branch == "main"'
}
check_tip
api "$r/actions/workflows/pages.yml" | jq -e '.path == ".github/workflows/pages.yml" and .state == "active"'
api "$r/actions/workflows/pages.yml/runs?event=push&branch=main&head_sha=$SHA" --jq '.workflow_runs[] | {id,head_sha,html_url,status,conclusion}'
api "$r/environments" --paginate --jq '.environments[] | {name,deployment_branch_policy}'
```

[Manual dispatch requires the workflow on the default branch](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow). Require a successful push verification run for this SHA before enabling Pages. Do not mistake it for the manual candidate. Inspect `api -i "$r/pages" || echo 'Check HTTP status before proceeding'` separately: expect 404 only after confirming repository admin access and `has_pages=false`. A 404 alone can hide access problems. If Pages exists, inspect it instead of posting again.

```bash
api -X POST "$r/pages" -f build_type=workflow
api "$r/pages" | jq -e '.build_type == "workflow" and .public == true'
api "$r" | jq -e '.private and .has_pages'
envpath=$r/environments/github-pages
rules=$envpath/deployment-branch-policies
api "$r/environments" --paginate --jq '.environments[] | {name,deployment_branch_policy}'
```

The [Pages API](https://docs.github.com/en/rest/pages/pages#create-a-github-pages-site) accepts `build_type=workflow` without a source branch. GitHub can create `github-pages` automatically when a workflow references it. Do not assume the POST created it or installed the desired rule. Compare with the preflight listing. If present, inspect `api "$envpath"` and, when custom policies are enabled, `api "$rules" --paginate`. Preserve other protections. Stop for owner review on unexpected settings or additional rules.

Only with settings approval, use the first pair below for a missing environment or a reviewed unrestricted one. Use the second pair only if the selected-branch policy is enabled and `main` is missing. Skip writes already satisfied. Always run both read-backs. Require exactly one branch named `main`, no tags or wildcards. [Environment settings](https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment) and [branch rules](https://docs.github.com/en/rest/deployments/branch-policies#create-a-deployment-branch-policy) are separate writes.

```bash
api -X PUT "$envpath" -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
api "$envpath" | jq -e '.deployment_branch_policy | .protected_branches == false and .custom_branch_policies == true'
api -X POST "$rules" -f name=main -f type=branch
api "$rules?per_page=100" | jq -e '.total_count == 1 and (.branch_policies | map({name,type})) == [{name:"main",type:"branch"}]'
```

## Publish only with owner approval

1. Confirm the repository destination and audience. A private repository can produce a public site. Review source history separately before sharing the repository.
2. Before dispatch, confirm Pages uses GitHub Actions and preconfigure `github-pages` for the selected branch `main` only, with no tags. A missing environment can be created without protections. Verify the branch rule is available and active for this private repository before relying on it. Anyone with write access can dispatch. Only the workflow checks the owner identity, receipt, source and hashes. Limit writers and apps, protect `main` and review all workflows that could publish.
3. Run **Site checks and manual Pages release** on `main` with `review` blank. Require a successful first attempt with `stage` and `publish` skipped. Match the summary receipt `run/SHA/ID/ZIP/tar` to the run, reviewed commit and unique `pages-review` artifact. Check actual expiry before proceeding. The workflow requests seven days for review and one for the deployment copy. Check repository retention under Actions. Never rerun jobs or replace artifacts. Start over and review again after expiry, failure or a change to `main`.
4. In an empty directory set `ID` to the numeric artifact ID. [Download by ID](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact) with `gh api "repos/ethan-wickstrom/venn/actions/artifacts/$ID/zip" > pages.zip`. Compare `shasum -a 256 pages.zip` with the full fourth field before extracting. Require exactly one regular `artifact.tar` in `unzip -Z -l pages.zip`. Run `unzip -p pages.zip artifact.tar > artifact.tar` and compare `shasum -a 256 artifact.tar` with the fifth field. Stop on any error or discrepancy.
5. Inspect `tar -tvf artifact.tar`. Reject unsafe or duplicate paths, links, special files and unexpected contents. Extract with `mkdir site && tar -xf artifact.tar -C site`. Compare the file list and hashes to the checked build. Inspect notices, `_app/version.json` and the actual site as above.
6. Only after review, the owner dispatches on the same `main` SHA with the complete receipt in `review`. **This authorizes immediate publication.** The receipt is public to readers and reusable while valid. `stage` checks the original run and ZIP and uploads the same tar without rebuilding. `publish` reads back the new ZIP by its new ID, checks its own digest and the reviewed tar hash, then checks the original and `main` again. Only this job gets Pages write and OIDC. `deploy-pages` looks up `github-pages` by name again, so the check and deployment are not atomic.
7. After the first hosted release and each subsequent release, record both run URLs, IDs, attempts, actors, `main` SHA and conclusions. Require both runs to succeed and confirm `publish` actually ran. Compare the `artifact_id` in the `deploy-pages` request log with the unique `github-pages` ID in the publish run and the `stage` upload output. Do not confuse the Pages deployment ID with the artifact ID.
8. Before the copy expires, repeat steps 4–5 in a new directory using that deployed artifact ID and its **new** ZIP hash. Require the **original** reviewed tar hash and identical extracted files. Check the served files against that copy, the redirect, saved session and live flow. Record any missing evidence as unverified. To roll back, restore reviewed source in a new revision and repeat the procedure.

Before deployment, the workflow rejects reruns, expired or replaced artifacts, ambiguous names and mismatched ZIP or tar hashes. If `github-pages` is absent from a complete publish-run listing, the gate retries after 2, 5 and 10 seconds, then stops. Multiple matches stop immediately. The [deployment action uses a separate listing](https://github.com/actions/deploy-pages/issues/451#issuecomment-7176127039) that can still be stale or change between checks. No workflow precheck can close that race.

**The audit runs after deployment. A failed run can leave a live site.** Neither the action outputs nor the Pages status resource expose the artifact ID. The read-only `audit` job compares the ID logged in the action's deployment request with the staged ID. Missing, unreadable, ambiguous or different evidence fails the run. The log records the request, not an independent confirmation of what Pages served. The audit cannot prevent or undo publication. Check the deployment and served files before taking further action. Never automatically retry a deployment.

The receipt identifies the original ZIP by ID and SHA-256. `verify` compares its sole member byte for byte with the tar that the Pages action packaged. `stage` checks both hashes itself before writing that tar. Re-upload assigns a new ID and can change the ZIP hash because ZIP headers include timestamps. `publish` compares the new ID and ZIP SHA-256 to the upload outputs and requires the original tar SHA-256 inside it. Never substitute an action's download status for these checks.

### Commands for steps 3–8

Use the variables and functions above with the current verified SHA and tree. The [2026-03-10 dispatch API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) returns `workflow_run_id`. Never select the latest run or repeat an uncertain dispatch. Read back the specific run immediately and again after completion. Wait in Actions, not in an unbounded loop.

```bash
dispatch=$r/actions/workflows/pages.yml/dispatches
inspect_run() {
  api "$r/actions/runs/$1" | jq -e --arg s "$SHA" --arg id "$1" '
    select((.id|tostring) == $id and .run_attempt == 1 and .head_sha == $s and .head_branch == "main"
      and .event == "workflow_dispatch" and .path == ".github/workflows/pages.yml" and .actor.login == "ethan-wickstrom")
    | {id,html_url,head_sha,actor:.actor.login,status,conclusion}'
  api "$r/actions/runs/$1/attempts/1/jobs" --paginate --jq '.jobs[] | [.name,.conclusion]'
  api "$r/actions/runs/$1/artifacts" --paginate --jq '.artifacts[] | {name,id,digest,expired,expires_at}'
}
check_tip
VERIFY=$(api -X POST "$dispatch" -f ref=main | jq -er '.workflow_run_id')
inspect_run "$VERIFY"
```

After completion repeat `inspect_run "$VERIFY"`. Require `success`, successful `verify`, skipped release jobs and exactly one live `pages-review`. Complete steps 4–5 above. Only the owner proceeds after comparing the receipt to the recorded IDs and independently computed hashes:

```bash
read -rp 'Reviewed receipt: ' RECEIPT
ZIP=$(shasum -a 256 pages.zip | cut -d' ' -f1)
TAR=$(shasum -a 256 artifact.tar | cut -d' ' -f1)
test "$RECEIPT" = "$VERIFY/$SHA/${ID:?}/$ZIP/$TAR"
check_tip
PUBLISH=$(api -X POST "$dispatch" -f ref=main -f "inputs[review]=$RECEIPT" | jq -er '.workflow_run_id')
inspect_run "$PUBLISH"
```

Repeat `inspect_run "$PUBLISH"` after completion. Require `success` for the run, `stage`, `Publish Pages` and `audit`. Perform steps 7–8 with the new ID, in a fresh directory. After extracting the verified copy into `site`, compare every file without sending credentials to the public host:

```bash
check_tip
URL=$(api "$r/pages" | jq -er 'select(.build_type == "workflow" and .public) | .html_url')
test "${URL%/}" = https://ethan-wickstrom.github.io/venn
find site -type f -print0 | while IFS= read -r -d '' file; do
  curl --fail --silent --show-error --max-time 30 "${URL%/}/${file#site/}" | cmp "$file" -
done
curl -sSI --max-time 30 "${URL%/}"
```

Confirm the slash redirect and test the root URL and live flow in a browser. A mismatch, missing log or unavailable site leaves the release unverified. The first push, Pages creation, automatic settings, policy enforcement, dispatch responses, artifact visibility, audit log format and public delivery all need hosted confirmation.

## Maintain the checks

Review upstream release notes and `bun.lock` changes together. Verify each action SHA against the publisher's release before changing it. Run `actionlint .github/workflows/pages.yml` if available. Test a frozen install on Linux as well as locally. Follow the [Effect reference rules](README.md#effect-reference). Never refresh live recordings just to make a failing assertion pass.

`trustedDependencies: []` disables Bun's [default dependency script allowlist](https://bun.com/docs/pm/lifecycle). The project's own `prepare` still runs `svelte-kit sync && effect-tsgo patch --typescript --oxlint`. After a dependency change, run `bun pm untrusted` in a fresh install. Review any blocked script and its package before granting an exception. Do not trust all packages or skip the project's setup.

For [Wikimedia throttling](https://www.mediawiki.org/wiki/API:Rate_limits), check the response status, Action API error code, and browser-visible `Retry-After`. The engine pauses new requests per host in one client. It cannot coordinate tabs or cancel calls already in flight. Search does not automatically resubmit. Retry after the pause. Test recovery with scripted responses rather than deliberately triggering a live limit.
