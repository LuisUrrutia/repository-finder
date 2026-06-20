import { expect, test } from "bun:test";

import type { GitHubClient, GitHubListOptions } from "../src/github/client";
import { GITHUB_FIXTURE_REPOS } from "./fixtures/github";
import { FakeGitHubClient, createFakeGitHubApiError } from "./fakes/fake-github-client";

test("fake github client satisfies the production GitHubClient seam", async () => {
  const client: GitHubClient = new FakeGitHubClient();
  const options: GitHubListOptions = { perPage: 50 };

  const repos = await client.listUserRepos("alice", options);
  const contributors = await client.listRepoContributors("alice", "dotfiles", options);
  const code = await client.searchCode("filename:settings.json path:.claude", { perPage: 100, page: 1 });
  const defaultBranchFile = await client.resolveDefaultBranchFile("alice", "dotfiles", ".claude/settings.json");
  const defaultBranchFileMetadata = await client.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/settings.json");

  expect(repos[0].fullName).toBe("alice/dotfiles");
  expect(contributors[0].login).toBe("alice");
  expect(code.matches[0].repository.fullName).toBe("alice/dotfiles");
  expect(defaultBranchFile).toEqual({ path: ".claude/settings.json", sha: "sha-current-alice-settings" });
  expect(defaultBranchFileMetadata).toEqual({ path: ".claude/settings.json", sha: "sha-current-alice-settings", size: 512 });
});

test("fake github client records exact call order", async () => {
  const client = new FakeGitHubClient();
  const options: GitHubListOptions = { perPage: 50 };

  const repos = await client.listUserRepos("alice", options);
  const contributors = await client.listRepoContributors(repos[0].owner, repos[0].name, options);
  const duplicateRepos = await client.listUserRepos("charlie");
  await client.searchCode("filename:settings.json path:.claude", { perPage: 100, page: 1 });
  await client.resolveDefaultBranchFile("alice", "dotfiles", ".claude/settings.json");
  await client.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/settings.json");

  expect(client.callOrder.join(",")).toBe("listUserRepos:alice,listRepoContributors:alice/dotfiles,listUserRepos:charlie,searchCode:filename:settings.json path:.claude,resolveDefaultBranchFile:alice/dotfiles/.claude/settings.json,resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/settings.json");
  expect(client.calls[0].options).toEqual({ perPage: 50 });
  expect(client.calls[1].options).toEqual({ perPage: 50 });
  expect(repos[0].fullName).toBe("alice/dotfiles");
  expect(contributors.length).toBe(5);
  expect(duplicateRepos[1].fullName).toBe(GITHUB_FIXTURE_REPOS[2].fullName);
});

test("fake github client simulates rate limit failures", async () => {
  const client = new FakeGitHubClient();
  client.queueFailure("listUserRepos", "bob", createFakeGitHubApiError(429, "rate limited", 60));
  client.queueFailure("listRepoContributors", "alice/dotfiles", createFakeGitHubApiError(403, "forbidden", 15));
  client.queueFailure("resolveDefaultBranchFile", "alice/dotfiles/.claude/settings.json", createFakeGitHubApiError(429, "resolver limited", 10));
  client.queueFailure("resolveDefaultBranchFileMetadata", "alice/dotfiles/.claude/settings.json", createFakeGitHubApiError(429, "metadata resolver limited", 20));

  try {
    await client.listUserRepos("bob");
    throw new Error("expected listUserRepos to throw");
  } catch (error) {
    const apiError = error as { status?: number; retryAfterSeconds?: number; remaining?: number; message?: string };
    expect(apiError.status).toBe(429);
    expect(apiError.retryAfterSeconds).toBe(60);
    expect(apiError.remaining).toBe(0);
    expect(apiError.message).toBe("rate limited");
  }

  try {
    await client.listRepoContributors("alice", "dotfiles");
    throw new Error("expected listRepoContributors to throw");
  } catch (error) {
    const apiError = error as { status?: number; retryAfterSeconds?: number; remaining?: number; message?: string };
    expect(apiError.status).toBe(403);
    expect(apiError.retryAfterSeconds).toBe(15);
    expect(apiError.remaining).toBe(0);
    expect(apiError.message).toBe("forbidden");
  }

  try {
    await client.resolveDefaultBranchFile("alice", "dotfiles", ".claude/settings.json");
    throw new Error("expected resolveDefaultBranchFile to throw");
  } catch (error) {
    const apiError = error as { status?: number; retryAfterSeconds?: number; remaining?: number; message?: string };
    expect(apiError.status).toBe(429);
    expect(apiError.retryAfterSeconds).toBe(10);
    expect(apiError.remaining).toBe(0);
    expect(apiError.message).toBe("resolver limited");
  }

  try {
    await client.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/settings.json");
    throw new Error("expected resolveDefaultBranchFileMetadata to throw");
  } catch (error) {
    const apiError = error as { status?: number; retryAfterSeconds?: number; remaining?: number; message?: string };
    expect(apiError.status).toBe(429);
    expect(apiError.retryAfterSeconds).toBe(20);
    expect(apiError.remaining).toBe(0);
    expect(apiError.message).toBe("metadata resolver limited");
  }

  expect(client.callOrder.join(",")).toBe("listUserRepos:bob,listRepoContributors:alice/dotfiles,resolveDefaultBranchFile:alice/dotfiles/.claude/settings.json,resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/settings.json");
});
