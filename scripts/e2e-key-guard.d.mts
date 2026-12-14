export const PROVIDERS: string[];
export interface GuardResult {
  ok: boolean;
  message: string;
}
export function visibleProviderKeys(status: unknown): string[];
export function checkApi(apiBase: string, fetchImpl?: typeof fetch): Promise<GuardResult>;
export function guardFlow(
  flow: { needsKeylessApi?: boolean },
  apiBase: string,
  fetchImpl?: typeof fetch,
): Promise<GuardResult>;
