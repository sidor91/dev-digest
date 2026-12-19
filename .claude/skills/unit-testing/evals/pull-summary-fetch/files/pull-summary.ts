import { randomUUID } from 'node:crypto';

export interface PullSummary {
  id: string;
  repo: string;
  number: number;
  title: string;
  author: string;
  changedFiles: number;
  fetchedAt: string;
}

interface GitHubPull {
  title: string;
  user: { login: string };
  changed_files: number;
}

export async function fetchPullSummary(repo: string, number: number): Promise<PullSummary> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN is not set');
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub responded with ${response.status}`);
  }
  const pull = (await response.json()) as GitHubPull;
  return {
    id: randomUUID(),
    repo,
    number,
    title: pull.title.trim(),
    author: pull.user.login,
    changedFiles: pull.changed_files,
    fetchedAt: new Date().toISOString(),
  };
}
