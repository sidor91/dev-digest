/**
 * Fills a token budget with blocks in their given order (AC-26, AC-27; plan
 * D5).
 *
 * A block goes in whole when it fits the remaining budget. Otherwise the
 * largest size between its smallest and its whole form that fits is found by
 * binary search, and it goes in cut. A block whose smallest form does not fit
 * is left out, and the later blocks are still tried. Every probe counts the
 * block's final text only up to the remaining budget, so a huge block costs
 * about the budget's worth of counting per probe, not its own length (server
 * INSIGHTS 2026-12-07 on `countUpTo`). Only sizes whose count was measured
 * to fit are used, so the sum of the parts never passes the budget even if a
 * token count is not monotonic in the size.
 */

/** Counts tokens of a text up to `max`; null once the count passes `max`. */
export interface TokenCounter {
  count(text: string, max: number): number | null;
}

export interface BudgetBlock<I> {
  input: I;
  minSize: number;
  maxSize: number;
  /** The block's final text at a size, exactly as it is sent. */
  render(size: number): string;
}

export interface BudgetPart<I> {
  input: I;
  size: number;
  /** True when the block went in at less than its whole size. */
  cut: boolean;
  text: string;
  tokens: number;
}

export interface BudgetFill<I> {
  parts: BudgetPart<I>[];
  omitted: I[];
  /** Sum of the parts' tokens. */
  tokens: number;
}

export function fillBudget<I>({
  budget,
  blocks,
  counter,
}: {
  budget: number;
  blocks: readonly BudgetBlock<I>[];
  counter: TokenCounter;
}): BudgetFill<I> {
  const parts: BudgetPart<I>[] = [];
  const omitted: I[] = [];
  let used = 0;
  for (const block of blocks) {
    const part = largestFit(block, budget - used, counter);
    if (part === null) {
      omitted.push(block.input);
      continue;
    }
    used += part.tokens;
    parts.push(part);
  }
  return { parts, omitted, tokens: used };
}

function largestFit<I>(block: BudgetBlock<I>, remaining: number, counter: TokenCounter): BudgetPart<I> | null {
  if (remaining <= 0) return null;
  const probe = (size: number) => {
    const text = block.render(size);
    const tokens = counter.count(text, remaining);
    return tokens === null ? null : { input: block.input, size, cut: size < block.maxSize, text, tokens };
  };

  const whole = probe(block.maxSize);
  if (whole !== null || block.minSize >= block.maxSize) return whole;
  let best = probe(block.minSize);
  if (best === null) return null;
  // `best.size` fits and `tooBig` does not.
  let tooBig = block.maxSize;
  while (tooBig - best.size > 1) {
    const mid = best.size + Math.floor((tooBig - best.size) / 2);
    const fit = probe(mid);
    if (fit === null) tooBig = mid;
    else best = fit;
  }
  return best;
}
