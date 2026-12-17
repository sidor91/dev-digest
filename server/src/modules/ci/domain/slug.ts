/** Longest slug, so a generated file name stays well under file-system limits. */
export const MAX_SLUG_LENGTH = 64;

/**
 * File-name slug of an agent or skill name: lower-case `[a-z0-9-]`, words
 * joined by single hyphens, accents dropped, at most 64 characters. A name
 * with nothing usable left becomes `fallback`.
 */
export function slugify(name: string, fallback: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, '');
  return slug || fallback;
}

/**
 * Slugs for a list of names in the given order. A slug already taken gets the
 * first free suffix `-2`, `-3`, ..., so every returned slug is unique.
 */
export function uniqueSlugs(names: readonly string[], fallback: string): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const base = slugify(name, fallback);
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
    taken.add(slug);
    return slug;
  });
}
