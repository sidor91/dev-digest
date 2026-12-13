import { QueryClientProvider, useMutation } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createAppQueryClient } from "./providers";
import { ToastProvider } from "./toast";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

afterEach(() => {
  cleanup();
});

/** Runs one mutation that fails with `error`, under the studio's query client. */
function failOnce(error: Error, meta?: Record<string, unknown>) {
  let run: () => Promise<unknown> = async () => undefined;
  function Probe() {
    const mutation = useMutation({
      mutationFn: async () => {
        throw error;
      },
      meta,
    });
    run = () => mutation.mutateAsync().catch(() => undefined);
    return null;
  }
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <ToastProvider>
        <Probe />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return act(async () => {
    await run();
  });
}

describe("createAppQueryClient mutation toasts", () => {
  it("toasts a failed mutation", async () => {
    await failOnce(new ApiError("Server exploded", 500, "internal_error"));
    // A failed user action is reported in a toast.
    expect(screen.getByRole("status")).toHaveTextContent("Server exploded");
  });

  it("does not toast an error code the mutation shows inline", async () => {
    await failOnce(new ApiError("Name taken", 409, "name_taken"), {
      inlineErrorCodes: ["name_taken", "validation_error"],
    });
    // The caller shows this error next to the field, so no toast repeats it.
    expect(screen.getByRole("status")).not.toHaveTextContent("Name taken");
  });

  it("still toasts an error code the mutation does not show inline", async () => {
    await failOnce(new ApiError("Too many requests", 429, "internal_error"), {
      inlineErrorCodes: ["name_taken"],
    });
    // Only the listed codes are silenced; a rate limit is still reported.
    expect(screen.getByRole("status")).toHaveTextContent("Too many requests");
  });

  it("still toasts an error that is not an API error", async () => {
    await failOnce(new Error("Response did not match"), { inlineErrorCodes: ["name_taken"] });
    // A failure without an API code is reported.
    expect(screen.getByRole("status")).toHaveTextContent("Response did not match");
  });
});
