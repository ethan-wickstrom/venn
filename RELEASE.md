# Release the static site

The [workflow](.github/workflows/pages.yml) checks every pull request and push to `main`. Only a manual run on `main` with the matching full commit SHA can publish. No token or Pages configuration belongs in the app.

Use [Actions artifacts](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) to ship only the checked `build/` directory. [Branch publishing](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) would require committing generated files at the branch root or in `docs/` and skipping Jekyll for `_app`. Serving this repository root would expose the wrong files.

## Check the candidate before authorizing a release

1. Review the exact `main` revision. Use a clean directory outside any running Vite tree with its own `node_modules`. Never share the optimizer cache. Record the Node, Bun, and Chrome versions. Run `bun install --frozen-lockfile`, then `SITE_REVISION="$(jj log -r main --no-graph -T commit_id)" VITE_FIXTURES=0 bun run verify` from a clean checkout of that revision. Use the same environment for a second build to compare file hashes. Without `SITE_REVISION`, SvelteKit generates a version at build time.
2. Inspect the file list and sizes. `bun run check:pages` rejects unexpected files, links, and sites at or above 1 GB. It serves the build locally at `/project/` with external data reads blocked. A test-only script in the HTML response observes the prerendered `main` node and the page’s own worker. Chrome must retain that node, show the Io chip and receive a completed Q3123 view after the slash redirect and again after reload at 320 pixels. Removing Io must replace the hash without adding a history entry. Back must leave the app and Forward must return to the edited URL. This samples hydration and interaction. It cannot establish full DOM reuse, GitHub’s routing or live service health.
3. Test live separately. Search for Io and Europa. Check the item links (Q3123 and Q3143), answer for the Galilean moons, and verify the four result IDs: Q3123, Q3143, Q3169, Q3134. Inspect partial results before accepting. Reload the link and compare the CSV with the displayed rows. Check keyboard replay, reduced motion, and a narrow screen. Record unexpected questions, failed requests, and console errors with the revision. Avoid repeated live retries.
4. Review `notices.json` against bundled packages and fonts and `NOTICE.txt` against Paper Shaders. Check rights for `static/og.png`, generated text, and course materials before making them public. The repository has no project-wide license. Third-party notices do not grant rights to the project. The owner must decide what others may reuse.

The site links to [Wikidata](https://www.wikidata.org/wiki/Wikidata:Copyright) and [Wikipedia](https://en.wikipedia.org/wiki/Wikipedia:Copyrights). Wikidata structured data uses CC0. Do not assume that covers article text or [Commons files](https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia). The app and fixtures use initials. Any future photo feature needs file-specific author, license, source and modification notices.

## Publish only with owner approval

1. Confirm the intended repository and public audience. A private repository can produce a public site. Review source history separately before sharing the repository. Check the API identification in `src/lib/engine/wdqs.ts` against the real maintainer and source URL.
2. Have the owner select **Settings → Pages → GitHub Actions**. Restrict the `github-pages` environment to `main` and require an independent reviewer where supported. The SHA check prevents accidental publication, not changes to a privileged workflow. Protect workflow changes through review.
3. Run **Site checks and manual Pages release** on `main` with `publish_sha` blank. Inspect the one-day `github-pages` artifact and hashes. Check that `publish` skipped. Stop if the runner lacks Chrome or dependencies fail to resolve.
4. After approval, dispatch again with the full reviewed SHA. Check that `main` still points there. Compare hashes with the dry run before approving the environment. Only `publish` gets Pages write and OIDC permissions. It takes the artifact from that run without checking out or executing project code.
5. Verify the returned project URL, slash redirect, `_app/version.json`, saved session, and live flow. Keep the SHA, run URL, and hashes. To roll back, restore the prior reviewed source in a new revision on `main`, repeat the checks, and authorize a new release. Never rerun an old publish job as a test.

## Maintain the checks

Review upstream release notes and `bun.lock` changes together. Verify each action SHA against the publisher's release before changing it. Run `actionlint .github/workflows/pages.yml` if available. Test a frozen install on Linux as well as locally. Follow the [Effect reference rules](README.md#effect-reference). Never refresh live recordings just to make a failing assertion pass.

`trustedDependencies: []` disables Bun's [default dependency script allowlist](https://bun.com/docs/pm/lifecycle). The project's own `prepare` still runs `svelte-kit sync`. After a dependency change, run `bun pm untrusted` in a fresh install. Review any blocked script and its package before granting an exception. Do not trust all packages or skip the project's setup.

For [Wikimedia throttling](https://www.mediawiki.org/wiki/API:Rate_limits), check the response status, Action API error code, and browser-visible `Retry-After`. The engine pauses new requests per host in one client. It cannot coordinate tabs or cancel calls already in flight. Search does not automatically resubmit. Retry after the pause. Test recovery with scripted responses rather than deliberately triggering a live limit.
