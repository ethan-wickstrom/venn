/** A Wikidata item id, e.g. "Q103569". */
export type ItemId = `Q${number}`;
export const isItem = (text: string | undefined): text is ItemId => text !== undefined && /^Q[1-9]\d*$/u.test(text);

/** A Wikidata property id, e.g. "P57". */
export type PropertyId = `P${number}`;

/** A candidate list's stable key, built from its defining facts, so the same list keeps its key across answers. */
export type ListKey = string;

export type Answer = 'yes' | 'no' | 'unsure';

/** What the person did, in order. The session is exactly this array. */
export type Command =
	/** named a thing, with any details typed beside it, e.g. ["1979"] */
	| { readonly _tag: 'name'; readonly id: ItemId; readonly cells?: ReadonlyArray<string> }
	/** removed a named thing */
	| { readonly _tag: 'unname'; readonly id: ItemId }
	/** answered "Is X on your list?" */
	| { readonly _tag: 'answer'; readonly thing: ItemId; readonly value: Answer }
	/** answered "Is your list every film Ridley Scott directed?" */
	| { readonly _tag: 'rule'; readonly list: ListKey; readonly value: Answer }
	/** pressed "This is my list" */
	| { readonly _tag: 'pick'; readonly list: ListKey }
	/** named a thing the guess left out */
	| { readonly _tag: 'missing'; readonly id: ItemId }
	/** removed a row the person does not want, as an exception */
	| { readonly _tag: 'drop'; readonly id: ItemId }
	/** added an offered column */
	| { readonly _tag: 'column'; readonly property: PropertyId }
	/** removed a column */
	| { readonly _tag: 'uncolumn'; readonly property: PropertyId };

/** A thing as the page shows it. */
export interface Thing {
	readonly id: ItemId;
	readonly label: string;
	/** Wikidata's short description, e.g. "1979 film by Ridley Scott" */
	readonly description: string;
}

/** One suggestion while typing a name. */
export interface Suggestion extends Thing {
	/** facts it shares with the things already named, in plain words, e.g. ["directed by Ridley Scott"] */
	readonly shared: ReadonlyArray<string>;
}

/** A candidate list. */
export interface List {
	readonly key: ListKey;
	/** the rule in plain words, e.g. "Films directed by Ridley Scott" */
	readonly title: string;
	/** how many things Wikidata holds on it */
	readonly size: number;
	/** how many of them the page has (a very long list is shown in part) */
	readonly loaded: number;
	/** 0 to 1, the site's belief that this is the person's list */
	readonly chance: number;
	/** the candidate lists this one lies inside */
	readonly inside: ReadonlyArray<ListKey>;
	/** a Wikipedia list or category that matches it, with how many articles it holds */
	readonly source?: { readonly label: string; readonly url: string; readonly size?: number };
}

/** A question the site asks. Every outcome is computed ahead, so each answer button can say what it will do. */
export type Question =
	/** on: the shown lists that hold the thing */
	| { readonly _tag: 'thing'; readonly thing: Thing; readonly why: string; readonly on?: ReadonlyArray<ListKey>; readonly outcomes: Readonly<Record<Answer, Outcome>> }
	| { readonly _tag: 'rule'; readonly list: ListKey; readonly text: string; readonly outcomes: Readonly<Record<Answer, Outcome>> }
	/** "Is this your whole list?" */
	| { readonly _tag: 'closing'; readonly list: ListKey; readonly text: string };

export interface Outcome {
	/** the list the site would lean to after this answer */
	readonly guess: ListKey | null;
	readonly guessTitle: string;
	readonly guessSize: number;
	/** the site's belief in that list after this answer */
	readonly chance: number;
	/** rows that would join the table */
	readonly rowsIn: number;
	/** rows that would leave it */
	readonly rowsOut: number;
	/** no question would be left after this answer */
	readonly done: boolean;
}

export type Zone = 'yours' | 'sure' | 'doubt' | 'out';

export interface Cell {
	readonly text: string;
	/** Wikidata property section for the first displayed value */
	readonly url?: string;
	/** e.g. "Wikidata" or "Our World in Data" */
	readonly source: string;
}

export interface Column {
	readonly key: string;
	/** in the person's words, e.g. "Release year" */
	readonly label: string;
	/** where the values come from, in Wikidata's words, e.g. "publication date" */
	readonly note?: string;
	readonly property?: PropertyId;
	readonly from: 'name' | 'typed' | 'offered';
	readonly searchOnly?: boolean;
}

export interface Row extends Thing {
	readonly chance: number;
	readonly zone: Zone;
	/** the person's own change, kept apart from Wikidata's record */
	readonly exception?: 'added' | 'dropped';
	/** set when only one of the two sources holds this row, e.g. a film missing from the category */
	readonly only?: 'wikidata' | 'wikipedia';
	/** one per column after the name column */
	readonly cells: ReadonlyArray<Cell>;
}

export interface Table {
	readonly columns: ReadonlyArray<Column>;
	readonly rows: ReadonlyArray<Row>;
	/** columns the person can add with one press */
	readonly offered: ReadonlyArray<Column>;
	/** rows in doubt not shown because the list is long */
	readonly more: number;
}

/** What the last command changed, in plain words and in ids, so a change is readable with motion off. */
export interface Change {
	readonly text: string;
	readonly joined: ReadonlyArray<ItemId>;
	readonly left: ReadonlyArray<ItemId>;
}

export type Phase =
	/** nothing named */
	| 'empty'
	/** one thing named */
	| 'naming'
	/** asking Wikidata about the named things */
	| 'reading'
	/** a question is open */
	| 'asking'
	/** no question would change the table */
	| 'guessed'
	/** no candidate list fits the named things and the answers */
	| 'nothing'
	/** a query service failed and none answered */
	| 'error';

export type GapKind = 'looks' | 'categories' | 'ancestors' | 'counts' | 'rules' | 'members' | 'facts' | 'fame';

export interface Status {
	readonly phase: Phase;
	readonly partial?: 'list' | 'membership';
	readonly gaps?: ReadonlyArray<GapKind>;
	/** Known coverage limits that repeating the same successful read cannot fix. */
	readonly limit?: { readonly _tag: 'unmatched'; readonly articles: number } | { readonly _tag: 'sample'; readonly loaded: number; readonly total: number };
	/** what the site is doing, with real counts, e.g. "Reading 214 facts about Alien." */
	readonly note: string;
	/** temporary network or recovery notice */
	readonly slow?: string;
	/** While reading, the step and the counts so far, so the page can log the work as it happens. */
	readonly read?: { readonly stage: ReadStage; readonly facts: number; readonly things: number; readonly lists: number };
}

/** The steps of reading, in order: the named things' entries, the facts they share, how many things share each
 *  fact, the things on the likeliest lists, and the check of every one of those things against the facts. */
export const READ_STAGES = ['start', 'things', 'shared', 'loading', 'testing'] as const;
export type ReadStage = (typeof READ_STAGES)[number];

export interface View {
	readonly status: Status;
	readonly named: ReadonlyArray<Thing>;
	/** The facts every named thing has, in plain words, with how many things share each. `kind` marks a class, e.g. "are films". */
	readonly shared: ReadonlyArray<{ readonly label: string; readonly count: number; readonly kind?: boolean }>;
	/** best first */
	readonly lists: ReadonlyArray<List>;
	/** the chance that the list is none of these */
	readonly other: number;
	readonly guess: ListKey | null;
	readonly question: Question | null;
	readonly table: Table;
	readonly change: Change | null;
	/** the query that rebuilds the guessed table */
	readonly query: { readonly sparql: string; readonly url: string } | null;
}
