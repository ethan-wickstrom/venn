# Direction

- Preserve the earlier Venn interface from onboarding through the accepted list. Earn trust through accurate results and honest limits. Keep statement diagnostics out of the UI.
- Owner direction for now: no backwards compatibility, deprecations, LTS, versioning or migrations. Replace old paths and their callers outright. Replace hand-written boundaries and deprecated upstream APIs when an installed library covers the required behavior. Test that behavior first.

## Engineering rules

- Use Bun for the runtime, package manager and script runner. Check [Bun’s current resources](https://bun.com/llms.txt) before changing the toolchain. Keep Vite and Vitest. Run `bun run test`, never `bun test`. Do not add dotenv.
- Keep the Node shebangs for Kit sync, Svelte Check, Vite and Vitest. Forcing Bun breaks [TypeScript 7’s sync channel](https://github.com/microsoft/TypeScript/issues/66006) at `stdout._handle.fd`. Retest each command separately before removing Node.
- Model real types in application code, scripts and tests. Never use `any`. Narrow external data instead of asserting its type with `as`.
- Target modern browsers. Keep Vite’s preload defaults and require a demonstrated browser need before adding polyfills. Use Effect v4 or newer.

Adapted from [TigerStyle](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md):

- Bound work, retries and waits. Assert arguments, return values, preconditions, postconditions and invariants.
- Use simple, explicit control flow. Keep only abstractions that express the domain.
- Pace WDQS starts independently of external events. A tab waking up must not release a burst.

## Before you change things

- Read the [README](README.md), [engine guide](src/lib/engine/README.md) and [release checklist](RELEASE.md). Use `jj` for repository operations. Get owner approval before pushing, dispatching or publishing. Leave the release dispatch to the owner after final source, artifact and action review.
- Before changing WDQS endpoints, queries or pacing in `src/lib/engine/{wdqs,net,wikidata,view}.ts`, read the [migration guide](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/WDQS_backend_update/Migrate) and [timeline](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/WDQS_backend_update/Learn).

## Verify

- Run `bun run verify`. For workflow edits, also run `actionlint .github/workflows/pages.yml`. The offline gate test simulates artifact handoff across verify, stage and publish. It cannot test hosted permissions or deployment. Never refresh recordings to make an assertion pass.
- Keep search, row details and column lookup in separate one-input forms without submit buttons. Let the browser distinguish an IME commit from submission. A synthetic key event cannot verify that distinction.
- For visual changes, use [fixtures](README.md#fixtures) and inspect desktop and narrow screenshots of the affected states.

## Lint and types

- `bun run lint` runs Oxlint with every rule of Effect's own linter (`@effect/tsgo`) and the Effect team's Oxlint tuning; `bun run check:types` type-checks with Effect's patched tsrs. Configure them from principle and the Effect authors' guidance, never to fit existing code. Never add a disable comment.
- Treat each finding as a pointer back to Effect's design, not a style complaint. Fix the cause: put absence and failure in the types, make effects values with their requirements and errors, compose dependencies once at the root, decode every boundary with Schema. A change that only satisfies the rule's text is gaming it.
- Use ast-grep (load its skill) for structural searches and mechanical rewrites, with inline rules only. Add no ast-grep rule or config files.

## Effect

- Before writing Effect code, read `node_modules/effect/AGENTS.md` completely and follow its links when required. It ships with the installed version and matches `repos/effect/LLMS.md` at 4.2.1. For APIs and concepts the guide does not cover, search `node_modules/effect/src`. Check the relevant implementation in `packages/effect/src`, its tests in `packages/effect/test`, and the examples linked from that guide, all under `repos/effect`.
- Treat `repos/effect` as read-only reference material. Import from the installed `effect` package, never from the subtree. Keep application edits and searches scoped to `src` and `scripts`.
- When upgrading Effect, update `bun.lock` and [refresh the reference](README.md#effect-reference) in the same stack.

Owner conventions from the project's Effect v4 style guide:

- Default to `Effect.gen` for effectful work. Return failures with `return yield* Effect.fail(...)`. Keep pure calculations synchronous.
- Discriminate unions with `_tag`. Use `effect/Match` for pattern matching and finish with `Match.exhaustive`. Do not use `switch`, `ts-pattern` or custom matchers.
- Name callback parameters explicitly. Avoid point-free calls and `flow`.
- Run effects only at the program entrypoint. Never use `runPromise`.

### Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.