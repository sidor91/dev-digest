import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PullIntent } from '@devdigest/shared';
import { OverviewTab } from './OverviewTab';

afterEach(cleanup);
const intent: PullIntent = {
  status: 'ready', intent: 'Prevent account abuse', in_scope: ['Limit login attempts'],
  out_of_scope: ['Password reset'], confidence: 'high', reason: null,
  sources: [{ id: 'pr', kind: 'pull_request', label: 'PR description', url: null, status: 'used', reason: null }],
  risk_areas: [], revision: { head_sha: 'abc', base_sha: null }, generated_at: null,
  provider: 'openrouter', model: 'openai/gpt-4.1-mini',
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
    render(<OverviewTab prBody={null} intent={{ ...intent, status: 'incomplete', reason: 'Specification unavailable', risk_areas: ['Migration'] }} />);
    expect(screen.getByText('Incomplete sources')).toBeInTheDocument();
    expect(screen.getByText('Specification unavailable')).toBeInTheDocument();
    expect(screen.getByText('Migration')).toBeInTheDocument();
  });
  it('shows preparation when a review runs and explains unavailable intent', () => {
    const { rerender } = render(<OverviewTab prBody={null} running intent={{ ...intent, status: 'not_generated', intent: null }} />);
    expect(screen.getByText(/preparing intent/i)).toBeInTheDocument();
    rerender(<OverviewTab prBody={null} intent={{ ...intent, status: 'unavailable', intent: null, reason: 'Classifier failed' }} />);
    expect(screen.getByText('Intent unavailable')).toBeInTheDocument();
    expect(screen.getByText('Classifier failed')).toBeInTheDocument();
  });

  it('keeps saved intent visible and explains refresh during a subsequent review', () => {
    render(<OverviewTab prBody={null} running intent={intent} />);
    expect(screen.getByText('Prevent account abuse')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Intent updates here when ready');
  });
});
