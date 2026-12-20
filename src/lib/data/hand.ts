export const BY_HAND: Readonly<Record<string, { readonly template: string; readonly over?: boolean; readonly trim?: RegExp }>> = {
	P361: { template: '{C} in {P361}', over: true },
	P166: { template: '{C} that won the {P166}', over: true },
	P1411: { template: '{C} nominated for the {P1411}', over: true },
	P397: { template: '{C} of {P397}' },
	P674: { template: '{C} featuring {P674}' },
	P2629: { template: '{C} rated {P2629} by the BBFC', trim: /\s+certificate$/iu },
	P1657: { template: '{C} rated {P1657} by the MPA' },
	P1981: { template: '{C} rated {P1981}' },
};

export const THE_NAMES: ReadonlySet<string> = new Set([
	'National Film Registry', 'Sun', 'Moon', 'euro', 'European Union', 'United States', 'United Kingdom', 'Netherlands',
	'Philippines', 'Beatles', 'Rolling Stones', 'Solar System', 'Milky Way', 'Olympic Games', 'Criterion Collection',
]);
