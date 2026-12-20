# The engine

The engine guesses the list a person means from a few things they name. It runs on the page. It speaks the contract in `../contract.ts`: the page sends the whole session as a list of commands, and the engine answers with Views. It reads which things are named with the same function the page uses, `namedIn` in `../commands.ts`.

## How the page uses it

`../start.ts` starts one scoped `PageHost` program with `BrowserRuntime.runMain` inside the page's `onMount` (keeping SSR free of browser globals and preserving the non-persisted `pagehide` bfcache guard). When the page first needs the engine, `host.connect()` builds a lazy child-scoped layer tree: `Connection` (`../application.ts`) needs `Session` (`tag.ts`), where `Session.lazy` uses `RcRef` and `Layer.build` over `Layer.unwrap` (retrying failed dynamic `import()` loads via `Transport` rather than caching a rejected import), loading `Session.layer` (`session.ts`) on `Wikidata` (`wikidata.ts`), `Wording` (`view.ts`), and `Network` (`net.ts`), which needs an `HttpClient` (the browser's fetch) and the query `Pacer` (`wdqs.ts`). Each layer's scope owns what it starts, so closing the child connection ends its reads, pauses and waits, and unmounting closes the `PageHost` root.

`Connection` gives the session, preview and search separate slots, one fiber each, registered synchronously before work begins via `FiberMap.make` and `Effect.runForkWith`. A new request in a slot interrupts the one before it, and a result is handed to the page only at an interruption point, so a replaced, cancelled or closed request cannot call back. The one-second wait before the page's retry or repair runs in the session slot and holds it, so a new session request replaces the wait. Preview failures invoke `failed` (logging defects via `Effect.logError`) so `peek` resets instead of stalling. `page.stop()` closes only the child connection; a non-persisted `pagehide` interrupts the root.

`EngineSession.run(commands, retry?, onProgress?)` returns `Effect.Effect<View, Failure>` (scoped internally, with no `NoView` sentinel). Space-read failures still yield a terminal `status.phase === 'error'` View; the `Failure` channel carries `Session.lazy` module-load `Transport` failures. Intermediate Views arrive through `onProgress` only when `present.needs` leaves more reads pending; the returned View ends the run, even if `status.partial` reports missing reads or `status.limit` reports a sample or unmatched articles. Neither a successful read nor confirmation proves that the source covers the intended set. A retry joins an active refresh rather than returning the cached partial space.

**Recovery contract.** The engine reports missing reads. The page keeps a partial `nothing` pending, including intermediate messages. Only the final failure starts one foreground retry of the same commands. Show its first usable result even if partial, or an error if still inconclusive. A background repair must not replace a question already on screen. Answer the displayed subject and confirm only the selected list key. Neither action repairs missing reads: carry the current list warning through confirmation and both exports until the engine returns a result without those gaps.

To replay this boundary, open a fresh `bun run dev` page in Chromium with clipboard permissions. Run the following in the console, then reload the root URL and repeat with `'recovered'`. Each run writes the clipboard and downloads a CSV.

```js
(await import('/src/lib/fixtures/check-recovery.ts')).checkRecovery(listPage, 'partial')
```

The test reproduces the observed message sequence with recorded Io and Europa reads, not live film data. One session runs the engine from naming through confirmation. It injects HTTP failures and skips network backoff. Only the partial run continues to refuse the P4224 read. An unexpected request fails the check. The control tests recovery of these reads, not completeness of Wikidata.

`search(text, named)` combines English Wikipedia and Wikidata search, omitting items already named. If either service cannot answer, the search fails with that `Failure`, so the page offers a retry rather than a shorter list. Only cached facts and labels contribute to shared-fact hints and ranking. A keystroke never waits for a graph query.

The engine reaches the network only through the `Network` service in `net.ts`. It needs an `HttpClient` and the query `Pacer` from `wdqs.ts`. `Network.live` sends with the browser's fetch and starts queries 350 ms apart. In a test, `Network.layerTest(reply)` answers every request with `reply`, an Effect that gives the `Response` or fails with `Unreachable` when the fake service cannot be reached, and `Pacer.layerTest` starts each query at once. Time is Effect's `Clock`. The pause before a busy host is asked again, and before a list is read again, is an `Effect.sleep`, which a test moves forward with `TestClock`.

`net.ts` caches SPARQL answers in a typed `Cache.makeWith` keyed by `SparqlKey` `(columns, query, limitMs)` (keeping distinct timeout budgets isolated and emitting `Slow` notices once per distinct `Failure` via `WeakSet`, so an optional caller never suppresses a required caller's notice and duplicate waiters do not double-emit). It sets `HttpClient.TracerPropagationEnabled` to `false` so browser requests never attach `b3` or `traceparent` headers that fail Wikimedia and WDQS CORS preflights. It decodes each SELECT answer once with the Effect schemas in `responses.ts` and validates required columns without extra allocation via `isBoundArray`. It keeps boxed Action API bodies and decodes them for each reader; a body that does not decode is evicted via `Cache.invalidateWhen` only if it is still the cached entry. Host pauses live in `Ref<HashMap<string, number>>`. The schemas describe the fields the reader uses, not the entire protocol. An unbound variable is absent. A null binding, blank node in an identity slot, or missing required variable fails the read before caching. Keep term types until the reader knows whether a value is an item, date or text. A literal containing `Q5` is not a link to a human.

`Wording` (`Context.Reference<WordingData>` in `view.ts`) supplies two optional wording overrides:

- `titleOf` is the page's function for list titles. Without it the engine uses its own simpler wording.
- `theData` says which names take "the", from the page's titles data. Without it the engine goes by the name's last word.

### Source and request boundaries

Use the [WDQS v2](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/WDQS_backend_update/Migrate) main graph for both inference and exported queries. Do not retry on a different graph: the [scholarly split](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/WDQS_graph_split) affects which entities and paths exist. A missing edge is not evidence against a real-world relationship. `wdt:` reads best-rank values without qualifiers. The list-rule query separately joins P360/P4224 statements and qualifiers. Wikipedia category membership is editorial evidence, not a Wikidata edge.

The live session spaces query starts by 350 ms and shares three slots between inference and queued Action API reads. This limits one session, not an IP or multiple tabs. The deadline starts after pacing. Cancelling a view detaches the subscriber; other views can share the underlying read. A 429 or 503, or a `maxlag` or `ratelimited` error in a 200 answer, pauses that host, using Retry-After when visible and five seconds otherwise. While a host is paused, its reads and searches fail at once with `Paused`. On `search`, the first 429/503 or throttle error pauses the host and returns `Transport` (or `InvalidAnswer` for a refusal payload); subsequent calls while paused fail fast with `Paused`. The SPARQL/GET read that met the pause asks once more after it, unless the pause outlasts that read's limit. A timeout ends that attempt. Autocomplete separately combines Wikipedia prefix and disambiguation results with Wikidata `wbsearchentities`. REST item search and prefix suggestions have distinct ranking and payloads.

Before release, recheck [limits and response codes](https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service/API), browser preflight with `Api-User-Agent`, and a two-ID query for labels and a known path. Check that an unavailable service still reports gaps through confirmation and export. Offline replays accept historical v1 answers for identical query text; they do not validate v2 coverage. Recording uses the real endpoint and can generate substantial traffic. Do not run it as a routine test.

## What each command does

- `name` adds a thing the person knows is on their list. It may come at any time, even after a guess. The engine reads the candidate lists again for the new set of named things and keeps every earlier answer. Text typed beside a name, e.g. "1979", becomes a column. When only those cells change, the lists are not read again.
- `unname` removes a named thing. The lists are read again for the things that remain.
- `answer` says whether a thing is on the list. It can be about any row, not only the thing the question asked about.
- `rule` answers "Is your list the 39 films Ridley Scott directed?". The closing question's "Not quite" is a `rule` with the value no for the guess.
- `pick` is "This is my list". The questions end and the guess stays.
- `missing` names a thing the guess left out. The engine treats it as a yes. A thing the engine has not loaded costs one short read of its facts.
- `drop` removes a row. The engine treats it as a no, and the row stays out of the table even when every list holds it.
- `column` and `uncolumn` add and remove an offered column.

## How fast it is

Naming the second thing starts a read for that set of examples. The number of requests depends on the shared facts and the size of each candidate set.

1. The named things' statements, names and English Wikipedia titles.
2. The values above those statements along Wikidata's hierarchies, in one query, and the Wikipedia categories both articles are in, in one call.
3. Counts capped at 3,001 for shared facts, alongside members of small shared categories.
4. The members of the most natural small facts, in one query, beside the Wikipedia lists and categories that state the same rules.
5. The loaded things' values for the shared facts' properties, and their Wikipedia editions.

Limits on counts and seed selection bound the search. A category and a rule with the same title can produce different sets. Keep them separate unless their memberships agree. A failed read leaves a gap even when other reads produce a plausible guess.

## What the page can rely on

- Answers reuse the current space. Membership, labels and table details may still need network reads. Keep the previous question inactive while waiting, and never replace an open question with a background refresh.
- The `status.phase` tells the page what to show. `reading` means Wikidata is still answering. `asking` means a question is open. `guessed` means no question would change the table, and the question is then the closing one, "Is this your whole list?". `nothing` means no list fits, and the page should ask for one more example. `error` means no query service answered.
- `question.outcomes` holds what each answer would do, worked out ahead. Each answer button can say it, e.g. "Yes. 39 films, then a question about The Martian".
- `question.why` names the two lists the answer tells apart.
- `lists` shows one list for each group of lists that would give nearly the same table, with the group's chance. `other` is the chance that the list is none of them.
- Each `shared` label is a phrase that follows "Both" or "All three", e.g. "are films", "were directed by Ridley Scott" or "won the Hugo Award for Best Dramatic Presentation". The facts Wikipedia's lists and categories use most come first, and facts like a film editor or a rating come last. `count` is how many things have the fact, or -1 when there are more than 3,000.
- During `reading`, a View may already carry `lists` and `guess`: a first guess from the counts alone, with no chances yet.
- `change` says in words what the last command did, with the ids of rows that joined and left the table.
- Rows the person dropped stay in `table.rows` with the zone `out` and the exception `dropped`, so the page can show them and undo the drop. Every other `out` row is left off.
- A column's `label` is in the person's words, e.g. "Release year", and its `note` is Wikidata's name for the property, e.g. "publication date". A typed column shows one value per cell, the earliest year or the first value Wikidata gives. `note` is a new optional field in `../contract.ts`.
- Every row and every question has a name. The engine reads names before it shows them, in English, else the name Wikidata keeps for every language, else the English Wikipedia title. It never asks about a thing with no Wikipedia article in any language.
- `query` holds the SPARQL that rebuilds the guessed table, with a link that opens it on query-next.wikidata.org.

## How it decides

The engine reads the named things' statements and finds the facts they all share. Each fact, and each meet of facts, is a candidate list. It loads the members of the most natural facts first, so coincidental facts do not use up the room.

A list's chance comes from three parts.

1. The prior. A list that a Wikipedia list or category states, or whose members nearly equal a category both named things are in, is the most likely. A list whose conditions each appear in such a rule comes next. A condition that no Wikipedia list or category states as a rule, e.g. a film editor, makes a list less likely, a condition on a content rating such as "15" much less likely, and so does a list only one member larger than the named things. Within these, a list that is cheaper to state is more likely.
2. The named things. A small list that holds them is more likely than a large one, because people name members of the list they mean.
3. The answers. Each answer is wrong with a small chance, larger for things few people know. One wrong answer lowers a list. It does not remove it.

"Something else" is a hypothesis of its own. It rises when the named things share only very general or technical facts, or when the answers fit no list. When it is at least as likely as all the lists together, or likelier than the best list once no question would help, the phase is `nothing` and the page should ask for one more example. Alien and Amélie end there.

The next question is the one expected to do the most to tell apart lists that would give different tables, weighted by the chance that the person knows the thing. Questions stop when none would change the table enough. The closing question follows.

## Files

- `index.ts` is the entry point.
- `errors.ts` is the leaf schema module defining `Transport`, `TooSlow`, `InvalidAnswer`, `Paused`, `Failure`, and the deeply readonly projection `FailureReason` + `toFailure` (kept free of engine imports so `../start.ts` stays bundle-split).
- `tag.ts` holds the `Session` `Context.Service` tag, `EngineSession` interface, and `Session.lazy` (`RcRef` + `Layer.build`).
- `session.ts` carries out every read, keeps what was read, and returns terminal Views while pushing progress through `onProgress`. In-flight space progress uses a `Ref` + `Deferred` watcher (`makeReading`, no `Stream`/`SubscriptionRef`). `cache.ts` is what it keeps them in: each key is read once, guarded against closed scopes via `arriving.pollUnsafe() === undefined`. What could not be read is not kept: the thing goes by its id or the cell stays empty in that View, and the next run asks again. Each `Gap` retains its `reason: FailureReason`, while `sameGaps` compares solely by `(what, of)` so backoff still activates when repeated gaps change failure reason or `cause`. After such a read the lists are left alone for ten seconds, then twenty, and so on, so a query that no service will ever answer is not asked with every run. What the session worked out from the old read goes with it.
- `responses.ts` defines the Action API and SELECT response contracts. Add any new projected variable there and name required bindings at the query site.
- `recording.ts` keys and replays offline request/response recordings for tests.
- `fold.ts` folds the commands into the named things, the answers and the columns.
- `space.ts` builds the candidate lists for one set of named things, with their priors, yielding `Wikidata`.
- `belief.ts` turns answers into chances.
- `ask.ts` chooses the next question.
- `decide.ts` works out the guess, the phase and each answer's outcome.
- `view.ts` holds `Wording` (`Context.Reference<WordingData>`) and builds the View, the table, the columns and the query from what was read. It reads nothing itself: `needs` says what a View still waits for, as data, and the session reads it.
- `words.ts` words facts and lists when the page gives no `titleOf`.
- `wikidata.ts` exposes the `Wikidata` `Context.Service` holding every query the engine sends. `net.ts` sends them and `wdqs.ts` holds the wake-safe `Pacer` (do not replace with fixed-window/token-bucket limiters that pre-reserve timers and burst on tab wake). A read fails with a `Failure` (`Transport`, `TooSlow`, `InvalidAnswer` or `Paused`) when it brought nothing. Otherwise it returns what it got together with its gaps and their `reason`. `ancestorsAll`, `ancestorsOf` discovery, and `membersMany` fall back only on `TooSlow | Transport`, failing fast on `Paused | InvalidAnswer`; `test` falls back stepwise strictly on `TooSlow`. A failed read is never stood in for by an empty answer.
- `facts.ts` and `bits.ts` are small pure helpers. Labels supply the same initial in the diagram and the table. The offline label answers are projections of the original recording with the image column removed.
- `weights.ts` and `static.ts` are tables written by a benchmark, `bench/`, that is not in this project. They cannot be regenerated here.

`session.test.ts` looks up each request by exact text in `session.recorded.json`. The original compact fixture kept values but discarded RDF term types. Its restored bindings use synthetic types (HTTP(S) strings as IRIs, other strings as literals, with xsd:dateTime inferred for full UTC timestamps in ?d and ?v). They test replay, not live RDF metadata. New recordings retain the response JSON including language and datatype. `bun run record` makes live requests for missing keys only.

A benchmark or a test measures the engine from outside: it provides `Network.layerTest`, so it can count and time every request, and it can time each `run` itself.
