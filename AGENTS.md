# Direction

- Preserve the earlier Venn interface from onboarding through the accepted list. Earn trust through accurate results and honest limits. Keep statement diagnostics out of the UI.
- Owner direction for now: no backwards compatibility, deprecations, LTS, versioning or migrations. Replace old paths and their callers outright. Replace hand-written boundaries and deprecated upstream APIs when an installed library covers the required behavior. Test that behavior first.

## Engineering rules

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

## Effect

- Before writing Effect code, read `repos/effect/LLMS.md`. Check the relevant implementation in `packages/effect/src`, its tests in `packages/effect/test`, and the examples linked from that guide, all under `repos/effect`.
- Treat `repos/effect` as read-only reference material. Import from the installed `effect` package, never from the subtree. Keep application edits and searches scoped to `src` and `scripts`.
- When upgrading Effect, update `bun.lock` and [refresh the reference](README.md#effect-reference) in the same stack.

Owner conventions from the project's Effect v4 style guide:

- Default to `Effect.gen` for effectful work. Return failures with `return yield* Effect.fail(...)`. Keep pure calculations synchronous.
- Discriminate unions with `_tag`. Use `effect/Match` for pattern matching and finish with `Match.exhaustive`. Do not use `switch`, `ts-pattern` or custom matchers.
- Name callback parameters explicitly. Avoid point-free calls and `flow`.
- Run effects only at the program entrypoint. Never use `runPromise`.
