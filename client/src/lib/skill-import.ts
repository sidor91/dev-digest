import type { Skill } from "@devdigest/shared";
import { isMap, parseDocument } from "yaml";

const MAX_MARKDOWN_BYTES = 64 * 1024;
const MAX_ARCHIVE_BYTES = 5 * 1024 * 1024;
const MARKDOWN_TOO_LARGE = "The skill Markdown must be 64 KiB or smaller.";
const SKILL_ENTRY_REQUIRED =
  "The ZIP must contain exactly one SKILL.md. Upload the desired Markdown file separately.";

type SkillPreview = Pick<Skill, "name" | "description" | "type" | "body">;

function parseMarkdown(text: string, name: string): SkillPreview {
  const fallback: SkillPreview = { name, description: "", type: "custom", body: text };
  const opening = /^---[ \t]*\r?\n/.exec(text);
  if (!opening) return fallback;
  const rest = text.slice(opening[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (!closing) return fallback;

  let metadata;
  try {
    metadata = parseDocument(rest.slice(0, closing.index));
  } catch {
    return fallback;
  }
  if (metadata.errors.length > 0 || !isMap(metadata.contents)) return fallback;
  const parsedName = metadata.get("name");
  const description = metadata.get("description");
  const type = metadata.get("type");

  return {
    name: typeof parsedName === "string" && parsedName.trim() ? parsedName.trim() : name,
    description: typeof description === "string" ? description.trim() : "",
    type: type === "rubric" || type === "convention" || type === "security" ? type : "custom",
    body: rest.slice(closing.index + closing[0].length),
  };
}

async function readArchive(bytes: Uint8Array): Promise<string> {
  const { Uint8ArrayReader, ZipReader } = await import("@zip.js/zip.js");
  const reader = new ZipReader(new Uint8ArrayReader(bytes), {
    checkCrc32: true,
    checkLocalFilename: true,
    useWebWorkers: false,
  });
  try {
    const entries = (await reader.getEntries()).filter(
      (entry) => !entry.directory && entry.filename.split(/[\\/]/).at(-1) === "SKILL.md",
    );
    const entry = entries[0];
    if (entries.length !== 1 || !entry || entry.directory || entry.symlink) {
      throw new Error(SKILL_ENTRY_REQUIRED);
    }
    if (entry.uncompressedSize > MAX_MARKDOWN_BYTES) throw new Error(MARKDOWN_TOO_LARGE);

    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          size += chunk.byteLength;
          if (size > MAX_MARKDOWN_BYTES) throw new Error(MARKDOWN_TOO_LARGE);
          text += decoder.decode(chunk, { stream: true });
        },
      }),
    );
    return text + decoder.decode();
  } catch (cause) {
    if (
      cause instanceof Error &&
      [SKILL_ENTRY_REQUIRED, MARKDOWN_TOO_LARGE].includes(cause.message)
    ) {
      throw cause;
    }
    throw new Error(
      "Could not read SKILL.md from the ZIP. Upload a valid ZIP or the Markdown file separately.",
    );
  } finally {
    await reader.close();
  }
}

export async function readSkillFile(file: File): Promise<SkillPreview> {
  const extension = /\.(md|zip)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (!extension) throw new Error("Choose a Markdown (.md) file or a ZIP containing one SKILL.md.");
  if (extension === "md" && file.size > MAX_MARKDOWN_BYTES) throw new Error(MARKDOWN_TOO_LARGE);
  if (extension === "zip" && file.size > MAX_ARCHIVE_BYTES) {
    throw new Error("The ZIP archive must be 5 MiB or smaller.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  if (extension === "zip") {
    text = await readArchive(bytes);
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("Save the Markdown file as UTF-8 and upload it again.");
    }
  }
  if (text.includes("\0")) throw new Error("The selected skill must contain plain Markdown text.");
  return parseMarkdown(
    text,
    file.name.slice(0, -(extension.length + 1)).trim() || "Untitled skill",
  );
}
