/* Test support for the /evals routes: an eval run fixture, a fetch stub keyed by
   "METHOD /path", and a render with the app's query client, messages and toasts. */
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { vi } from "vitest";
import type { EvalRun } from "@devdigest/shared/contracts/eval";
import evalMessages from "../../../../messages/en/eval.json";
import { createAppQueryClient } from "../../../lib/providers";
import { ToastProvider } from "../../../lib/toast";

export function evalRun(id: string, overrides: Partial<EvalRun> = {}): EvalRun {
  return {
    id,
    agent_id: "agent-1",
    agent_name: "Security Reviewer",
    status: "succeeded",
    failure_reason: null,
    trials: 1,
    dataset_version: { number: 3, fingerprint: "1a2b3c4d5e" },
    case_count: 8,
    scoring_rule_version: "file-line-overlap/1",
    config: {
      agent_version: 7,
      provider: "openrouter",
      model: "gpt-4.1",
      system_prompt: "You are a security reviewer.",
      strategy: "auto",
      skills: [],
    },
    skills_changed_since_same_version: false,
    metrics: {
      recall: 0.82,
      precision: 0.91,
      grounding_pass_rate: 0.95,
      invalid_citations: 0,
      case_trials_passed: 17,
      case_trials_scored: 20,
      case_trials_errored: 0,
    },
    progress: { done: 20, total: 20 },
    cost_usd: 0.23,
    cost_partial: false,
    started_at: "2026-12-10T09:14:00.000Z",
    finished_at: "2026-12-10T09:20:00.000Z",
    duration_ms: 360000,
    ...overrides,
  };
}

type Handler = (init: RequestInit | undefined, url: URL) => Response | Promise<Response>;

/** Stubs `fetch` with handlers keyed by "METHOD /path"; any other request fails the test. */
export function stubApi(handlers: Record<string, Handler>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url);
    const key = `${init?.method ?? "GET"} ${parsed.pathname}`;
    const handler = handlers[key];
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(init, parsed);
  });
  vi.stubGlobal("fetch", fetch);
  const keyOf = ([url, init]: [url: string, init?: RequestInit]) =>
    `${init?.method ?? "GET"} ${new URL(url).pathname}`;
  return {
    requests: () => fetch.mock.calls.map(keyOf),
    urls: (key: string) =>
      fetch.mock.calls.filter((call) => keyOf(call) === key).map(([url]) => new URL(url)),
    bodyOf: (key: string) => {
      const call = fetch.mock.calls.find((item) => keyOf(item) === key);
      return JSON.parse(String(call?.[1]?.body ?? "null")) as unknown;
    },
  };
}

/** Renders `ui` as the app does: its query client (no retries), the eval messages in UTC, and
    the toast provider. */
export function renderWithApp(ui: ReactNode) {
  const client = createAppQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ eval: evalMessages }}>
        <ToastProvider>{ui}</ToastProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
