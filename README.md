# The page

One prerendered SvelteKit page. A person names two things, answers a few questions and gets the whole list as a table. The design is in `../design/screen.md`.

## Run it

```sh
npm install
npm run dev        # the page with hot reload
npm run build      # writes the static site to build/
npm test           # the tests
npm run record     # asks Wikidata again for the answers the engine's tests replay
npm run check      # types and Svelte checks
```

The build uses relative addresses only, so `build/` runs from any folder, e.g. a GitHub Pages project path. The session is kept after the `#` in the address.

## How it is put together

- `src/lib/contract.ts` is the only contract with the engine. The page sends the whole session as commands and shows the View that comes back. It never computes a chance.
- `src/lib/commands.ts` says what a list of commands means before the engine reads it: who is named, the line of past answers, and each edit a person can make, as functions from commands to commands. The engine uses the same `namedIn`.
- `src/lib/machine.ts` is the shape every stateful part has: a state machine written as data, with a first state and one pure function, `step(state, event)`, that returns the next state and the effects it asks for. `actor` runs one, an event at a time. `machine.svelte.ts` makes its state reactive.
- `src/lib/page/` holds the page's three machines: `session.ts` (the commands, their labels, Start over and its undo), `showing.ts` (the View on the page and the run that will replace it) and `peek.ts` (the look at a list a person points at). None imports another, and none performs an effect. A test holds every machine to that.
- `src/lib/page.svelte.ts` is the one place that knows all three. It turns what a person does into events, carries one machine's effects to another (a changed session is written to the address and asked of the engine; a shown View teaches the session its labels), and reaches the engine and the address only through the two parameters it is made with.
- `src/lib/browser.ts` holds the page's effects on the browser: the engine's worker, the address bar, the clipboard and a saved file. `src/routes/+page.svelte` is the one place that imports them and hands them on.
- `src/lib/source.ts` names the engine the page runs and gives it its platform (`fetch`, the clock, a pause). A normal build runs `./engine/index.ts`. A build made with `VITE_FIXTURES=1` runs the stand-in in `src/lib/fixtures/`.
- `src/lib/worker.ts` runs the engine in a Web Worker. `src/lib/bridge.ts` is the page's side of it: it takes a transport as a parameter, tells the engine to stop a request that a newer one of its kind replaced, and drops stale replies. `src/lib/serve.ts` is the protocol itself, with no Worker in it, so it is tested directly and also runs on the page when a host forbids workers.
- `src/lib/address.ts` reads and writes the session in the address.
- `src/lib/ui/` holds the components. A component with more state than a flag keeps it in a machine beside it (`combobox.ts`, `question.ts`, `work.ts`, `notice.ts`) and carries out that machine's effects itself: its timers, focus and scrolling. What leaves the page (the clipboard, a saved file, the live region) comes in as the `outside` prop. Each animated one starts with a storyboard comment and its timing and element constants. `storyboard.ts` holds the timing of one answer, which several components share.
- `src/app.css` holds the visual system: one typeface family, two sizes, three weights and five warm grays per scheme.

## Fixtures

`src/lib/fixtures/recorded.json` holds engine states recorded for four pairs of things. `session.ts` replays them through the same contract, and `scenes.ts` names one state for every phase. Open a scene with `#fixture=<name>`, e.g. `#fixture=asking`, `#fixture=guessed`, `#fixture=error`.

`npm run fixtures` rebuilds the recording from `../sketches/data.json`. It asks Wikidata's query service and the Commons API for pictures, credits and statement IDs, one request at a time.

## Effect reference

`repos/effect` is a [squashed subtree](https://effect.website/blog/the-one-weird-git-trick-that-makes-coding-agents-more-effect-ive) for offline source and test lookup. It adds about 87 MiB per checkout at 4.2.1. Squashing keeps upstream history out of the stack, but each update still stores changed files. Preserve the squash commit and its `git-subtree-*` trailers.

After installing and committing the new exact version, run these commands from a clean Git checkout at that commit. In jj, use a separate Git worktree and import the resulting merge before continuing the stack.

```sh
tag="effect@$(node -p "require('./node_modules/effect/package.json').version")"
git subtree pull --prefix=repos/effect --squash https://github.com/Effect-TS/effect.git "$tag"
test "$(git rev-parse HEAD:repos/effect)" = "$(git rev-parse 'FETCH_HEAD^{tree}')"
npm run check && npm test && npm run build
```
