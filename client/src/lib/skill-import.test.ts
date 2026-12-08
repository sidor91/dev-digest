// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { describe, expect, it } from "vitest";
import { readSkillFile } from "./skill-import";

const markdownFile = (text: string, name = "review-tests.md") => new File([text], name);

async function zipped(files: Record<string, string>) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const [path, text] of Object.entries(files)) {
    await writer.add(path, new TextReader(text));
  }
  return new File([await writer.close()], "bundle.zip");
}

describe("readSkillFile", () => {
  it("uses filename and custom for plain Markdown and leaves description empty", async () => {
    const body = "# Coverage\n\nLook for untested decisions.\n";
    await expect(readSkillFile(markdownFile(body))).resolves.toEqual({
      name: "review-tests",
      description: "",
      type: "custom",
      body,
    });
  });

  it("uses metadata for the preview and preserves the Markdown body", async () => {
    const body = "# Coverage\r\nCheck equality.\r\n";
    const file = markdownFile(
      "---\r\nname: Exact limits\r\ndescription: >-\r\n  Review exact limits.\r\ntype: rubric\r\n---\r\n" +
        body,
    );
    await expect(readSkillFile(file)).resolves.toEqual({
      name: "Exact limits",
      description: "Review exact limits.",
      type: "rubric",
      body,
    });
  });

  it("reads just the nested skill and leaves an archive script inert", async () => {
    const directory = await mkdtemp(join(tmpdir(), "skill-import-"));
    const marker = join(directory, "unintended");
    try {
      const file = await zipped({
        "example/SKILL.md": "Inspect the test.",
        "example/side-effect.sh": `#!/bin/sh\nprintf marker > '${marker}'\n`,
      });
      await expect(readSkillFile(file)).resolves.toEqual({
        name: "bundle",
        description: "",
        type: "custom",
        body: "Inspect the test.",
      });
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it("rejects corrupt, missing, and ambiguous skill files", async () => {
    await expect(readSkillFile(markdownFile("corrupt", "bad.zip"))).rejects.toThrow(
      "Could not read SKILL.md",
    );
    const invalidArchives: Record<string, string>[] = [
      { "README.md": "Skill?" },
      { "a/SKILL.md": "One", "b/SKILL.md": "Two" },
    ];
    for (const files of invalidArchives) {
      await expect(readSkillFile(await zipped(files))).rejects.toThrow("exactly one SKILL.md");
    }
  });

  it("enforces the Markdown byte limit before and after ZIP compression", async () => {
    const oversized = "é".repeat(33 * 1024);
    await expect(readSkillFile(markdownFile(oversized))).rejects.toThrow("64 KiB");
    await expect(readSkillFile(await zipped({ "SKILL.md": oversized }))).rejects.toThrow("64 KiB");
  });
});
