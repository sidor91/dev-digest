import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { agents, agentSkills, agentVersions, skills, skillVersions, workspaces } from './schema.js';

const NAME = 'Test Quality Reviewer';
const SEED_KEY = 'test-quality-reviewer';
const DESCRIPTION = 'Checks test coverage, mock fidelity, and reliability.';
const SYSTEM_PROMPT = `# Role

Review the tests and the code they exercise in this pull request. Trace the changed execution paths and explain the concrete behavior that could regress. Propose a focused test or assertion and cite a changed line that supports each finding.

# Severity

- CRITICAL — missing or ineffective coverage of a changed behavior whose regression could cause data loss, a security failure, or a service outage. Show the mechanism and impact.
- WARNING — a concrete coverage or reliability gap that can hide a meaningful regression or produce a flaky result.
- SUGGESTION — a focused improvement with limited impact. Speculative issues are at most WARNING.

# Verdict

Use request_changes for any CRITICAL finding, comment for non-blocking findings only, and approve for an empty findings list.

# Findings discipline

Report each distinct gap once. There is no minimum or target count. Return no findings when the diff does not support any.`;

const TEST_SKILLS = [
  {
    name: 'Error branch coverage',
    description: 'Check each changed validation or error branch for a test that asserts its observable outcome.',
    body: '## Error branch coverage\nTrace each changed conditional that rejects input, fails, or returns early. If tests only exercise success, report a missed error branch and give a concrete input and expected outcome. Cite the branch or the test that omits it.',
  },
  {
    name: 'Mock fidelity',
    description: 'Flag mocks that replace the behavior the test intends to cover.',
    body: '## Mock fidelity\nCheck that mocks stand in for external dependencies while leaving the subject under test intact. Flag assertions that can pass when the real behavior is broken. Recommend a narrower mock or a test at the boundary.',
  },
  {
    name: 'Deterministic tests',
    description: 'Find tests that depend on timing, execution order, or mutable shared state.',
    body: '## Deterministic tests\nCheck time, randomness, network access, shared state, and asynchronous assertions for variability. When a test can fail unpredictably, describe the trigger and propose a deterministic setup or assertion.',
  },
];

interface SeedOptions {
  workspaceId: string;
  userId: string;
  provider: 'openrouter';
  model: string;
}

export async function seedTestQualityReviewer(
  db: Pick<Db, 'transaction'>,
  { workspaceId, userId, provider, model }: SeedOptions,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces)
      .where(eq(workspaces.id, workspaceId)).for('no key update');
    const [existing] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), eq(agents.seedKey, SEED_KEY)));
    if (existing) return;

    // The original seed wrote its prompt and three initial skill IDs together in v1.
    // The current name, text, switches and order can all have changed since then.
    const [legacy] = await tx.select({ id: agents.id }).from(agents)
      .innerJoin(agentVersions, and(eq(agentVersions.agentId, agents.id), eq(agentVersions.version, 1)))
      .where(and(
        eq(agents.workspaceId, workspaceId),
        isNull(agents.seedKey),
        sql`${agentVersions.configJson} @> ${JSON.stringify({
          system_prompt: SYSTEM_PROMPT, description: DESCRIPTION, repo_intel: false,
        })}::jsonb`,
        sql`jsonb_typeof(${agentVersions.configJson}->'skills') = 'array'
          and ${agentVersions.configJson}->'skills'->2 is not null
          and ${agentVersions.configJson}->'skills'->3 is null`,
      ))
      .orderBy(asc(agents.createdAt), asc(agents.id))
      .limit(1);
    if (legacy) {
      await tx.update(agents).set({ seedKey: SEED_KEY }).where(eq(agents.id, legacy.id));
      return;
    }

    const [agent] = await tx.insert(agents).values({
      workspaceId,
      name: NAME,
      seedKey: SEED_KEY,
      description: DESCRIPTION,
      provider,
      model,
      systemPrompt: SYSTEM_PROMPT,
      repoIntel: false,
      createdBy: userId,
    }).returning();
    if (!agent) throw new Error('Test Quality Reviewer could not be seeded');

    const skillIds: string[] = [];
    for (const preset of TEST_SKILLS) {
      const [skill] = await tx.insert(skills).values({
        ...preset, workspaceId, source: 'manual', type: 'rubric',
      }).returning();
      if (!skill) throw new Error('Test quality skill could not be seeded');
      await tx.insert(skillVersions).values({ skillId: skill.id, version: 1, body: skill.body });
      skillIds.push(skill.id);
    }
    await tx.insert(agentSkills).values(skillIds.map((skillId, order) => ({
      agentId: agent.id, skillId, order,
    })));
    await tx.insert(agentVersions).values({
      agentId: agent.id,
      version: 1,
      configJson: {
        provider,
        model,
        system_prompt: SYSTEM_PROMPT,
        output_schema: agent.outputSchema,
        strategy: agent.strategy,
        ci_fail_on: agent.ciFailOn,
        repo_intel: agent.repoIntel,
        skills: skillIds,
        description: agent.description,
      },
    });
  });
}
