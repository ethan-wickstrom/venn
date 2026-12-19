# The engine

The engine guesses the list a person means from a few things they name. It runs in a Web Worker. It speaks the contract in `../contract.ts`: the page sends the whole session as a list of commands, and the engine answers with Views. It reads which things are named with the same function the page uses, `namedIn` in `../commands.ts`.

## How the page uses it

Import `createSession` from `./index.ts` and make one session per worker.

```js
import { createSession } from './engine/index.ts';

// What the engine does outside itself. It reaches for none of these on its own.
const platform = { fetch: (...request) => fetch(...request), wait: (ms) => new Promise((go) => setTimeout(go, ms)) };
const session = createSession(platform, { titleOf, theData }); // both from ../data/titles.ts
for await (const view of session.run(commands)) show(view); // the last View is final
const suggestions = await session.search('Ali', ['Q184843']);
```

`run(commands, stop)` returns an async iterable of Views, so it fits `Session.run` in `../serve.ts` as it is. The first View comes at once. More Views follow while Wikidata answers. The last one is complete. `stop` is an optional `AbortSignal`: once it is aborted the run ends at its next step, and what it gave so far is not a complete View. A View it had already begun may still come, so a caller that stops a run also ignores it, as `../serve.ts` does. Runs do not end one another, so a caller that asks twice decides which answer it still wants.

`search(text, named)` returns suggestions for the name being typed. Each suggestion lists up to three facts it shares with the things already named, in plain words. Suggestions that share a fact come first. The ranking comes from English Wikipedia's prefix search, which knows which "Alien" most people mean, with Wikidata's own search filling in things that have no English article.

The platform is required: `fetch` sends every request, and `wait` is the pause before a busy service is asked again and before a list is read again. A test gives a `fetch` that answers from a recording and a `wait` that returns at once, or one that returns when the test says so.

Every answer from the network is parsed where it arrives, in `net.ts`, with the small parsers in `parse.ts`. A request names the shape it needs, and a SPARQL query names the variables every row must bind. An answer of another shape is an `Error` that says where it was wrong, e.g. `query.pages[2].title is not text`, and the rest of the engine reads only parsed values.

The page may set two options.

- `titleOf` is the page's function for list titles. Without it the engine uses its own simpler wording.
- `theData` says which names take "the", from the page's titles data. Without it the engine goes by the name's last word.

The rest is fixed in `session.ts`. `ENDPOINTS` lists the query services in the order the engine asks them: query.wikidata.org first, then query-next.wikidata.org, then qlever.dev. The order should flip on 1 February 2027. Every request carries an `Api-User-Agent` header with the site's name, `SITE_AGENT`, which should name the site's address once it has one. At most three queries are in flight at once.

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

Naming the second thing starts one read of Wikidata for that set of named things. It takes about six round trips of batched queries, each with a time limit, and about 30 requests in all, including names and pictures.

1. The named things' statements, names and English Wikipedia titles.
2. The values above those statements along Wikidata's hierarchies, in one query, and the Wikipedia categories both articles are in, in one call.
3. How many things have each shared fact, counted only up to 3,001 so no count is slow, beside the members of the four smallest shared categories.
4. The members of the most natural small facts, in one query, beside the Wikipedia lists and categories that state the same rules.
5. The loaded things' values for the shared facts' properties, and their Wikipedia editions.

A first guess comes after step 3, while the phase is still `reading`. The first question comes after step 5. On this machine's shared connection the first question for Alien and Blade Runner came about 4.3 seconds after the second name. Facts with more than 3,000 members are never counted or loaded, since a list that large is never the one a person means. A query that runs out of time is given up, and `status.slow` says so.

## What the page can rely on

- Each answer is computed in memory. The engine never rebuilds the candidate lists for an answer, so a View after an answer comes in tens of milliseconds. Only a new name, or a thing the engine has not loaded, waits for the network.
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
- `query` holds the SPARQL that rebuilds the guessed table, with a link that opens it on query.wikidata.org.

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
- `session.ts` carries out every read, keeps what was read, and emits Views. `cache.ts` is what it keeps them in: each key is read once. What could not be read is not kept: the thing goes by its id or the cell stays empty in that View, and the next run asks again. The candidate lists say what they lack themselves, in `gaps`, and a read that lacks something is read again behind the next run. The client keeps every answer it got, so the new read asks only for what is missing, and it takes the old one's place unless it lacks the very same things. After such a read the lists are left alone for ten seconds, then twenty, and so on, so a query that no service will ever answer is not asked with every run. What the session worked out from the old read goes with it.
- `parse.ts` reads a network answer into a type the engine owns.
- `fold.ts` folds the commands into the named things, the answers and the columns.
- `space.ts` builds the candidate lists for one set of named things, with their priors.
- `belief.ts` turns answers into chances.
- `ask.ts` chooses the next question.
- `decide.ts` works out the guess, the phase and each answer's outcome.
- `view.ts` builds the View, the table, the columns and the query from what was read. It reads nothing itself: `needs` says what a View still waits for, as data, and the session reads it.
- `words.ts` words facts and lists when the page gives no `titleOf`.
- `wikidata.ts` holds every query the engine sends. `net.ts` sends them. A read returns an Error when it brought nothing, or what it got together with its gaps: the parts no service answered for. A part that was answered when asked another way is no gap, and neither is a query the engine can do without that ran out of time.
- `facts.ts` and `bits.ts` are small pure helpers. `md5.ts` builds picture addresses.
- `weights.ts` and `static.ts` are tables written by a benchmark, `bench/`, that is not in this project. They cannot be regenerated here.

`session.test.ts` runs the engine on Wikidata's recorded answers in `session.recorded.json`. A request is found by its exact text, so after a change to a query those tests reach, `npm run record` asks the live services again and rewrites the recording.

A benchmark or a test measures the engine from outside: it gives the platform, so it can count and time every request, and it can time each `run` itself.
