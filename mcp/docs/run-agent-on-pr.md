# How `run_agent_on_pr` waits and reuses a run

For contributors who change how a run is started, joined, repeated, or delivered. The diagram follows one call through [`runAgentOnPull`](../src/application/review-run.ts) and shows the follow-up with `get_findings`. The rules behind each branch are in the [README](../README.md#run_agent_on_pr).

Arrows are tool calls, tool results, and HTTP requests. Notes are what the server decides or remembers inside one process.

```mermaid
sequenceDiagram
    autonumber
    participant C as MCP client
    participant S as devdigest-mcp
    participant A as DevDigest API

    C->>S: run_agent_on_pr(repo, pr, agent)
    S->>A: GET /agents
    Note over S: The agent must be listed and enabled
    opt Pull request id is not cached
        S->>A: GET /repos
        S->>A: GET /repos/:id/pulls
    end
    S->>A: GET /pulls/:id (head and commits)
    Note over S: Wait for the turn of this pull request and agent
    S->>A: GET /pulls/:id/runs
    Note over S: After an unconfirmed POST, a new run listed here is recorded as own

    alt There is an active run to join
        Note over S: reuse = active, no POST
    else A result of an own run for this head may not have arrived
        Note over S: reuse = recovered, no POST
    else Otherwise
        Note over S: The call ends here, with no POST, if it is cancelled, out of<br/>preparation time, or began before an earlier POST ended unconfirmed
        S->>A: POST /pulls/:id/review (at most once)
        alt A run id is returned
            A-->>S: run id
            Note over S: Record the run, reuse = none
        else Refused, or no connection was made
            S-->>C: Error, no run was started (call ends)
        else Outcome unknown
            S->>A: GET /pulls/:id/runs (one read, no second POST)
            alt A new run of the agent is listed
                Note over S: Record the earliest one, reuse = none
            else No new run is seen
                Note over S: Remember the head and the earlier run ids for 30 minutes
                S-->>C: Error, the run may have started (call ends)
            end
        end
    end
    Note over S: Leave the turn, then wait for the run

    loop Until the run has ended or the wait is over
        Note over S: Pause 3 s (not before the first read of a recovered run)
        S->>A: GET /pulls/:id/runs
        opt Status is done
            S->>A: GET /pulls/:id/reviews
        end
    end

    alt The review was read
        S-->>C: done, with the verdict and short findings
        Note over S: Delivered, if not cancelled and under 50 s since the call began
    else The wait is over and the run was last seen running
        S-->>C: running, with the run_id (not a delivery)
    else The run failed, was cancelled, or lost its review
        S-->>C: Error that says how it ended
        Note over S: Delivered, by the same rule
    else The run cannot be read or its status is unknown
        S-->>C: Error, status unknown, with the run_id
    end

    opt Follow-up, for details or for a run that has not finished
        C->>S: get_findings(repo, pr, run_id)
        S->>A: GET /pulls/:id/runs
        S->>A: GET /pulls/:id/reviews
        Note over S: Waits for a run that is still active, and never sends a POST
        S-->>C: Summary and findings with why and fix, running, or an error
        Note over S: A returned review marks the run delivered, by the same rule
    end
```

## Reading the diagram

- **What can be reused.** The choice of an active run is in [`activeRunToJoin`](../src/application/active-run.ts): see [Which run it waits for](../README.md#which-run-it-waits-for). The recovered result and the delivery mark are in the [run ledger](../src/application/run-ledger.ts): see [Delivery and recovered results](../README.md#delivery-and-recovered-results).
- **The turn.** Calls of one process for the same pull request and agent look for a run, and start one, one at a time. Waiting for the run happens outside the turn. Another process or Studio takes no part in it.
- **The POST.** It has its own 15 s and is never cut by a cancel or by the call's limits. See [When the POST outcome is unknown](../README.md#when-the-post-outcome-is-unknown) and [Cancel and timeout](../README.md#cancel-and-timeout).
- **Time budget.** Everything before the POST must fit the preparation limit, waiting ends after `DEVDIGEST_MCP_WAIT_SECONDS`, and every read ends 10 s after that. See [Waiting and time budgets](../README.md#waiting-and-time-budgets). The polling is in [`pollRun`](../src/application/waiting.ts).
- **Not drawn.** A client cancel, a failed read before the POST (the call ends, and nothing is started), the retry of a cached pull request id that DevDigest no longer has, temporary poll failures, and progress notifications.
- **`get_findings`.** Only the case with `run_id` is drawn. It reads the agents too when `agent` is given, and resolves the pull request id when it is not cached. Without `run_id` it never waits ([`readFindings`](../src/application/findings.ts)).

Behavior is covered by tests against stub ports and a fake API, among them [joining](../test/protocol/run-agent-on-pr-join.test.ts), [delivery](../test/protocol/run-agent-on-pr-delivery.test.ts), [unknown POST outcome](../test/protocol/run-agent-on-pr-unknown-post.test.ts), and [waiting](../test/protocol/run-agent-on-pr-waiting.test.ts). On 2026-12-04, two paid runs were made against a real DevDigest API: one failed, and one outlasted the wait, came back as `running`, and was then read with `get_findings`. See [Paid runs](../README.md#paid-runs).
