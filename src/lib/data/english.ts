const IRREGULAR: Record<string, string> = {
	man: 'men', woman: 'women', person: 'people', child: 'children', foot: 'feet', tooth: 'teeth', goose: 'geese',
	mouse: 'mice', louse: 'lice', ox: 'oxen', genus: 'genera', alumnus: 'alumni', alumna: 'alumnae', criterion: 'criteria',
	phenomenon: 'phenomena', datum: 'data', bacterium: 'bacteria', medium: 'media', stratum: 'strata', cactus: 'cacti',
	fungus: 'fungi', taxon: 'taxa', nucleus: 'nuclei', radius: 'radii', stimulus: 'stimuli', locus: 'loci', octopus: 'octopuses',
	index: 'indices', appendix: 'appendices', vertex: 'vertices', matrix: 'matrices', larva: 'larvae', alga: 'algae',
	hero: 'heroes', potato: 'potatoes', tomato: 'tomatoes', echo: 'echoes', veto: 'vetoes', torpedo: 'torpedoes',
	knife: 'knives', wife: 'wives', life: 'lives', leaf: 'leaves', wolf: 'wolves', half: 'halves', shelf: 'shelves',
	calf: 'calves', loaf: 'loaves', thief: 'thieves', elf: 'elves', self: 'selves', die: 'dice', quiz: 'quizzes',
	gas: 'gases', lens: 'lenses',
};

const UNCHANGED = new Set([
	'species', 'series', 'deer', 'sheep', 'fish', 'aircraft', 'spacecraft', 'hovercraft', 'offspring', 'swine', 'moose',
	'bison', 'salmon', 'trout', 'means', 'news', 'people', 'police', 'cattle', 'clothes', 'headquarters', 'crossroads',
	'equipment', 'information', 'software', 'hardware', 'music', 'art', 'literature', 'furniture', 'mathematics',
	'physics', 'economics', 'politics', 'athletics', 'gymnastics', 'chess', 'jewelry', 'jewellery', 'luggage',
]);

const NOT_MAN = new Set(['human', 'german', 'roman', 'norman', 'shaman', 'talisman', 'caiman', 'ottoman', 'oman', 'walkman', 'ataman', 'cayman', 'brahman', 'dolman', 'desman', 'turkoman', 'turkman', 'pullman', 'superman', 'batman', 'birdman', 'caveman']);

const PREPOSITION = /\s(?:of|in|at|for|from|on|by|to|with|under|without|about|against|between|during)\s/i;

const caseLike = (like: string, word: string) => (like[0] !== like[0].toLowerCase() ? word[0].toUpperCase() + word.slice(1) : word);

export function pluralWord(word: string): string {
	const w = word.toLowerCase();
	if (!/[a-z]$/i.test(word) || /^[A-Z0-9]{2,}$/.test(word)) return word + 's';
	if (IRREGULAR[w]) return caseLike(word, IRREGULAR[w]);
	if (UNCHANGED.has(w)) return word;
	if (/(?:ies|[sxz]es|[cs]hes|[^aeiousy'’]s)$/.test(w)) return word;
	if (!NOT_MAN.has(w) && (w.endsWith('woman') || /[^aeiou]man$/.test(w))) return word.slice(0, -3) + 'men';
	if (/[^aeiou]y$/.test(w)) return word.slice(0, -1) + 'ies';
	if (/(?:s|x|z|ch|sh)$/.test(w)) return w.endsWith('sis') ? word.slice(0, -2) + 'es' : word + 'es';
	if (/[^f]fe$/.test(w)) return word.slice(0, -2) + 'ves';
	return word + 's';
}

export function plural(phrase: string): string {
	const text = phrase.trim();
	if (!text) return text;
	const bare = text.replace(/\s*\([^()]*\)$/, '');
	if (bare !== text && bare) return plural(bare);
	const m = PREPOSITION.exec(text);
	const head = m ? text.slice(0, m.index) : text, rest = m ? text.slice(m.index) : '';
	const at = head.lastIndexOf(' ');
	return head.slice(0, at + 1) + pluralWord(head.slice(at + 1)) + rest;
}

export const fold = (s: string): string => s.split('').map((c) => { const l = c.toLowerCase(); return l.length === 1 ? l : c; }).join('');

const WORD = /[\p{L}\p{N}'’]/u;
const wordChar = (c: string | undefined) => c !== undefined && WORD.test(c);

export function findWord(hay: string, needle: string, from = 0): number {
	if (!needle) return -1;
	const h = fold(hay), n = fold(needle);
	for (let i = h.indexOf(n, from); i !== -1; i = h.indexOf(n, i + 1)) {
		if (!wordChar(h[i - 1]) && !wordChar(h[i + n.length])) return i;
	}
	return -1;
}

export const capital = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
