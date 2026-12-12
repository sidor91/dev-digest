import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import briefMessages from "../../../../../../../../messages/en/brief.json";
import { ReviewFocusList } from "../ReviewFocusList";
import { RiskAreasList } from "../RiskAreasList";
import { usePrPageUrl } from "./usePrPageUrl";

const nav = vi.hoisted(() => ({ query: "", replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.query),
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
}));

afterEach(() => {
  cleanup();
  nav.query = "";
  nav.replace.mockReset();
  nav.push.mockReset();
});

const BASE = "/repos/r1/pulls/482";

/** The one URL passed to `router.replace`, split into its path and query. */
function replacedUrl() {
  expect(nav.replace).toHaveBeenCalledTimes(1);
  const url = new URL(String(nav.replace.mock.calls[0]?.[0]), "http://localhost");
  return { path: url.pathname, query: url.searchParams };
}

/** The one URL passed to `router.push`, split into its path and query. */
function pushedUrl() {
  expect(nav.push).toHaveBeenCalledTimes(1);
  expect(nav.replace).not.toHaveBeenCalled();
  const url = new URL(String(nav.push.mock.calls[0]?.[0]), "http://localhost");
  return { path: url.pathname, query: url.searchParams };
}

describe("usePrPageUrl", () => {
  it("opens Files changed at a file and line with one history push (Back returns to the brief) and keeps other parameters (AC-43, AC-45)", () => {
    nav.query = "tab=overview&trace=run-1";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    result.current.openFile("src/config.ts", 12);

    const { path, query } = pushedUrl();
    expect(path).toBe(BASE);
    expect(query.get("tab")).toBe("diff");
    expect(query.get("file")).toBe("src/config.ts");
    expect(query.get("line")).toBe("12");
    expect(query.get("trace")).toBe("run-1");
  });

  it("opens a file without a line and drops the line of an earlier target (AC-39)", () => {
    nav.query = "tab=diff&file=src/a.ts&line=7";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    result.current.openFile("src/middleware/ratelimit.ts");

    const { query } = pushedUrl();
    expect(query.get("tab")).toBe("diff");
    expect(query.get("file")).toBe("src/middleware/ratelimit.ts");
    expect(query.has("line")).toBe(false);
  });

  it("clears the file and line when the header switches tabs and keeps other parameters", () => {
    nav.query = "tab=diff&file=src/a.ts&line=7&trace=run-1";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    result.current.setTab("findings");

    const { query } = replacedUrl();
    expect(query.get("tab")).toBe("findings");
    expect(query.has("file")).toBe(false);
    expect(query.has("line")).toBe(false);
    expect(query.get("trace")).toBe("run-1");
  });

  it("reads the tab and the file and line target from the URL on load (AC-45)", () => {
    nav.query = "tab=diff&file=src%2Fconfig.ts&line=12";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    expect(result.current.tab).toBe("diff");
    expect(result.current.target).toEqual({ path: "src/config.ts", line: 12 });
  });

  it.each(["0", "-3", "abc", "1.5", "", "12abc"])(
    "keeps the file but ignores the line %j that is not a positive integer",
    (line) => {
      nav.query = `tab=diff&file=src/a.ts&line=${encodeURIComponent(line)}`;
      const { result } = renderHook(() => usePrPageUrl(BASE));

      expect(result.current.target).toEqual({ path: "src/a.ts" });
    },
  );

  it("has the Overview tab, no run trace, and no target without parameters", () => {
    const { result } = renderHook(() => usePrPageUrl(BASE));

    expect(result.current.tab).toBe("overview");
    expect(result.current.trace).toBeNull();
    expect(result.current.target).toBeNull();
  });

  it("reads the open run trace from the URL", () => {
    nav.query = "tab=findings&trace=run-1";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    expect(result.current.trace).toBe("run-1");
  });

  it("sets and removes one parameter, as the run trace drawer does", () => {
    nav.query = "tab=findings";
    const { result } = renderHook(() => usePrPageUrl(BASE));

    result.current.setParam("trace", "run-2");
    expect(replacedUrl().query.get("trace")).toBe("run-2");

    nav.replace.mockReset();
    nav.query = "tab=findings&trace=run-2";
    const next = renderHook(() => usePrPageUrl(BASE));
    next.result.current.setParam("trace", null);
    expect(nav.replace).toHaveBeenCalledWith(`${BASE}?tab=findings`);
  });

  it("puts the Files changed target in the URL when a Review focus item is selected (AC-43, AC-45)", () => {
    function Harness() {
      const { openFile } = usePrPageUrl(BASE);
      return (
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ brief: briefMessages }}>
          <ReviewFocusList
            items={[{ file: "src/config.ts", line: 12, reason: "live key" }]}
            onOpenFile={openFile}
          />
        </NextIntlClientProvider>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: /^src\/config\.ts:12/ }));

    const { path, query } = pushedUrl();
    expect(path).toBe(BASE);
    expect(Object.fromEntries(query)).toEqual({ tab: "diff", file: "src/config.ts", line: "12" });
  });

  it("puts the risk file, without a line, in the URL when a changed file of a risk is selected (AC-39)", () => {
    nav.query = "tab=overview&line=9";
    const path = "src/middleware/ratelimit.ts";
    function Harness() {
      const { openFile } = usePrPageUrl(BASE);
      return (
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ brief: briefMessages }}>
          <RiskAreasList
            risks={[
              {
                kind: "security",
                title: "Auth surface touched",
                explanation: "Key from a header.",
                severity: "high",
                file_refs: [path],
              },
            ]}
            changedFiles={[path]}
            onOpenFile={(file) => openFile(file)}
          />
        </NextIntlClientProvider>
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: new RegExp(path.replace(/[.]/g, "\\.")) }));

    expect(Object.fromEntries(pushedUrl().query)).toEqual({ tab: "diff", file: path });
  });
});
