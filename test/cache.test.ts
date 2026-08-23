import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";

import { FileCache, safeCacheKey } from "../src/cache/file-cache";
import { CachedGitHubClient, codeSearchCacheKey, defaultBranchFileCacheKey, defaultBranchFileMetadataCacheKey, defaultCacheTtlSeconds, ownerProfileCacheKey, repoContributorsCacheKey, repositoryCacheKey, userReposCacheKey } from "../src/github/cached-client";
import type { GitHubCachePartition } from "../src/github/client";
import { FakeGitHubClient } from "./fakes/fake-github-client";

test("FileCache misses, hits fresh envelopes, treats stale envelopes as stale, and clears files", async () => {
  const baseDir = await tempCacheDir();
  let now = 1_000;
  const cache = new FileCache({ baseDir, now: () => now });
  const key = "user-repos:{alice}";

  expect(await cache.read<string>(key)).toEqual({ status: "miss" });

  await cache.write(key, "cached", 10);
  expect(await cache.read<string>(key)).toMatchObject({ status: "hit", value: "cached" });

  now = 11_001;
  expect(await cache.read<string>(key)).toMatchObject({ status: "stale" });

  await cache.clear();
  expect(await cache.read<string>(key)).toEqual({ status: "miss" });
});

test("cache keys separate user repositories from repository contributors and stay path-safe", () => {
  const userKey = userReposCacheKey("owner/repo", { perPage: 100 });
  const contributorsKey = repoContributorsCacheKey("owner", "repo", { perPage: 100 });

  expect(userKey).not.toBe(contributorsKey);
  expect(userKey).toBe(userReposCacheKey("owner/repo", { perPage: 100 }));
  expect(safeCacheKey(contributorsKey)).toMatch(/^[a-f0-9]+$/);
});

test("user repository cache keys include repository-list payload-shape identity", () => {
  const key = userReposCacheKey("alice", { perPage: 100 });

  expect(key).toContain("repository-list-v2");
});

test("owner profile cache keys include payload shape, login, and client partition", () => {
  const ghKey = ownerProfileCacheKey("alice", { kind: "gh" });
  const restKey = ownerProfileCacheKey("alice", { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:test" });

  expect(ghKey).toContain("owner-profile:owner-profile-v1:gh:alice");
  expect(restKey).not.toBe(ghKey);
  expect(safeCacheKey(ghKey)).toMatch(/^[a-f0-9]+$/);
});

test("repository cache keys include payload shape, full name, and client partition", () => {
  const ghKey = repositoryCacheKey("alice", "dotfiles", { kind: "gh" });
  const restKey = repositoryCacheKey("alice", "dotfiles", { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:test" });

  expect(ghKey).toContain("repository:repository-v2:gh:alice/dotfiles");
  expect(restKey).not.toBe(ghKey);
  expect(safeCacheKey(ghKey)).toMatch(/^[a-f0-9]+$/);
});

test("repository contributor cache keys include contributor-list payload-shape identity", () => {
  const key = repoContributorsCacheKey("owner", "repo", { perPage: 100 });

  expect(key).toContain("contributor-list-v1");
});

test("GitHub cache payload families use distinct version identity for similar targets and options", () => {
  const userKey = userReposCacheKey("owner/repo", { perPage: 100 });
  const contributorsKey = repoContributorsCacheKey("owner", "repo", { perPage: 100 });

  expect(userKey).toContain("user-repos:repository-list-v2:");
  expect(contributorsKey).toContain("repo-contributors:contributor-list-v1:");
  expect(userKey.includes("contributor-list-v1")).toBe(false);
  expect(contributorsKey.includes("repository-list-v2")).toBe(false);
  expect(userKey).not.toBe(contributorsKey);
});

test("code search cache keys include distinct payload shape, query, page, per-page, and client partition", () => {
  const query = "settings filename:settings.json path:.claude";
  const firstPage = codeSearchCacheKey(query, { perPage: 100, page: 1 }, { kind: "gh" });
  const secondPage = codeSearchCacheKey(query, { perPage: 100, page: 2 }, { kind: "gh" });
  const restPage = codeSearchCacheKey(query, { perPage: 100, page: 1 }, { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:test" });

  expect(firstPage).toContain("code-search:code-search-result-v2:gh:");
  expect(firstPage).toContain(query);
  expect(firstPage).toContain("perPage=100:page=1");
  expect(secondPage).not.toBe(firstPage);
  expect(restPage).not.toBe(firstPage);
  expect(safeCacheKey(firstPage)).toMatch(/^[a-f0-9]+$/);
  expect(safeCacheKey(firstPage).length <= 200).toBe(true);
  expect(safeCacheKey(restPage).length).toBe(32);
});

test("default branch file cache keys include distinct payload shape, target path, and partition", () => {
  const ghKey = defaultBranchFileCacheKey("alice", "dotfiles", ".claude/settings.json", { kind: "gh" });
  const restKey = defaultBranchFileCacheKey("alice", "dotfiles", ".claude/settings.json", { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:test" });

  expect(ghKey).toContain("default-branch-file:default-branch-file-v1:gh:alice/dotfiles/.claude/settings.json");
  expect(restKey).not.toBe(ghKey);
  expect(safeCacheKey(ghKey)).toMatch(/^[a-f0-9]+$/);
});

test("default branch file metadata cache keys include distinct payload shape, target path, and partition", () => {
  const ghKey = defaultBranchFileMetadataCacheKey("alice", "dotfiles", ".claude/settings.json", { kind: "gh" });
  const restKey = defaultBranchFileMetadataCacheKey("alice", "dotfiles", ".claude/settings.json", { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:test" });

  expect(ghKey).toContain("default-branch-file-metadata:default-branch-file-metadata-v1:gh:alice/dotfiles/.claude/settings.json");
  expect(restKey).not.toBe(ghKey);
  expect(safeCacheKey(ghKey)).toMatch(/^[a-f0-9]+$/);
});

test("cache keys include selected GitHub client mode and credential identity without raw tokens", () => {
  const publicPartition: GitHubCachePartition = { kind: "rest-public" };
  const firstTokenPartition: GitHubCachePartition = { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:first-fingerprint" };
  const secondTokenPartition: GitHubCachePartition = { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:second-fingerprint" };

  const publicKey = userReposCacheKey("alice", { perPage: 100 }, publicPartition);
  const firstTokenKey = userReposCacheKey("alice", { perPage: 100 }, firstTokenPartition);
  const secondTokenKey = userReposCacheKey("alice", { perPage: 100 }, secondTokenPartition);

  expect(publicKey).not.toBe(firstTokenKey);
  expect(firstTokenKey).not.toBe(secondTokenKey);
  expect(firstTokenKey.includes("ghp_raw_secret_token")).toBe(false);
});

test("CachedGitHubClient serves fresh user repo cache hits without touching the inner client", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const firstRepos = await firstClient.listUserRepos("alice", { perPage: 100 });
  expect(firstRepos.length).toBeGreaterThan(0);
  expect(firstInner.callOrder).toEqual(["listUserRepos:alice"]);

  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const secondRepos = await secondClient.listUserRepos("alice", { perPage: 100 });

  expect(secondRepos.map((repo) => repo.fullName)).toEqual(firstRepos.map((repo) => repo.fullName));
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient serves fresh owner profile cache hits without touching the inner client", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.getOwnerProfile("alice");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.getOwnerProfile("alice");

  expect(first).toEqual({ login: "alice", followers: 12 });
  expect(second).toEqual(first);
  expect(firstInner.callOrder).toEqual(["getOwnerProfile:alice"]);
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient serves fresh complete repository cache hits without touching the inner client", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.getRepository("alice", "dotfiles");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.getRepository("alice", "dotfiles");

  expect(first.stars).toBe(42);
  expect(second).toEqual(first);
  expect(firstInner.callOrder).toEqual(["getRepository:alice/dotfiles"]);
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient partitions read-through cache by selected GitHub client mode", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const ghInner = new FakeGitHubClient();
  const ghClient = new CachedGitHubClient(ghInner, { cache, ttlSeconds: 60, cachePartition: { kind: "gh" } });

  await ghClient.listUserRepos("alice", { perPage: 100 });
  expect(ghInner.callOrder).toEqual(["listUserRepos:alice"]);

  const publicInner = new FakeGitHubClient();
  const publicClient = new CachedGitHubClient(publicInner, { cache, ttlSeconds: 60, cachePartition: { kind: "rest-public" } });
  await publicClient.listUserRepos("alice", { perPage: 100 });

  expect(publicInner.callOrder).toEqual(["listUserRepos:alice"]);
});

test("CachedGitHubClient partitions token-backed REST cache by credential identity", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, {
    cache,
    ttlSeconds: 60,
    cachePartition: { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:first" },
  });

  await firstClient.listUserRepos("alice", { perPage: 100 });
  expect(firstInner.callOrder).toEqual(["listUserRepos:alice"]);

  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, {
    cache,
    ttlSeconds: 60,
    cachePartition: { kind: "rest-token", credentialIdentity: "GH_TOKEN:sha256:second" },
  });
  await secondClient.listUserRepos("alice", { perPage: 100 });

  expect(secondInner.callOrder).toEqual(["listUserRepos:alice"]);
});

test("CachedGitHubClient writes GitHub responses with the default cache TTL", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const inner = new FakeGitHubClient();
  const client = new CachedGitHubClient(inner, { cache });

  await client.listUserRepos("alice", { perPage: 100 });

  const cached = await cache.read(userReposCacheKey("alice", { perPage: 100 }));
  expect(cached.status).toBe("hit");
  if (cached.status !== "hit") {
    throw new Error("expected fresh cached GitHub response");
  }
  expect(defaultCacheTtlSeconds()).toBe(259200);
  expect(cached.envelope.ttlSeconds).toBe(defaultCacheTtlSeconds());
});

test("CachedGitHubClient serves code search cache hits by query page", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const query = "filename:settings.json path:.claude";
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.searchCode(query, { perPage: 100, page: 1 });
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.searchCode(query, { perPage: 100, page: 1 });

  expect(first.matches.length).toBeGreaterThan(0);
  expect(second.matches.map((match) => match.sha)).toEqual(first.matches.map((match) => match.sha));
  expect(firstInner.callOrder).toEqual([`searchCode:${query}`]);
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient serves default branch file cache hits", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.resolveDefaultBranchFile("alice", "dotfiles", ".claude/settings.json");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.resolveDefaultBranchFile("alice", "dotfiles", ".claude/settings.json");

  expect(first).toEqual({ path: ".claude/settings.json", sha: "sha-current-alice-settings" });
  expect(second).toEqual(first);
  expect(firstInner.callOrder).toEqual(["resolveDefaultBranchFile:alice/dotfiles/.claude/settings.json"]);
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient does not cache missing default branch files", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.resolveDefaultBranchFile("alice", "dotfiles", ".claude/missing.json");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.resolveDefaultBranchFile("alice", "dotfiles", ".claude/missing.json");

  expect(first).toBe(undefined);
  expect(second).toBe(undefined);
  expect(firstInner.callOrder).toEqual(["resolveDefaultBranchFile:alice/dotfiles/.claude/missing.json"]);
  expect(secondInner.callOrder).toEqual(["resolveDefaultBranchFile:alice/dotfiles/.claude/missing.json"]);
});

test("CachedGitHubClient serves default branch file metadata cache hits", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/settings.json");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/settings.json");

  expect(first).toEqual({ path: ".claude/settings.json", sha: "sha-current-alice-settings", size: 512 });
  expect(second).toEqual(first);
  expect(firstInner.callOrder).toEqual(["resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/settings.json"]);
  expect(secondInner.callOrder).toEqual([]);
});

test("CachedGitHubClient does not cache missing default branch file metadata", async () => {
  const baseDir = await tempCacheDir();
  const cache = new FileCache({ baseDir, now: () => 1_000 });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 60 });

  const first = await firstClient.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/missing.json");
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 60 });
  const second = await secondClient.resolveDefaultBranchFileMetadata("alice", "dotfiles", ".claude/missing.json");

  expect(first).toBe(undefined);
  expect(second).toBe(undefined);
  expect(firstInner.callOrder).toEqual(["resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/missing.json"]);
  expect(secondInner.callOrder).toEqual(["resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/missing.json"]);
});

test("CachedGitHubClient refreshes stale contributor cache entries and overwrites them", async () => {
  const baseDir = await tempCacheDir();
  let now = 1_000;
  const cache = new FileCache({ baseDir, now: () => now });
  const firstInner = new FakeGitHubClient();
  const firstClient = new CachedGitHubClient(firstInner, { cache, ttlSeconds: 1 });

  await firstClient.listRepoContributors("shared", "shared-dotfiles", { perPage: 100 });
  expect(firstInner.callOrder).toEqual(["listRepoContributors:shared/shared-dotfiles"]);

  now = 2_001;
  const secondInner = new FakeGitHubClient();
  const secondClient = new CachedGitHubClient(secondInner, { cache, ttlSeconds: 1 });
  await secondClient.listRepoContributors("shared", "shared-dotfiles", { perPage: 100 });

  expect(secondInner.callOrder).toEqual(["listRepoContributors:shared/shared-dotfiles"]);
  const text = await Bun.file(join(baseDir, `${safeCacheKey(repoContributorsCacheKey("shared", "shared-dotfiles", { perPage: 100 }))}.json`)).text();
  expect(JSON.parse(text)).toMatchObject({ fetchedAt: 2_001, ttlSeconds: 1 });
});

async function tempCacheDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "octosift-cache-test-"));
}
