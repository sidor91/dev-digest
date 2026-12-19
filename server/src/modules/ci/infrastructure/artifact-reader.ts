import { unzipSync } from 'fflate';
import { CiResultArtifact, CiRunMeta } from '@devdigest/shared';
import {
  ARTIFACT_MAX_ENTRIES,
  ARTIFACT_MAX_UNCOMPRESSED_BYTES,
  RESULT_FILE_NAME,
  RUN_META_FILE_NAME,
} from '../domain/constants.js';
import { hasSecretShapedValue, looksLikeSecret } from '../domain/secrets.js';

/**
 * Reads the `devdigest-result` artifact of a completed workflow run (AC-38).
 * The archive is written inside a job that runs pull request code, so it is
 * hostile input. It is accepted only when it holds exactly
 * `devdigest-result.json` and `devdigest-run.json` at its root, at most 64
 * entries and 256 KB uncompressed in total, both files are UTF-8 JSON with no
 * value shaped like a secret, and they validate against `CiResultArtifact` and
 * `CiRunMeta`. Every refusal has a code and a fixed reason that quotes nothing
 * from the archive (AC-39, AC-58). The commit, repository and fork checks need
 * GitHub's data and run in the collector.
 *
 * Only the two known files are inflated, through the `fflate` filter, and
 * only while the declared sizes stay under the limit. fflate inflates into a
 * buffer of the declared size, so an entry that lies about its size cannot
 * grow past it; the cut data then fails as JSON.
 */

export type ArtifactRejection =
  | 'invalid_archive'
  | 'too_many_entries'
  | 'too_large'
  | 'unsafe_path'
  | 'unexpected_entry'
  | 'missing_file'
  | 'invalid_json'
  | 'secret_value'
  | 'invalid_result'
  | 'invalid_run_meta';

export type ArtifactReadResult =
  | { ok: true; result: CiResultArtifact; meta: CiRunMeta }
  | { ok: false; code: ArtifactRejection; reason: string };

const KNOWN_FILES: readonly string[] = [RESULT_FILE_NAME, RUN_META_FILE_NAME];
const LIMIT_KB = ARTIFACT_MAX_UNCOMPRESSED_BYTES / 1024;

const REASONS: Record<Exclude<ArtifactRejection, 'missing_file' | 'invalid_json'>, string> = {
  invalid_archive: 'The artifact is not a readable zip archive',
  too_many_entries: `The artifact has more than ${ARTIFACT_MAX_ENTRIES} entries`,
  too_large: `The artifact is larger than ${LIMIT_KB} KB uncompressed`,
  unsafe_path: 'The artifact contains an unsafe file path',
  unexpected_entry: `The artifact may contain only ${RESULT_FILE_NAME} and ${RUN_META_FILE_NAME}`,
  secret_value: 'The artifact contains a value shaped like a secret',
  invalid_result: `${RESULT_FILE_NAME} does not match the result format`,
  invalid_run_meta: `${RUN_META_FILE_NAME} does not match the run metadata format`,
};

function reject(code: ArtifactRejection, reason?: string): ArtifactReadResult {
  return { ok: false, code, reason: reason ?? REASONS[code as keyof typeof REASONS] };
}

/** Absolute, drive-letter, backslash, `.` or `..` segment, empty segment, or NUL. */
function isUnsafePath(name: string): boolean {
  if (name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
  return name.split('/').some((segment, i, all) => segment === '..' || segment === '.' || (segment === '' && i < all.length - 1));
}

interface Listing {
  names: string[];
  declaredBytes: number;
  files: Record<string, Uint8Array>;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * CRC-32 of each central directory entry, read the way fflate reads the
 * directory (end record at most 64 KB from the end, entry count at offset 8).
 * fflate inflates into a buffer of the declared size and drops anything past
 * it, so a false size would hand back cut data; the CRC check catches that.
 * Names are read as Latin-1, which matches the ASCII names looked up here.
 */
const LATIN1 = new TextDecoder('latin1');

function centralDirectoryCrcs(zip: Uint8Array): Map<string, number> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  let end = zip.length - 22;
  while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < lowest) throw new Error('no end of central directory record');
  const count = view.getUint16(end + 8, true);
  let at = view.getUint32(end + 16, true);
  const crcs = new Map<string, number>();
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('bad central directory entry');
    const nameLength = view.getUint16(at + 28, true);
    const name = LATIN1.decode(zip.subarray(at + 46, at + 46 + nameLength));
    if (!crcs.has(name)) crcs.set(name, view.getUint32(at + 16, true));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return crcs;
}

/** True when every known file was inflated whole: its CRC-32 equals the directory's. */
function inflatedWhole(zip: Uint8Array, files: Record<string, Uint8Array>): boolean {
  const crcs = centralDirectoryCrcs(zip);
  return KNOWN_FILES.every((name) => {
    const bytes = files[name];
    return bytes === undefined || crcs.get(name) === crc32(bytes);
  });
}

function unzipKnownFiles(zip: Uint8Array): Listing {
  const names: string[] = [];
  let declaredBytes = 0;
  const files = unzipSync(zip, {
    filter: (entry) => {
      names.push(entry.name);
      declaredBytes += entry.originalSize;
      return (
        names.length <= ARTIFACT_MAX_ENTRIES &&
        declaredBytes <= ARTIFACT_MAX_UNCOMPRESSED_BYTES &&
        KNOWN_FILES.includes(entry.name) &&
        names.indexOf(entry.name) === names.length - 1
      );
    },
  });
  return { names, declaredBytes, files };
}

type ParsedFile = { ok: true; text: string; value: unknown } | { ok: false; failure: ArtifactReadResult };

function parseJsonFile(name: string, bytes: Uint8Array): ParsedFile {
  const invalid: ParsedFile = { ok: false, failure: reject('invalid_json', `${name} is not valid UTF-8 JSON`) };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { ok: true, text, value: JSON.parse(text) as unknown };
  } catch {
    return invalid;
  }
}

export function readResultArtifact(zip: Uint8Array): ArtifactReadResult {
  let listing: Listing;
  try {
    listing = unzipKnownFiles(zip);
    if (!inflatedWhole(zip, listing.files)) return reject('invalid_archive');
  } catch {
    return reject('invalid_archive');
  }
  const { names, declaredBytes, files } = listing;

  if (names.length > ARTIFACT_MAX_ENTRIES) return reject('too_many_entries');
  if (declaredBytes > ARTIFACT_MAX_UNCOMPRESSED_BYTES) return reject('too_large');
  if (names.some(isUnsafePath)) return reject('unsafe_path');
  if (new Set(names).size !== names.length || names.some((name) => !KNOWN_FILES.includes(name))) {
    return reject('unexpected_entry');
  }
  for (const name of KNOWN_FILES) {
    if (!files[name]) return reject('missing_file', `The artifact has no ${name}`);
  }

  const result = parseJsonFile(RESULT_FILE_NAME, files[RESULT_FILE_NAME] ?? new Uint8Array());
  if (!result.ok) return result.failure;
  const meta = parseJsonFile(RUN_META_FILE_NAME, files[RUN_META_FILE_NAME] ?? new Uint8Array());
  if (!meta.ok) return meta.failure;

  // Raw text catches a secret assigned to a key; parsed values catch escaped text.
  for (const file of [result, meta]) {
    if (looksLikeSecret(file.text) || hasSecretShapedValue(file.value)) return reject('secret_value');
  }

  const parsedResult = CiResultArtifact.safeParse(result.value);
  if (!parsedResult.success) return reject('invalid_result');
  const parsedMeta = CiRunMeta.safeParse(meta.value);
  if (!parsedMeta.success) return reject('invalid_run_meta');
  return { ok: true, result: parsedResult.data, meta: parsedMeta.data };
}
