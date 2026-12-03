/**
 * - `unavailable`: DevDigest could not be reached.
 * - `incompatible`: something answered, but not in the expected shape.
 * - `internal`: a defect in this server.
 */
export type FailureKind = 'unavailable' | 'incompatible' | 'internal';

/** An expected failure, classified so that tools can name the next step. */
export class Failure extends Error {
  override readonly name = 'Failure';
  readonly kind: FailureKind;

  constructor(kind: FailureKind) {
    super(kind);
    this.kind = kind;
  }
}
