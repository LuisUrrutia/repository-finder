import { expect, test } from "bun:test";

import * as responseMapping from "../src/github/response-mapping";
import { mapGitHubCodeSearchResult, mapGitHubContributor, mapGitHubOwnerProfile, mapGitHubRepo } from "../src/github/response-mapping";

const repoJson = {
  name: "dotfiles",
  full_name: "alice/dotfiles",
  html_url: "https://github.com/alice/dotfiles",
  description: null,
  topics: ["dotfiles", "stow"],
  stargazers_count: 42,
  forks_count: 7,
  size: 128,
  language: null,
  fork: false,
  archived: false,
  updated_at: "2026-05-25T10:00:00Z",
  pushed_at: null,
  owner: { login: "alice", type: "User" },
};

test("maps GitHub repository responses to domain metadata", () => {
  const repo = mapGitHubRepo(repoJson);

  expect(repo).toEqual({
    owner: "alice",
    ownerType: "User",
    name: "dotfiles",
    fullName: "alice/dotfiles",
    url: "https://github.com/alice/dotfiles",
    description: null,
    topics: ["dotfiles", "stow"],
    stars: 42,
    forks: 7,
    size: 128,
    language: null,
    isFork: false,
    isArchived: false,
    updatedAt: "2026-05-25T10:00:00Z",
    pushedAt: null,
  });
});

test("keeps current loose repository default mapping", () => {
  const repo = mapGitHubRepo({
    ...repoJson,
    description: undefined,
    topics: "dotfiles",
    language: undefined,
    updated_at: undefined,
    pushed_at: undefined,
    stargazers_count: undefined,
    forks_count: undefined,
    size: undefined,
    fork: undefined,
    archived: undefined,
  });

  expect(repo.description).toBe(null);
  expect(repo.topics).toEqual([]);
  expect(repo.language).toBe(null);
  expect(repo.updatedAt).toBe(null);
  expect(repo.pushedAt).toBe(null);
  expect(repo.stars).toBe(0);
  expect(repo.forks).toBe(0);
  expect(repo.size).toBe(0);
  expect(repo.isFork).toBe(false);
  expect(repo.isArchived).toBe(false);
});

test("maps GitHub contributor responses with response-level bot classification", () => {
  expect(mapGitHubContributor({ login: "alice", html_url: "https://github.com/alice", contributions: 12, type: "User" })).toEqual({
    login: "alice",
    url: "https://github.com/alice",
    contributions: 12,
    isBot: false,
  });

  expect(mapGitHubContributor({ login: "github-actions", html_url: "https://github.com/actions", contributions: 3, type: "Bot" }).isBot).toBe(true);
  expect(mapGitHubContributor({ login: "dependabot[bot]", html_url: "https://github.com/apps/dependabot", contributions: 4, type: "User" }).isBot).toBe(true);
  expect(mapGitHubContributor({ login: "renovate", html_url: "https://github.com/renovate", contributions: 5, type: "User" }).isBot).toBe(true);
});

test("maps GitHub owner profile metrics", () => {
  expect(mapGitHubOwnerProfile({ login: "alice", followers: 123 })).toEqual({ login: "alice", followers: 123 });
});

test("maps GitHub code search responses with embedded repository metadata", () => {
  const result = mapGitHubCodeSearchResult({
    total_count: 1,
    incomplete_results: false,
    items: [{ name: "settings.json", path: ".claude/settings.json", sha: "blob-sha", html_url: "https://github.com/alice/dotfiles/blob/main/.claude/settings.json", repository: repoJson }],
  });

  expect(result.totalCount).toBe(1);
  expect(result.incompleteResults).toBe(false);
  expect(result.matches[0]).toMatchObject({
    name: "settings.json",
    path: ".claude/settings.json",
    sha: "blob-sha",
    url: "https://github.com/alice/dotfiles/blob/main/.claude/settings.json",
  });
  expect(result.matches[0].repository.fullName).toBe("alice/dotfiles");
});

test("keeps response mapping dependency direction narrow", async () => {
  const source = await Bun.file(new URL("../src/github/response-mapping.ts", import.meta.url).pathname).text();

  expect(Object.keys(responseMapping).sort()).toEqual(["mapGitHubCodeSearchResult", "mapGitHubContributor", "mapGitHubOwnerProfile", "mapGitHubRepo"]);
  expect(source.includes("../domain/types")).toBe(true);
  expect(source.includes("../rules/bots")).toBe(true);
  expect(source.includes("./client")).toBe(false);
  expect(source.includes("./gh-adapter")).toBe(false);
  expect(source.includes("./rest-adapter")).toBe(false);
});
