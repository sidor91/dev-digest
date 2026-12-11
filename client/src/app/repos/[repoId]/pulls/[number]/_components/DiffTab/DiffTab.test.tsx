import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { PrFile } from "@devdigest/shared";
import type { DiffTarget } from "@/components/diff-viewer";
import prReview from "../../../../../../../../messages/en/prReview.json";
import shell from "../../../../../../../../messages/en/shell.json";

const state = vi.hoisted(() => ({ findings: [] as object[], smartError: false, refetch: vi.fn() }));
vi.mock("@/lib/hooks/reviews", () => ({
  usePrComments: () => ({ data: [] }),
  useCreatePrComment: () => ({ isPending: false, mutateAsync: vi.fn() }),
  usePullSmartDiff: () => ({
    data: {
      groups: [
        { role: "core", files: [{ path: "src/z.ts" }, { path: "src/a.ts" }] },
        { role: "tests", files: [{ path: "test/z.test.ts" }] },
        { role: "wiring", files: [{ path: "index.ts" }] },
        { role: "docs", files: [{ path: "README.md" }] },
        { role: "boilerplate", files: [{ path: "pnpm-lock.yaml" }] },
      ],
    },
    isError: state.smartError,
    refetch: state.refetch,
  }),
  usePrReviews: () => ({ data: [{ kind: "review", findings: state.findings }] }),
  useFindingAction: () => ({ isPending: false, mutate: vi.fn() }),
}));
import { DiffTab } from "./DiffTab";

const paths = ["README.md", "src/z.ts", "pnpm-lock.yaml", "test/z.test.ts", "src/a.ts", "index.ts"];
const files = paths.map((path) => ({
  path,
  additions: 1,
  deletions: 0,
  patch: "@@ -1,1 +1,2 @@\n old\n+new code",
}));
const finding = {
  id: "f1",
  review_id: "r1",
  severity: "WARNING",
  category: "bug",
  title: "Missing boundary",
  file: "src/z.ts",
  start_line: 2,
  end_line: 2,
  rationale: "Boundary is skipped.",
  suggestion: null,
  confidence: 1,
  kind: "finding",
  trifecta_components: null,
  evidence: null,
  accepted_at: null,
  dismissed_at: null,
};
function show(testFiles: PrFile[] = files, target?: DiffTarget | null) {
  const ui = (next: DiffTarget | null | undefined = target) => (
    <NextIntlClientProvider locale="en" messages={{ prReview, shell }}>
      <DiffTab prId="p1" filesCount={testFiles.length} files={testFiles} target={next} />
    </NextIntlClientProvider>
  );
  return { ...render(ui()), ui };
}
afterEach(() => {
  cleanup();
  state.findings = [];
  state.smartError = false;
  state.refetch.mockReset();
});

describe("Smart Diff", () => {
  it("groups files in role order, starts Docs and Boilerplate closed, and restores original array order", () => {
    show();
    const groupButtons = screen.getAllByRole("button", {
      name: /^(Core|Tests|Wiring|Docs|Boilerplate)\b/,
    });
    expect(groupButtons).toEqual([
      screen.getByRole("button", { name: "Core 2 files" }),
      screen.getByRole("button", { name: "Tests 1 file" }),
      screen.getByRole("button", { name: "Wiring 1 file" }),
      screen.getByRole("button", { name: "Docs 1 file" }),
      screen.getByRole("button", { name: "Boilerplate 1 file" }),
    ]);
    expect(screen.getByRole("button", { name: /Docs/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /Boilerplate/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByText("pnpm-lock.yaml")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Boilerplate/ }));
    expect(screen.getByText("pnpm-lock.yaml")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Original order" }));
    const fileButtons = screen
      .getAllByRole("button")
      .filter((b) => paths.some((p) => b.textContent?.includes(p)));
    expect(fileButtons.map((b) => paths.find((p) => b.textContent?.includes(p)))).toEqual(paths);
    fireEvent.click(screen.getByRole("button", { name: "Smart order" }));
    expect(screen.getByRole("button", { name: /Core/ })).toBeInTheDocument();
  });

  it("counts files with findings once and anchors each card under its RIGHT line", () => {
    state.findings = [
      finding,
      { ...finding, id: "f2", title: "Another issue" },
      { ...finding, id: "f3", file: "src/a.ts", title: "Other file" },
    ];
    show();
    const core = screen.getByRole("button", { name: "Core 2 files with findings 2 files" });
    expect(within(core).getByText("●")).toBeVisible();
    expect(within(core).getByText("2", { exact: true })).toBeVisible();
    expect(within(core).getByText("2 files")).toBeVisible();
    expect(
      within(screen.getByRole("button", { name: "Tests 1 file" })).queryByText("●"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("File has findings")).toHaveLength(2);
    const line = screen.getAllByText("new code")[0]!;
    const row = line.parentElement!.parentElement!;
    expect(within(row).getByText("Missing boundary")).toBeInTheDocument();
    expect(within(row).getByText("Another issue")).toBeInTheDocument();
    expect(within(row).getAllByText("Boundary is skipped.")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Hide comments and findings/ }));
    expect(screen.queryByText("Missing boundary")).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("File has findings")).toHaveLength(2);
  });

  it("anchors a finding to the replacement line when both file versions lack a final newline", () => {
    state.findings = [{ ...finding, start_line: 10, end_line: 10 }];
    const marker = String.raw`\ No newline at end of file`;
    const patch = ["@@ -10 +10 @@", "-old code", marker, "+replacement code", marker, ""].join(
      "\n",
    );
    show(files.map((file) => (file.path === finding.file ? { ...file, patch } : file)));

    expect(screen.getAllByText(marker)).toHaveLength(2);
    const row = screen.getByText("replacement code").parentElement!.parentElement!;
    expect(within(row).getByText("10")).toBeInTheDocument();
    expect(within(row).getByText("Missing boundary")).toBeInTheDocument();
    expect(within(row).getByText("Boundary is skipped.")).toBeInTheDocument();
  });

  it("keeps findings outside a patch and LEFT-only lines at the end of their files", () => {
    state.findings = [
      finding,
      { ...finding, id: "f2", file: "src/a.ts", title: "No patch finding" },
    ];
    const testFiles = files.map((f) =>
      f.path === "src/z.ts"
        ? { ...f, patch: "@@ -2,1 +1,0 @@\n-removed line" }
        : f.path === "src/a.ts"
          ? { ...f, patch: null }
          : f,
    );
    show(testFiles);
    const removed = screen.getByText("removed line");
    expect(
      within(removed.parentElement!.parentElement!).queryByText("Missing boundary"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Missing boundary")).toBeInTheDocument();
    expect(screen.getByText("No patch finding")).toBeInTheDocument();
  });

  it("shows original files on a grouping error and allows retry", () => {
    state.smartError = true;
    show();
    expect(screen.getByRole("alert")).toHaveTextContent("Smart order is unavailable");
    const fileButtons = screen
      .getAllByRole("button")
      .filter((b) => paths.some((p) => b.textContent?.includes(p)));
    expect(fileButtons.map((b) => paths.find((p) => b.textContent?.includes(p)))).toEqual(paths);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(state.refetch).toHaveBeenCalledOnce();
  });

  it("preserves the explicit visibility choice when switching away and back", () => {
    state.findings = [finding];
    function Page() {
      const [shown, setShown] = React.useState(true);
      const [visibility, setVisibility] = React.useState<boolean | null>(null);
      return (
        <>
          <button onClick={() => setShown((v) => !v)}>Switch tab</button>
          {shown && (
            <DiffTab
              prId="p1"
              filesCount={files.length}
              files={files}
              visibility={visibility}
              onVisibilityChange={setVisibility}
            />
          )}
        </>
      );
    }
    render(
      <NextIntlClientProvider locale="en" messages={{ prReview, shell }}>
        <Page />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Hide comments and findings/ }));
    fireEvent.click(screen.getByRole("button", { name: "Switch tab" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch tab" }));
    expect(screen.queryByText("Missing boundary")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Show comments and findings/ })).toBeInTheDocument();
  });

  it("shows newly arrived findings without losing an opened group", () => {
    const view = show();
    fireEvent.click(screen.getByRole("button", { name: /Docs/ }));
    expect(screen.getByText("README.md")).toBeInTheDocument();
    state.findings = [finding];
    view.rerender(view.ui());
    expect(screen.getByText("README.md")).toBeInTheDocument();
    expect(screen.getByText("Missing boundary")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Core 1 file with findings 2 files" }),
    ).toBeInTheDocument();
  });
});

describe("Files changed target (AC-43, AC-44, AC-45)", () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    scrollIntoView.mockReset();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  /** The file card (header button's parent) of a path. */
  const card = (path: string) =>
    screen.getByRole("button", { name: new RegExp(`^${path.replace(/[.]/g, "\\.")}`) })
      .parentElement!;
  const scrolled = () => {
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    return scrollIntoView.mock.contexts[0] as HTMLElement;
  };
  const notice = (line: number) => prReview.diffTarget.lineNotShown.replace("{line}", String(line));

  it("expands the collapsed group that holds the target file once and scrolls to the line row", () => {
    const view = show(files, { path: "README.md", line: 2 });

    expect(screen.getByRole("button", { name: /^Docs/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /^Boilerplate/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const row = scrolled();
    expect(card("README.md").contains(row)).toBe(true);
    expect(row).toHaveTextContent("new code");
    expect(row).toHaveTextContent("2");
    expect(screen.queryByText(notice(2))).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Docs/ }));
    view.rerender(view.ui());
    expect(screen.getByRole("button", { name: /^Docs/ })).toHaveAttribute("aria-expanded", "false");
  });

  it("still scrolls to the target when the Smart Diff is invalid and the original order shows", () => {
    state.smartError = true;
    show(files, { path: "src/a.ts", line: 1 });

    const row = scrolled();
    expect(card("src/a.ts").contains(row)).toBe(true);
    expect(row).toHaveTextContent("old");
  });

  it("opens a large collapsed file card for the target", () => {
    const big = files.map((f) => (f.path === "src/z.ts" ? { ...f, additions: 500 } : f));
    show(big, { path: "src/z.ts", line: 2 });

    expect(screen.getByRole("button", { name: /^src\/z\.ts/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(card("src/z.ts").contains(scrolled())).toBe(true);
  });

  it("scrolls to a file without a patch and shows that the line is not in the shown diff", () => {
    show(
      files.map((f) => (f.path === "src/a.ts" ? { ...f, patch: null } : f)),
      { path: "src/a.ts", line: 12 },
    );

    expect(scrolled()).toBe(card("src/a.ts"));
    expect(within(card("src/a.ts")).getByText(notice(12))).toBeVisible();
    expect(screen.getAllByText(/is not in the shown diff/)).toHaveLength(1);
  });

  it("shows the notice when the patch does not show the line", () => {
    show(files, { path: "src/z.ts", line: 40 });

    expect(scrolled()).toBe(card("src/z.ts"));
    expect(within(card("src/z.ts")).getByText(notice(40))).toBeVisible();
  });

  it("scrolls to the file card without a notice when the target has no line (a risk file)", () => {
    show(files, { path: "pnpm-lock.yaml" });

    expect(screen.getByRole("button", { name: /^Boilerplate/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(scrolled()).toBe(card("pnpm-lock.yaml"));
    expect(screen.queryByText(/is not in the shown diff/)).not.toBeInTheDocument();
  });

  it("scrolls again when the target changes", () => {
    const view = show(files, { path: "src/z.ts", line: 2 });
    expect(card("src/z.ts").contains(scrolled())).toBe(true);

    scrollIntoView.mockReset();
    view.rerender(view.ui({ path: "index.ts", line: 1 }));
    expect(card("index.ts").contains(scrolled())).toBe(true);
  });

  it("handles a re-created target with the same file and line once", () => {
    const view = show(files, { path: "README.md", line: 2 });
    fireEvent.click(screen.getByRole("button", { name: /^Docs/ }));

    view.rerender(view.ui({ path: "README.md", line: 2 }));

    expect(screen.getByRole("button", { name: /^Docs/ })).toHaveAttribute("aria-expanded", "false");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("does not scroll again when the group that holds the target is collapsed and re-expanded", () => {
    show(files, { path: "README.md", line: 2 });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^Docs/ }));
    expect(screen.queryByRole("button", { name: /^README\.md/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Docs/ }));

    expect(screen.getByRole("button", { name: /^README\.md/ })).toBeInTheDocument();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("scrolls once per layout when switching between Smart and Original order", () => {
    show(files, { path: "README.md", line: 2 });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Original order" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(card("README.md").contains(scrollIntoView.mock.contexts[1] as HTMLElement)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Smart order" }));
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
    expect(card("README.md").contains(scrollIntoView.mock.contexts[2] as HTMLElement)).toBe(true);
  });

  it("keeps a large target card open without scrolling again after its group is collapsed and re-expanded", () => {
    const big = files.map((f) => (f.path === "src/z.ts" ? { ...f, additions: 500 } : f));
    show(big, { path: "src/z.ts", line: 2 });
    expect(screen.getByRole("button", { name: /^src\/z\.ts/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^Core/ }));
    expect(screen.queryByRole("button", { name: /^src\/z\.ts/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Core/ }));

    expect(screen.getByRole("button", { name: /^src\/z\.ts/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("neither scrolls nor expands a group without a target", () => {
    show();

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Docs/ })).toHaveAttribute("aria-expanded", "false");
  });
});
