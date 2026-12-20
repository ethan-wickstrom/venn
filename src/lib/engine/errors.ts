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
