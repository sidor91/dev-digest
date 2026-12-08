import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import type { PullIntent } from '@devdigest/shared';
import blastMessages from '../../../../../../../../messages/en/blast.json';
import briefMessages from '../../../../../../../../messages/en/brief.json';
import prReviewMessages from '../../../../../../../../messages/en/prReview.json';
import { OverviewTab } from './OverviewTab';

afterEach(cleanup);
const intent: PullIntent = {
  status: 'ready', intent: 'Prevent account abuse', summary: 'Prevent account abuse', in_scope: ['Limit login attempts'],
  out_of_scope: ['Password reset'], confidence: 'high', reason: null,
  sources: [{ id: 'pr', kind: 'pull_request', label: 'PR description', url: null, status: 'used', reason: null }],
  risk_areas: [], revision: { head_sha: 'abc', base_sha: null }, generated_at: null,
  provider: 'openrouter', model: 'google/gemini-2.5-flash-lite',
};
describe('PR overview intent', () => {
  it('shows motivation, scope, confidence and sources', () => {
    render(<OverviewTab prBody="Description" intent={intent} />);
    expect(screen.getByText('Prevent account abuse')).toBeInTheDocument();
    expect(screen.getByText('Limit login attempts')).toBeInTheDocument();
    expect(screen.getByText('Password reset')).toBeInTheDocument();
    expect(screen.getByText(/high confidence/i)).toBeInTheDocument();
    expect(screen.getByText('PR description')).toBeInTheDocument();
    expect(screen.queryByText('Risk areas')).not.toBeInTheDocument();
  });
  it('explains incomplete sources and displays confirmed risk areas', () => {
    render(<OverviewTab prBody={null} intent={{
      ...intent, status: 'incomplete', reason: 'Specification unavailable', risk_areas: ['Migration'],
      sources: [...intent.sources, { id: 'ref-1', kind: 'repo_file', label: 'Specification', url: null, status: 'unavailable', reason: 'Could not read document' }],
    }} />);
    expect(screen.getByText('Incomplete sources')).toBeInTheDocument();
    expect(screen.getByText('Specification unavailable')).toBeInTheDocument();
    expect(screen.getByText(/could not read document/i)).toBeInTheDocument();
    expect(screen.getByText('Migration')).toBeInTheDocument();
    expect(screen.getByText('Risk level unavailable')).toBeInTheDocument();
  });

  it('shows a labeled chip for each supplied risk level', () => {
    render(<OverviewTab prBody={null} intent={{
      ...intent,
      risk_areas: ['Auth surface touched', 'Database migration files changed', 'Adds a Redis round-trip'],
      risk_area_details: [
        { label: 'Auth surface touched', level: 'high' },
        { label: 'Database migration files changed', level: 'medium' },
        { label: 'Adds a Redis round-trip', level: 'low' },
      ],
    }} />);

    const risks = within(screen.getByRole('list', { name: 'Risk areas' })).getAllByRole('listitem');
    expect(risks).toHaveLength(3);
    expect(risks[0]).toHaveTextContent(/high risk.*auth surface touched/i);
    expect(risks[1]).toHaveTextContent(/medium risk.*database migration files changed/i);
    expect(risks[2]).toHaveTextContent(/low risk.*adds a redis round-trip/i);
  });
  it('offers a separate action to generate intent, shows progress, and displays its result', () => {
    const onGenerate = vi.fn();
    const missing: PullIntent = { ...intent, status: 'not_generated', intent: null, summary: null };
    const { rerender } = render(<OverviewTab prBody={null} intent={missing} onGenerate={onGenerate} />);
    fireEvent.click(screen.getByRole('button', { name: /generate.*intent/i }));
    expect(onGenerate).toHaveBeenCalledTimes(1);

    const log = 'Intent model call: google/gemini-2.5-flash-lite · estimated 250 tokens';
    rerender(<OverviewTab prBody={null} generating intent={missing} onGenerate={onGenerate} intentEvents={[
      { runId: 'intent-request', seq: 1, t: '00.10', kind: 'tool', msg: log },
    ]} />);
    expect(screen.getByText(/preparing intent/i)).toBeInTheDocument();
    expect(screen.getByText(log)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /intent/i })).toBeDisabled();

    rerender(<OverviewTab prBody={null} intent={intent} onGenerate={onGenerate} />);
    expect(screen.getByText('Prevent account abuse')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /(?:update|refresh) intent/i }));
    expect(onGenerate).toHaveBeenCalledTimes(2);
  });

  it('shows the blocked source when the classifier fails', () => {
    render(<OverviewTab prBody={null} intent={{
      ...intent, status: 'unavailable', intent: null, summary: null, reason: 'Classifier failed',
      sources: [{ id: 'ref-1', kind: 'public_page', label: 'API specification', url: null, status: 'blocked', reason: 'Network policy blocked the document' }],
    }} />);
    expect(screen.getByText('Intent unavailable')).toBeInTheDocument();
    expect(screen.getByText('Classifier failed')).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('API specification · blocked · Network policy blocked the document');
  });

  it('places the Blast radius card beside the Intent card', () => {
    const fetch = vi.fn((_url: string) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: blastMessages }}>
        <QueryClientProvider client={query}>
          <OverviewTab prBody={null} intent={intent}
            blast={{ prId: 'pr-1', repoId: 'repo-1', headSha: 'head-sha', repoFullName: 'acme/api' }} />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const blast = screen.getByRole('region', { name: 'Blast radius' });
    const pullIntent = screen.getByRole('region', { name: 'PR intent' });
    expect(blast.parentElement).toBe(pullIntent.parentElement);
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/pulls/pr-1/blast');
    vi.unstubAllGlobals();
  });

  it('shows the PR Brief block above the Intent and Blast radius cards (AC-1)', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes('/brief') ? Response.json({ brief: null, out_of_date: false, generating: false }) : new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}>
        <QueryClientProvider client={query}>
          <OverviewTab prBody={null} intent={intent}
            brief={{ prId: 'pr-1', reviews: [] }}
            blast={{ prId: 'pr-1', repoId: 'repo-1', headSha: 'head-sha', repoFullName: 'acme/api' }} />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const block = screen.getByRole('region', { name: briefMessages.pr.title });
    const pullIntent = screen.getByRole('region', { name: 'PR intent' });
    const blast = screen.getByRole('region', { name: 'Blast radius' });
    expect(block.compareDocumentPosition(pullIntent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(blast) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.contains(pullIntent)).toBe(false);
    expect(await within(block).findByRole('button', { name: briefMessages.pr.generate })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('keeps the Intent and Blast radius cards while the brief generates (AC-3)', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes('/brief') ? Response.json({ brief: null, out_of_date: false, generating: true }) : new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast: blastMessages, brief: briefMessages, prReview: prReviewMessages }}>
        <QueryClientProvider client={query}>
          <OverviewTab prBody={null} intent={intent}
            brief={{ prId: 'pr-1', reviews: [] }}
            blast={{ prId: 'pr-1', repoId: 'repo-1', headSha: 'head-sha', repoFullName: 'acme/api' }} />
        </QueryClientProvider>
      </NextIntlClientProvider>,
    );
    const block = screen.getByRole('region', { name: briefMessages.pr.title });
    expect(await within(block).findByRole('status')).toHaveTextContent(briefMessages.pr.generating);
    expect(screen.getByRole('region', { name: 'PR intent' })).toHaveTextContent('Prevent account abuse');
    expect(screen.getByRole('region', { name: 'Blast radius' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
