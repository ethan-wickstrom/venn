import { describe, expect, it } from '@effect/vitest';
import type { Answer, Outcome, Question } from '#lib/contract.ts';
import { questionCard, type State } from './question.ts';

const outcome: Outcome = {
	guess: 'list',
	guessTitle: 'Moons of Jupiter',
	guessSize: 4,
	chance: 0.9,
	rowsIn: 0,
	rowsOut: 0,
	done: false
};
const outcomes: Readonly<Record<Answer, Outcome>> = { yes: outcome, no: outcome, unsure: outcome };

const closingQuestion: Question = { _tag: 'closing', list: 'list', text: 'Is this your whole list?' };
const thingQuestion: Question = {
	_tag: 'thing',
	thing: { id: 'Q3123', label: 'Io', description: 'moon of Jupiter' },
	why: 'Tells two lists apart.',
	outcomes
};
const ruleQuestion: Question = {
	_tag: 'rule',
	list: 'list',
	text: 'Is your list every Galilean moon?',
	outcomes
};

describe('questionCard closing button press state', () => {
	const card = questionCard({ questionIn: 120, working: 400 });

	const openOn = (question: Question): State =>
		card.step(card.initial, { _tag: 'changed', question, now: 0, smooth: true })[0];

	it('does not dim closing secondary actions ("Something’s missing" and "Not quite") while still emitting choose', () => {
		const initial = openOn(closingQuestion);
		expect(initial.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: null });

		const [afterMissing, missingEffects] = card.step(initial, {
			_tag: 'pressed',
			index: 1,
			current: closingQuestion,
			pending: false
		});
		expect(missingEffects).toEqual([{ _tag: 'choose', index: 1 }]);
		expect(afterMissing.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: null });

		const [afterNotQuite, notQuiteEffects] = card.step(afterMissing, {
			_tag: 'pressed',
			index: 2,
			current: closingQuestion,
			pending: false
		});
		expect(notQuiteEffects).toEqual([{ _tag: 'choose', index: 2 }]);
		expect(afterNotQuite.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: null });
	});

	it('still dims the primary closing action ("Yes, that’s it") and carries pressed into answered', () => {
		const initial = openOn(closingQuestion);
		const [afterSecondary] = card.step(initial, {
			_tag: 'pressed',
			index: 2,
			current: closingQuestion,
			pending: false
		});
		const [afterConfirm, confirmEffects] = card.step(afterSecondary, {
			_tag: 'pressed',
			index: 0,
			current: closingQuestion,
			pending: false
		});
		expect(confirmEffects).toEqual([{ _tag: 'choose', index: 0 }]);
		expect(afterConfirm.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: 0 });

		const [answered, answeredEffects] = card.step(afterConfirm, { _tag: 'answered', value: 'yes', now: 1000 });
		expect(answered.card).toMatchObject({ _tag: 'answered', question: closingQuestion, pressed: 0, working: false });
		expect(answeredEffects).toEqual([
			{ _tag: 'wait', timer: 'late', ms: 400, ticket: 1 },
			{ _tag: 'answer', question: closingQuestion, value: 'yes' }
		]);

		const [closed] = card.step(answered, { _tag: 'changed', question: null, now: 1200, smooth: true });
		expect(closed.card).toEqual({ _tag: 'empty' });
	});

	it('keeps primary answer press dimming intact for all choices on thing and rule questions', () => {
		for (const question of [thingQuestion, ruleQuestion]) {
			const opened = openOn(question);
			for (const index of [0, 1, 2]) {
				const [pressed, effects] = card.step(opened, { _tag: 'pressed', index, current: question, pending: false });
				expect(effects).toEqual([{ _tag: 'choose', index }]);
				expect(pressed.card).toEqual({ _tag: 'open', question, pressed: index });
			}
		}
	});

	it('clears any pre-existing pressed index on an open closing card when a secondary action is pressed', () => {
		const opened = openOn(closingQuestion);
		const [withPrimary] = card.step(opened, { _tag: 'pressed', index: 0, current: closingQuestion, pending: false });
		expect(withPrimary.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: 0 });

		const [afterSecondary, effects] = card.step(withPrimary, {
			_tag: 'pressed',
			index: 1,
			current: closingQuestion,
			pending: false
		});
		expect(effects).toEqual([{ _tag: 'choose', index: 1 }]);
		expect(afterSecondary.card).toEqual({ _tag: 'open', question: closingQuestion, pressed: null });
	});
});
