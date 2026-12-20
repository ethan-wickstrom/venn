# Guess a list

Name two things and answer questions about what belongs with them. The page compares Wikidata sets and Wikipedia categories, then suggests a list you can edit and export. Counts and suggestions depend on the available records and query limits.

## Run it

Use the Bun version pinned by `packageManager` in `package.json` and the Node version in `.node-version`. Bun installs dependencies and runs scripts. Let Vite, Vitest, SvelteKit and Svelte Check use their Node shebangs. Forcing `--bun` breaks [TypeScript 7’s synchronous API](https://github.com/microsoft/TypeScript/issues/66006). Verification also needs Python 3 (standard library only) and Chrome. Set `CHROME_BIN` if Chrome is outside the macOS default location or Linux `PATH`.

```sh
bun install --frozen-lockfile
bun run dev        # the page with hot reload
bun run verify     # tsrs, Oxlint (@effect/tsgo), Svelte Check, Vitest, offline Pages gate, static build, Chrome under /project/
```

Use `bun run test` for Vitest. `bun test` selects Bun's own runner. Run `bun run build` to include the Paper Shaders notice through `postbuild`.

Serve `build/` over HTTP at a directory URL ending in `/`. The page uses relative assets. The session follows `#` in the URL, so anyone with a copied link can see your examples and answers. Live searches and queries go directly to external services.

See the [release checklist](RELEASE.md) for clean builds, source credits, live checks, and manual publication. Pushes and pull requests only verify the site.

Runtime descriptions come only from Wikidata. Wikipedia supplies search rankings, article titles and categories. The [shipped content notes](RELEASE.md#shipped-content) cover the separate owner review of generated titles and Wikipedia-derived article usage.

## How it is put together

- `src/lib/contract.ts` is the only contract with the engine. The page sends the whole session as commands and shows the View that comes back. It never computes a chance.
- `src/lib/commands.ts` says what a list of commands means before the engine reads it: who is named, the line of past answers, and each edit a person can make, as functions from commands to commands. The engine uses the same `namedIn`.
- `src/lib/machine.ts` is the shape every stateful part has: a state machine written as data, with a first state and one pure function, `step(state, event)`, that returns the next state and the effects it asks for. `actor` runs one, an event at a time. `machine.svelte.ts` makes its state reactive.
- `src/lib/page/` holds the page's three machines: `session.ts` (the commands, their labels, Start over and its undo), `showing.ts` (the View on the page and the run that will replace it) and `peek.ts` (the look at a list a person points at). None imports another, and none performs an effect. A test holds every machine to that.
- `src/lib/page.svelte.ts` is the one place that knows all three. It turns what a person does into events, carries one machine's effects to another (a changed session is written to the address and asked of the engine; a shown View teaches the session its labels), and reaches the engine and the address only through the two parameters it is made with.
- `src/lib/browser.ts` provides the browser platform callbacks (`startBrowserHost`, called strictly inside mount) for the address bar, file downloads, and optional `window.listEngine` override in development.
- `src/lib/start.ts` owns the single `BrowserRuntime.runMain` `PageHost` root: `@effect/platform-browser/Clipboard`, a `Queue.sliding<string>(1)` drain loop for coalesced address writes, 10 s / teardown-safe CSV blob-URL revocation, per-instance `Notice` slots, `source.opening` / dev `Dials` tasks, and a lazy child-scoped `Connection`. It loads `engine/index.ts`, `engine/net.ts` and the title data (or `fixtures/session.ts` when `VITE_FIXTURES=1`) behind thunks via `Session.lazy` (`RcRef` + `Layer.build`), retrying failed chunk loads.
- `src/lib/application.ts` replaces stale subscriptions separately for search, preview and the current list using synchronous `FiberMap` registration. Reads shared across views belong to the page. Closing the connection interrupts only the child program and releases its resources; unmounting disposes the `PageHost` root.
- `src/lib/address.ts` reads and writes the session in the address, returning `Result` and `Option` instead of throwing.
- `src/lib/ui/` holds the components. A component with more state than a flag keeps it in a machine beside it (`combobox.ts`, `question.ts`, `work.ts`, `notice.ts`) and carries out that machine's effects itself: its timers, focus and scrolling. `notice.svelte.ts` runs each `Notice` instance's clipboard write and 2.4 s stay timer inside its own `PageHost` slot. What leaves the page (the clipboard, a saved file, the live region) comes in as the `outside` prop. Each animated one starts with a storyboard comment and its timing and element constants. `storyboard.ts` holds the timing of one answer, which several components share.
- `src/app.css` defines the dark palette, type scale, weights, shadows, corner radii and motion curves. `src/routes/+layout.svelte` loads Host Grotesk and Geist Mono for the `--sans` and `--mono` font stacks.

## Fixtures

Run `VITE_FIXTURES=1 bun run dev` to use `src/lib/fixtures/recorded.json` instead of the live engine. Open a scene with `#fixture=asking`, `#fixture=guessed`, or `#fixture=error`. Never publish this build.

`bun run fixtures` needs `../sketches/data.json` from outside this checkout. Separately, `bun run record` requests missing live answers for `src/lib/engine/session.recorded.json`. Both rewrite data. Review the diff separately from engine changes. Neither runs in CI.

## Effect reference

`repos/effect` is a [squashed subtree](https://effect.website/blog/the-one-weird-git-trick-that-makes-coding-agents-more-effect-ive) for offline source and test lookup. It adds about 87 MiB per checkout at 4.2.1. Squashing keeps upstream history out of the stack, but each update still stores changed files. Preserve the squash commit and its `git-subtree-*` trailers.

Import the installed package only. For an upgrade, update the exact dependency and `bun.lock`. Refresh the read-only squash from the matching upstream `effect@<version>` tag in the same stack. Compare the complete reference tree with that tag, including file modes and links. Matching package versions alone cannot establish this. Run `bun run verify` before advancing `main`.
