/** How long anything is remembered, in milliseconds of the clock. */
const REMEMBERED_MS = 30 * 60_000;
/** A reply that took this long may have found no client waiting: a client can give up after 60 s. */
const CERTAIN_DELIVERY_MS = 50_000;

/** A run that this process started. */
export interface StartedRun {
  readonly runId: string;
  readonly pullId: string;
  readonly agentId: string;
  /** The head of the pull request when the run was asked for. */
  readonly headSha: string;
}

/** A call that is being answered. */
export interface Caller {
  /** The clock time at which the call began. */
  readonly entered: number;
  readonly signal: AbortSignal;
}

/** A request for a run that may or may not have started one. */
export interface UnknownStart {
  /** The head of the pull request when the run was asked for. */
  readonly headSha: string;
  /** The ids of the runs that were there before the request. */
  readonly runsBefore: ReadonlySet<string>;
}

/** What this process remembers about the runs it starts. `now` is the clock time of the caller. */
export interface RunLedger {
  /**
   * Does `work` while no other work for this pull request and agent is being
   * done. `wait` gets the turn, which resolves when those before have left. If
   * it rejects, `work` is not done and those behind stay behind those before.
   */
  inTurn<T>(
    pullId: string,
    agentId: string,
    wait: (turn: Promise<void>) => Promise<void>,
    work: () => Promise<T>,
  ): Promise<T>;
  /** Also ends the memory of an unknown start for this pull request and agent. */
  recordStarted(run: StartedRun, now: number): void;
  /** Replaces what was remembered for this pull request and agent. */
  recordUnknownStart(pullId: string, agentId: string, start: UnknownStart, now: number): void;
  /** The unknown start of the last 30 minutes, and the clock time at which it was recorded. */
  unknownStart(pullId: string, agentId: string, now: number): (UnknownStart & { readonly at: number }) | undefined;
  /** The run, if this process started it less than 30 minutes ago. */
  startedRun(runId: string, now: number): StartedRun | undefined;
  /**
   * The latest run started for this head whose result a call that began at
   * `since` may still be given: one that has not been delivered, or only after
   * that call began.
   */
  resultFor(pullId: string, agentId: string, headSha: string, since: number, now: number): StartedRun | undefined;
  /**
   * Takes note that `caller` is being answered with how the run ended. It counts
   * only when the delivery is certain: the caller has not cancelled and the call
   * is quick. It is noted also for a run that this process does not know yet,
   * which may turn out to be the run of an unknown start.
   */
  markDelivered(runId: string, caller: Caller, now: number): void;
}

/** All that a use case which starts nothing gets of the ledger. */
export type DeliveryMark = Pick<RunLedger, 'markDelivered'>;

/** One per process. Create it outside the server factory. */
export function createRunLedger(): RunLedger {
  /** Resolves, per pull request and agent, when the last one in line has left. */
  const lines = new Map<string, Promise<void>>();
  /** In the order in which the runs were started. */
  const runs = new Map<string, { readonly run: StartedRun; readonly at: number; deliveredAt?: number }>();
  /** When runs that are not in `runs` were first delivered. */
  const deliveredUnknown = new Map<string, number>();
  const unknownStarts = new Map<string, UnknownStart & { readonly at: number }>();

  const keyOf = (pullId: string, agentId: string): string => JSON.stringify([pullId, agentId]);

  const forget = (now: number): void => {
    const expired = (at: number): boolean => now - at >= REMEMBERED_MS;
    for (const [runId, { at }] of runs) if (expired(at)) runs.delete(runId);
    for (const [runId, at] of deliveredUnknown) if (expired(at)) deliveredUnknown.delete(runId);
    for (const [key, { at }] of unknownStarts) if (expired(at)) unknownStarts.delete(key);
  };

  return {
    async inTurn(pullId, agentId, wait, work) {
      const key = keyOf(pullId, agentId);
      const turn = lines.get(key) ?? Promise.resolve();
      let leave!: () => void;
      const left = new Promise<void>((resolve) => (leave = resolve));
      // Behind this one means behind all before it too, also when this one gives up first.
      const line = Promise.all([turn, left]).then(() => {});
      lines.set(key, line);
      void line.then(() => {
        if (lines.get(key) === line) lines.delete(key);
      });
      try {
        await wait(turn);
        return await work();
      } finally {
        leave();
      }
    },
    recordStarted(run, now) {
      forget(now);
      runs.set(run.runId, { run, at: now, deliveredAt: deliveredUnknown.get(run.runId) });
      deliveredUnknown.delete(run.runId);
      unknownStarts.delete(keyOf(run.pullId, run.agentId));
    },
    recordUnknownStart(pullId, agentId, start, now) {
      forget(now);
      unknownStarts.set(keyOf(pullId, agentId), { ...start, at: now });
    },
    unknownStart(pullId, agentId, now) {
      forget(now);
      return unknownStarts.get(keyOf(pullId, agentId));
    },
    startedRun(runId, now) {
      forget(now);
      return runs.get(runId)?.run;
    },
    resultFor(pullId, agentId, headSha, since, now) {
      forget(now);
      const open = [...runs.values()].filter(
        ({ run, deliveredAt }) =>
          run.pullId === pullId &&
          run.agentId === agentId &&
          run.headSha === headSha &&
          (deliveredAt === undefined || deliveredAt > since),
      );
      return open.at(-1)?.run;
    },
    markDelivered(runId, { entered, signal }, now) {
      forget(now);
      if (signal.aborted || now - entered >= CERTAIN_DELIVERY_MS) return;
      // The first delivery decides which calls began before it.
      const record = runs.get(runId);
      if (record) record.deliveredAt ??= now;
      else if (!deliveredUnknown.has(runId)) deliveredUnknown.set(runId, now);
    },
  };
}
