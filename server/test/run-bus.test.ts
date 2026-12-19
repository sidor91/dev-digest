import { describe, it, expect } from 'vitest';
import { RunBus } from '../src/platform/sse.js';

describe('RunBus cancel flag', () => {
  it('reports no cancel for a run nobody cancelled', () => {
    const bus = new RunBus();
    // A run without a cancel request is not cancelled.
    expect(bus.isCancelled('run-1')).toBe(false);
  });

  it('keeps the cancel flag after complete, so the runner still stops at its next checkpoint', () => {
    const bus = new RunBus();
    bus.begin('run-1');
    bus.cancel('run-1');
    bus.complete('run-1');
    // Completing the live stream does not forget the cancel request.
    expect(bus.isCancelled('run-1')).toBe(true);
    // The stream still ends for subscribers.
    expect(bus.isComplete('run-1')).toBe(true);
  });

  it('forgets the cancel flag once the runner has written the terminal state', () => {
    const bus = new RunBus();
    bus.cancel('run-1');
    bus.complete('run-1');
    bus.forgetCancel('run-1');
    // The runner clears the flag after its terminal write.
    expect(bus.isCancelled('run-1')).toBe(false);
  });

  it('clears the cancel flag on dispose', () => {
    const bus = new RunBus();
    bus.cancel('run-1');
    bus.complete('run-1');
    bus.dispose('run-1');
    // Disposing a run releases its cancel flag too.
    expect(bus.isCancelled('run-1')).toBe(false);
  });

  it('ignores a cancel that arrives after the run already completed', () => {
    const bus = new RunBus();
    bus.complete('run-1');
    bus.cancel('run-1');
    // A finished run has no runner left to stop, so no flag is kept for it.
    expect(bus.isCancelled('run-1')).toBe(false);
  });

  it('keeps the cancel flags of other runs apart', () => {
    const bus = new RunBus();
    bus.cancel('run-1');
    bus.forgetCancel('run-2');
    // Forgetting one run's flag leaves another run's flag in place.
    expect(bus.isCancelled('run-1')).toBe(true);
    // The other run stays not cancelled.
    expect(bus.isCancelled('run-2')).toBe(false);
  });
});
