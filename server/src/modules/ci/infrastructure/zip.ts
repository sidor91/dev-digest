import { strToU8, zipSync, type Zippable } from 'fflate';

/**
 * Fixed modification time of every entry. Zip stores local date fields, so a
 * date built from local fields gives the same bytes in every time zone; the
 * format cannot hold dates before 1980.
 */
const FIXED_MTIME = new Date(2000, 0, 1, 0, 0, 0);

/**
 * The "Download as zip" archive (AC-30): the files at their repository paths,
 * in the given order, with a fixed modification time, so the same files always
 * give the same bytes (spec Non-functional, Repeatability). Paths must be unique.
 */
export function zipFiles(files: readonly { path: string; contents: string }[]): Uint8Array {
  const entries: Zippable = {};
  for (const file of files) entries[file.path] = [strToU8(file.contents), { mtime: FIXED_MTIME }];
  return zipSync(entries, { level: 6 });
}
