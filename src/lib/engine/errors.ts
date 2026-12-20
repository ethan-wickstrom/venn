import * as Match from 'effect/Match';
import * as S from 'effect/Schema';

/** The service could not be reached, refused the request, or sent something that is not an answer. */
export class Transport extends S.TaggedError<Transport, { readonly brand: unique symbol }>()('Transport', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The read ran out of time. */
export class TooSlow extends S.TaggedError<TooSlow, { readonly brand: unique symbol }>()('TooSlow', { message: S.String }) {}
/** The service answered, but not with what was asked for. */
export class InvalidAnswer extends S.TaggedError<InvalidAnswer, { readonly brand: unique symbol }>()('InvalidAnswer', { message: S.String, cause: S.optional(S.Defect()) }) {}
/** The host asked to be left alone for a while, so the read was not sent. */
export class Paused extends S.TaggedError<Paused, { readonly brand: unique symbol }>()('Paused', { message: S.String }) {}
/** What a read can fail with. */
export type Failure = Transport | TooSlow | InvalidAnswer | Paused;

/**
 * Deeply readonly structural view of a `Failure` (`Schema.TaggedError` inherits mutable `Error` and `Effect.Variance`
 * fields). Every `Failure` is assignable to `FailureReason` without allocation, and `toFailure` recovers it.
 */
export type FailureReason =
	| { readonly _tag: 'Transport'; readonly message: string; readonly cause?: unknown }
	| { readonly _tag: 'TooSlow'; readonly message: string }
	| { readonly _tag: 'InvalidAnswer'; readonly message: string; readonly cause?: unknown }
	| { readonly _tag: 'Paused'; readonly message: string };

const isFailure = S.is(S.Union([Transport, TooSlow, InvalidAnswer, Paused]));

export const toFailure = (reason: FailureReason): Failure => {
	if (isFailure(reason)) return reason;
	return Match.value(reason).pipe(
		Match.tagsExhaustive({
			Transport: ({ message, cause }) => Transport.make(cause === undefined ? { message } : { message, cause }),
			TooSlow: ({ message }) => TooSlow.make({ message }),
			InvalidAnswer: ({ message, cause }) => InvalidAnswer.make(cause === undefined ? { message } : { message, cause }),
			Paused: ({ message }) => Paused.make({ message })
		})
	);
};
