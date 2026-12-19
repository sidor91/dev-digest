const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

function elapsedSince(iso: string): number {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) {
    throw new RangeError(`Invalid date: ${iso}`);
  }
  return Date.now() - time;
}

export function relativeAge(iso: string): string {
  const elapsed = elapsedSince(iso);
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return plural(Math.floor(elapsed / MINUTE), 'minute');
  if (elapsed < DAY) return plural(Math.floor(elapsed / HOUR), 'hour');
  return plural(Math.floor(elapsed / DAY), 'day');
}

export function isStale(iso: string, maxAgeDays: number): boolean {
  return elapsedSince(iso) > maxAgeDays * DAY;
}
