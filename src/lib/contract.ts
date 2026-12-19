/** A Wikidata item id, e.g. "Q103569". */
export type ItemId = `Q${number}`;

/** A Wikidata property id, e.g. "P57". */
export type PropertyId = `P${number}`;

/** A candidate list's stable key, built from its defining facts, so the same list keeps its key across answers. */
export type ListKey = string;

export type Answer = 'yes' | 'no' | 'unsure';

/** What the person did, in order. The session is exactly this array. */
export type Command =
	| { t: 'name'; id: ItemId; cells?: string[] } // named a thing, with any details typed beside it, e.g. ["1979"]
	| { t: 'unname'; id: ItemId } // removed a named thing
	| { t: 'answer'; thing: ItemId; value: Answer } // answered "Is X on your list?"
	| { t: 'rule'; list: ListKey; value: Answer } // answered "Is your list every film Ridley Scott directed?"
	| { t: 'pick'; list: ListKey } // pressed "This is my list"
	| { t: 'missing'; id: ItemId } // named a thing the guess left out
	| { t: 'drop'; id: ItemId } // removed a row the person does not want, as an exception
	| { t: 'column'; property: PropertyId } // added an offered column
	| { t: 'uncolumn'; property: PropertyId }; // removed a column

/** A thing as the page shows it. */
export interface Thing {
	id: ItemId;
	label: string;
	description: string; // Wikidata's short description, e.g. "1979 film by Ridley Scott"
	image?: string; // a thumbnail URL from Wikimedia Commons at a standard width (60 or 120 px), when the item has one
	credit?: { author: string; license: string; url: string }; // who made the picture, its license, and its file page
}

/** One suggestion while typing a name. */
export interface Suggestion extends Thing {
	shared: string[]; // facts it shares with the things already named, in plain words, e.g. ["directed by Ridley Scott"]
}

export interface FactSource { property: string; value: string; valueLabel?: string; indirect?: string[] }

/** A candidate list. */
export interface List {
	key: ListKey;
	title: string; // the rule in plain words, e.g. "Films directed by Ridley Scott"
	size: number; // how many things Wikidata holds on it
	loaded: number; // how many of them the page has (a very long list is shown in part)
	chance: number; // 0 to 1, the site's belief that this is the person's list
	inside: ListKey[]; // the candidate lists this one lies inside
	source?: { label: string; url: string; size?: number }; // a Wikipedia list or category that matches it, with how many articles it holds
}

/** A question the site asks. Every outcome is computed ahead, so each answer button can say what it will do. */
export type Question =
	| { kind: 'thing'; thing: Thing; why: string; on?: ListKey[]; outcomes: Record<Answer, Outcome> } // on: the shown lists that hold the thing
	| { kind: 'rule'; list: ListKey; text: string; outcomes: Record<Answer, Outcome> }
	| { kind: 'closing'; list: ListKey; text: string }; // "Is this your whole list?"

export interface Outcome {
	guess: ListKey | null; // the list the site would lean to after this answer
	guessTitle: string;
	guessSize: number;
	chance: number; // the site's belief in that list after this answer
	rowsIn: number; // rows that would join the table
	rowsOut: number; // rows that would leave it
	done: boolean; // no question would be left after this answer
}

export type Zone = 'yours' | 'sure' | 'doubt' | 'out';

export interface Cell {
	text: string;
	url?: string; // Wikidata property section for the first displayed value
	source: string; // e.g. "Wikidata" or "Our World in Data"
}

export interface Column {
	key: string;
	label: string; // in the person's words, e.g. "Release year"
	note?: string; // where the values come from, in Wikidata's words, e.g. "publication date"
	property?: PropertyId;
	from: 'name' | 'typed' | 'offered';
	searchOnly?: boolean;
}

export interface Row extends Thing {
	chance: number;
	zone: Zone;
	exception?: 'added' | 'dropped'; // the person's own change, kept apart from Wikidata's record
	only?: 'wikidata' | 'wikipedia'; // set when only one of the two sources holds this row, e.g. a film missing from the category
	cells: Cell[]; // one per column after the name column
}

export interface Table {
	columns: Column[];
	rows: Row[];
	offered: Column[]; // columns the person can add with one press
	more: number; // rows in doubt not shown because the list is long
}

/** What the last command changed, in plain words and in ids, so a change is readable with motion off. */
export interface Change {
	text: string;
	joined: ItemId[];
	left: ItemId[];
}

export type Phase =
	| 'empty' // nothing named
	| 'naming' // one thing named
	| 'reading' // asking Wikidata about the named things
	| 'asking' // a question is open
	| 'guessed' // no question would change the table
	| 'nothing' // no candidate list fits the named things and the answers
	| 'error'; // a query service failed and none answered

export interface Status {
	phase: Phase;
	partial?: 'list' | 'membership';
	/** Known coverage limits that repeating the same successful read cannot fix. */
	limit?: { kind: 'unmatched'; articles: number } | { kind: 'sample'; loaded: number; total: number };
	note: string; // what the site is doing, with real counts, e.g. "Reading 214 facts about Alien."
	slow?: string; // set when a query service is slow or failed, e.g. "query.wikidata.org did not answer, trying QLever"
	/** While reading, the step and the counts so far, so the page can log the work as it happens. */
	read?: { stage: ReadStage; facts: number; things: number; lists: number };
}

/** The steps of reading, in order: the named things' entries, the facts they share, how many things share each
 *  fact, the things on the likeliest lists, and the check of every one of those things against the facts. */
export const READ_STAGES = ['start', 'things', 'shared', 'loading', 'testing'] as const;
export type ReadStage = (typeof READ_STAGES)[number];

export interface View {
	status: Status;
	named: Thing[];
	/** The facts every named thing has, in plain words, with how many things share each. `kind` marks a class, e.g. "are films". */
	shared: { label: string; count: number; kind?: boolean; source?: FactSource }[];
	lists: List[]; // best first
	other: number; // the chance that the list is none of these
	guess: ListKey | null;
	question: Question | null;
	table: Table;
	change: Change | null;
	query: { sparql: string; url: string } | null; // the query that rebuilds the guessed table
}

export type ToWorker =
	| { type: 'session'; id: number; commands: Command[]; retry?: boolean }
	| { type: 'cancel'; id: number } // the answer to request `id` is no longer wanted
	| { type: 'search'; id: number; text: string; named: ItemId[] };

/** Messages from the worker. A session may send several views as data arrives; the last one with done is final. */
export type FromWorker =
	| { type: 'view'; id: number; view: View; done: boolean }
	| { type: 'suggestions'; id: number; items: Suggestion[] }
	| { type: 'error'; id: number; message: string };
