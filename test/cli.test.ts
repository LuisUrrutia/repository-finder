import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "bun:test";

import { FileCache } from "../src/cache/file-cache";
import { runCli } from "../src/cli/index";
import { EXIT_CODE_PARTIAL_FAILURE, EXIT_CODE_RATE_LIMIT_EXHAUSTED, EXIT_CODE_SUCCESS, type ScanWarning, type SearchCandidate } from "../src/domain/types";
import { createCliIo, createFakeCliDependencies, createTempCliCacheDir, emptyScanResult, runCliForTest } from "./cli-harness";
import { FakeGitHubClient, createFakeGitHubApiError } from "./fakes/fake-github-client";
import { cloneRepo, GITHUB_FIXTURE_REPOS } from "./fixtures/github";

test("prints expanded help without selecting a GitHub client", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["--help"], io.writers, {
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched for help");
    },
  });

  expect(exitCode).toBe(0);
  expect(io.stdout.join("\n")).toContain("Usage: octosift");
  expect(io.stdout.join("\n")).toContain("Usage: octosift <intent> [options]");
  expect(io.stdout.join("\n")).toContain("--format <json|csv>");
  expect(io.stdout.join("\n")).toContain("@path");
  expect(io.stdout.join("\n")).toContain("--max-repos <n>");
  expect(io.stdout.join("\n")).toContain("--ignore-organizations");
  expect(io.stderr.join("\n")).toBe("");
});


test("help documents cache flags without selecting a GitHub client", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["--help"], io.writers, {
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched for help");
    },
  });

  expect(exitCode).toBe(0);
  expect(io.stdout.join("\n")).toContain("--no-cache");
  expect(io.stdout.join("\n")).toContain("--cache-ttl <seconds>");
  expect(io.stdout.join("\n")).toContain("--clear-cache");
  expect(io.stdout.join("\n")).toContain("--help");
  expect(io.stdout.join("\n").includes("--help, -h")).toBe(false);
  expect(io.stdout.join("\n").includes("--version, -v")).toBe(false);
  expect(io.stdout.join("\n")).toContain("exclusive");
  expect(io.stderr.join("\n")).toBe("");
});

test("caches GitHub API responses by default across CLI runs", async () => {
  const cacheDir = await createTempCliCacheDir();
  const firstIo = createCliIo();
  const firstClient = new FakeGitHubClient();
  const firstExit = await runCli(["dotfiles", "alice"], firstIo.writers, createFakeCliDependencies(firstClient, { cacheDir }));

  const secondIo = createCliIo();
  const secondClient = new FakeGitHubClient();
  const secondExit = await runCli(["dotfiles", "alice"], secondIo.writers, createFakeCliDependencies(secondClient, { cacheDir }));

  expect(firstExit).toBe(EXIT_CODE_SUCCESS);
  expect(secondExit).toBe(EXIT_CODE_SUCCESS);
  expect(firstClient.callOrder).toEqual(["listUserRepos:alice"]);
  expect(secondClient.callOrder).toEqual([]);
  expect(JSON.parse(secondIo.stdout.join("\n")).length).toBeGreaterThan(0);
});

test("caches GitHub API responses separately by selected client mode", async () => {
  const cacheDir = await createTempCliCacheDir();
  const publicIo = createCliIo();
  const publicClient = new FakeGitHubClient();
  const publicExit = await runCli(["dotfiles", "alice"], publicIo.writers, createFakeCliDependencies(publicClient, { kind: "rest-public", cacheDir }));

  const tokenIo = createCliIo();
  const tokenClient = new FakeGitHubClient();
  const tokenExit = await runCli(["dotfiles", "alice"], tokenIo.writers, createFakeCliDependencies(tokenClient, { kind: "rest-token", cacheDir }));

  expect(publicExit).toBe(EXIT_CODE_SUCCESS);
  expect(tokenExit).toBe(EXIT_CODE_SUCCESS);
  expect(publicClient.callOrder).toEqual(["listUserRepos:alice"]);
  expect(tokenClient.callOrder).toEqual(["listUserRepos:alice"]);
});

test("--no-cache bypasses the persistent GitHub API cache", async () => {
  const cacheDir = await createTempCliCacheDir();
  const firstIo = createCliIo();
  const firstClient = new FakeGitHubClient();
  await runCli(["dotfiles", "--no-cache", "alice"], firstIo.writers, createFakeCliDependencies(firstClient, { cacheDir }));

  const secondIo = createCliIo();
  const secondClient = new FakeGitHubClient();
  await runCli(["dotfiles", "--no-cache", "alice"], secondIo.writers, createFakeCliDependencies(secondClient, { cacheDir }));

  expect(firstClient.callOrder).toEqual(["listUserRepos:alice"]);
  expect(secondClient.callOrder).toEqual(["listUserRepos:alice"]);
});

test("--cache-ttl accepts zero and refreshes every run", async () => {
  const cacheDir = await createTempCliCacheDir();
  const firstIo = createCliIo();
  const firstClient = new FakeGitHubClient();
  await runCli(["dotfiles", "--cache-ttl", "0", "alice"], firstIo.writers, createFakeCliDependencies(firstClient, { cacheDir }));

  const secondIo = createCliIo();
  const secondClient = new FakeGitHubClient();
  await runCli(["dotfiles", "--cache-ttl", "0", "alice"], secondIo.writers, createFakeCliDependencies(secondClient, { cacheDir }));

  expect(firstClient.callOrder).toEqual(["listUserRepos:alice"]);
  expect(secondClient.callOrder).toEqual(["listUserRepos:alice"]);
});

test("rejects invalid --cache-ttl values", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["dotfiles", "--cache-ttl", "1.5", "alice"], io.writers, createFakeCliDependencies(new FakeGitHubClient()));

  expect(exitCode).toBe(1);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("Invalid --cache-ttl value: 1.5");
});

test("--clear-cache clears cache and exits before selecting a GitHub client or scanning", async () => {
  const cacheDir = await createTempCliCacheDir();
  const cache = new FileCache({ baseDir: cacheDir });
  await cache.write("user-repos:alice", [{ fullName: "alice/dotfiles" }], 60);
  const io = createCliIo();
  let scanned = false;

  const exitCode = await runCli(["--clear-cache"], io.writers, {
    createFileCache: () => cache,
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched for clear-cache");
    },
    scanInputs: async () => {
      scanned = true;
      return emptyScanResult(0);
    },
  });

  expect(exitCode).toBe(0);
  expect(scanned).toBe(false);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toBe("");
  expect(await cache.read("user-repos:alice")).toEqual({ status: "miss" });
});

test("prints version without selecting a GitHub client", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["--version"], io.writers, {
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched for version");
    },
  });

  expect(exitCode).toBe(0);
  expect(io.stdout.join("\n")).toBe("0.0.0");
  expect(io.stderr.join("\n")).toBe("");
});

test("rejects exclusive commands mixed with scan inputs before selecting a GitHub client", async () => {
  const result = await runCliForTest(["--help", "dotfiles", "alice"], {
    dependencies: {
      createDefaultGitHubClient: async () => {
        throw new Error("GitHub should not be touched after parse errors");
      },
    },
  });

  expect(result.exitCode).toBe(1);
  expect(result.stdout.join("\n")).toBe("");
  expect(result.stderr.join("\n")).toContain("--help cannot be combined with scan inputs or flags");
});

test("rejects unknown intent before selecting a GitHub client", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["alice"], io.writers, {
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched after empty scan inputs");
    },
  });

  expect(exitCode).toBe(1);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("Unknown search intent: alice");
});

test("rejects short aliases as unknown options", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["-h"], io.writers, {
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched after parse errors");
    },
  });

  expect(exitCode).toBe(1);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("Unknown option: -h");
});

test("valid scan flags without inputs still reach input normalization", async () => {
  const io = createCliIo();
  const seenArgs: unknown[][] = [];
  const exitCode = await runCli(["dotfiles", "--format", "csv"], io.writers, {
    normalizeInputs: async (args) => {
      seenArgs.push([...args]);
      return { inputs: [], errors: [] };
    },
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched after empty normalized inputs");
    },
  });

  expect(exitCode).toBe(1);
  expect(seenArgs[0]).toEqual([]);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("At least one GitHub user, repository, URL, or input file is required.");
});

test("scans a user and writes JSON by default", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "alice"], io.writers, createFakeCliDependencies(client));

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(io.stderr.join("\n")).toBe("");
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];
  expect(output.map((candidate) => candidate.fullName).join(",")).toBe("alice/dotfiles,alice/terminal-setup,shared/shared-dotfiles");
  expect(output.every((candidate) => Number(candidate.score) >= 3)).toBe(true);
  expect(output.every((candidate) => !("owner" in candidate))).toBe(true);
  expect(output.every((candidate) => !("name" in candidate))).toBe(true);
  expect(output.every((candidate) => !("topics" in candidate))).toBe(true);
  expect(output.every((candidate) => !("matchedSignals" in candidate))).toBe(true);
  expect(output.every((candidate) => !("matchedFiles" in candidate))).toBe(true);
  expect(output.every((candidate) => !("sourceUser" in candidate))).toBe(true);
  expect(output.every((candidate) => !("sourceInput" in candidate))).toBe(true);
  expect(client.callOrder.join(",")).toBe("listUserRepos:alice");
});

test("--verbose includes JSON provenance and matched signals", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "--verbose", "alice"], io.writers, createFakeCliDependencies(client));

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];
  const dotfiles = output.find((candidate) => candidate.fullName === "alice/dotfiles");

  if (dotfiles === undefined) {
    throw new Error("missing alice/dotfiles candidate");
  }

  expect(Array.isArray(dotfiles.matchedSignals)).toBe(true);
  expect(dotfiles.sourceUser).toEqual(["alice"]);
  expect(dotfiles.sourceInput).toEqual(["alice"]);
});

test("routes CSV format and keeps warnings off stdout", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "--format", "csv", "alice"], io.writers, createFakeCliDependencies(client));

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(io.stdout[0].startsWith("url,fullName,description")).toBe(true);
  expect(io.stdout[0].split("\n")[0]).toBe("url,fullName,description,stars,forks,language,isFork,isArchived,updatedAt,pushedAt,score");
  expect(io.stdout.join("\n")).toContain("https://github.com/alice/dotfiles");
  expect(io.stderr.join("\n")).toBe("");
});

test("--verbose includes CSV provenance and matched signal columns", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "--format", "csv", "--verbose", "alice"], io.writers, createFakeCliDependencies(client));

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(io.stdout[0].split("\n")[0]).toBe(
    "url,owner,name,fullName,description,topics,stars,forks,language,isFork,isArchived,updatedAt,pushedAt,matchedFiles,matchedSignals,score,sourceUser,sourceInput",
  );
  expect(io.stdout.join("\n")).toContain(",alice,alice");
});

test("sorts emitted candidates by score and recent push instead of recent update", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "alice"], io.writers, {
    ...createFakeCliDependencies(client),
    scanInputs: async () => ({
      candidates: [
        candidateForCli("alice/newer-update-older-push", 10, "2026-06-01T10:00:00Z", { pushedAt: "2026-05-01T10:00:00Z" }),
        candidateForCli("alice/high-score", 20, "2026-01-01T10:00:00Z", { pushedAt: "2026-01-01T10:00:00Z" }),
        candidateForCli("alice/older-update-newer-push", 10, "2026-05-01T10:00:00Z", { pushedAt: "2026-06-01T10:00:00Z" }),
      ],
      warnings: [],
      partialFailure: false,
      exitCode: EXIT_CODE_SUCCESS,
    }),
  });

  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual([
    "alice/high-score",
    "alice/older-update-newer-push",
    "alice/newer-update-older-push",
  ]);
});

test("sorts candidates with null or invalid pushedAt as oldest equal-score ties", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "alice"], io.writers, {
    ...createFakeCliDependencies(client),
    scanInputs: async () => ({
      candidates: [
        candidateForCli("alice/null-push", 10, "2026-06-01T10:00:00Z", { pushedAt: null }),
        candidateForCli("alice/valid-push", 10, "2026-01-01T10:00:00Z", { pushedAt: "2026-05-01T10:00:00Z" }),
        candidateForCli("alice/invalid-push", 10, "2026-06-02T10:00:00Z", { pushedAt: "not-a-date" }),
      ],
      warnings: [],
      partialFailure: false,
      exitCode: EXIT_CODE_SUCCESS,
    }),
  });

  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/valid-push", "alice/null-push", "alice/invalid-push"]);
});

test("fork candidates are included by default", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "alice"], io.writers, {
    ...createFakeCliDependencies(client),
    scanInputs: async () => ({
      candidates: [
        candidateForCli("alice/non-fork", 10, "2026-05-01T10:00:00Z"),
        candidateForCli("alice/fork", 9, "2026-05-02T10:00:00Z", { isFork: true }),
      ],
      warnings: [],
      partialFailure: false,
      exitCode: EXIT_CODE_SUCCESS,
    }),
  });

  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/non-fork", "alice/fork"]);
});

test("--ignore-forks omits fork candidates from emitted output", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "--ignore-forks", "alice"], io.writers, {
    ...createFakeCliDependencies(client),
    scanInputs: async () => ({
      candidates: [
        candidateForCli("alice/non-fork", 10, "2026-05-01T10:00:00Z"),
        candidateForCli("alice/fork", 9, "2026-05-02T10:00:00Z", { isFork: true }),
      ],
      warnings: [],
      partialFailure: false,
      exitCode: EXIT_CODE_SUCCESS,
    }),
  });

  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/non-fork"]);
});

test("--ignore-organizations omits organization-owned candidates from metadata scans", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["dotfiles", "--ignore-organizations", "alice"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/dotfiles", "alice/terminal-setup"]);
});

test("--ignore-organizations also filters code-search candidates", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "path:**/.claude/settings.json", "--ignore-organizations"], io.writers, {
    ...createFakeCliDependencies(client),
    scanCodeSearch: async () => ({
      candidates: [
        candidateForCli("alice/user-owned", 0, "2026-05-01T10:00:00Z", { ownerType: "User" }),
        candidateForCli("acme/org-owned", 0, "2026-05-02T10:00:00Z", { ownerType: "Organization" }),
      ],
      warnings: [],
      partialFailure: false,
      exitCode: EXIT_CODE_SUCCESS,
    }),
  });
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/user-owned"]);
});

test("--ignore-organizations rejects stale repository cache entries that predate owner type metadata", async () => {
  const cacheDir = await createTempCliCacheDir("octosift-stale-owner-type-test-");
  const cache = new FileCache({ baseDir: cacheDir });
  const staleRepository = { ...cloneRepo(GITHUB_FIXTURE_REPOS[2]), owner: "shared" };
  delete staleRepository.ownerType;
  await cache.write(
    "repository:repository-v1:rest-token:test-token:sha256:stable:shared/shared-dotfiles:default",
    staleRepository,
    60,
  );

  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(
    ["--code-search", "org-filter", "--sort", "owner-followers", "--ignore-organizations"],
    io.writers,
    createFakeCliDependencies(client, { cacheDir }),
  );
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output).toEqual([]);
});

test("code search mode emits repository JSON with score zero sorted by pushedAt", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-pages", "2", "--verbose"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/dotfiles", "bob/config"]);
  expect(output.every((candidate) => candidate.score === 0)).toBe(true);
  expect(output[1].isFork).toBe(true);
  expect(output[0].pushedAt).toBe("2026-05-25T09:30:00Z");
  expect(Array.isArray(output[0].matchedSignals)).toBe(true);
  expect(output[0].matchedFiles).toEqual([
    {
      path: ".claude/settings.json",
      url: "https://github.com/alice/dotfiles/blob/main/.claude/settings.json",
      sha: "sha-alice-settings",
    },
  ]);
  expect(client.callOrder).toEqual(["searchCode:settings filename:settings.json path:.claude", "searchCode:settings filename:settings.json path:.claude"]);
  expect(io.stderr.join("\n")).toBe("");
});

test("code search mode supports CSV, limit, and ignore-forks without applying min score", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-limit", "1", "--format", "csv", "--ignore-forks"], io.writers, createFakeCliDependencies(client));

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(io.stdout[0].split("\n")[0]).toBe("url,fullName,description,stars,forks,language,isFork,isArchived,updatedAt,pushedAt,matchedFiles,score");
  expect(io.stdout.join("\n")).toContain("alice/dotfiles");
  expect(io.stdout.join("\n")).toContain("https://github.com/alice/dotfiles/blob/main/.claude/settings.json");
  expect(client.callOrder).toEqual(["searchCode:settings filename:settings.json path:.claude"]);
});

test("code search mode can resolve matched files against default branch", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-limit", "1", "--default-branch"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["alice/dotfiles"]);
  expect(output[0].matchedFiles).toEqual([
    {
      path: ".claude/settings.json",
      url: "https://github.com/alice/dotfiles/blob/HEAD/.claude/settings.json",
      sha: "sha-current-alice-settings",
    },
  ]);
  expect(client.callOrder).toEqual([
    "searchCode:settings filename:settings.json path:.claude",
    "resolveDefaultBranchFile:alice/dotfiles/.claude/settings.json",
  ]);
});

test("code search mode can sort candidates by matched file size", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-limit", "2", "--sort", "file-size"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["bob/config", "alice/dotfiles"]);
  expect(output[0].matchedFiles).toEqual([
    {
      path: ".claude/settings.json",
      url: "https://github.com/bob/config/blob/HEAD/.claude/settings.json",
      sha: "sha-current-shared-settings",
      size: 4096,
    },
  ]);
  expect(output[1].matchedFiles).toEqual([
    {
      path: ".claude/settings.json",
      url: "https://github.com/alice/dotfiles/blob/HEAD/.claude/settings.json",
      sha: "sha-current-alice-settings",
      size: 512,
    },
  ]);
  expect(client.callOrder).toEqual([
    "searchCode:settings filename:settings.json path:.claude",
    "resolveDefaultBranchFileMetadata:alice/dotfiles/.claude/settings.json",
    "resolveDefaultBranchFileMetadata:bob/config/.claude/settings.json",
  ]);
});

test("code search mode can sort candidates by repository stars", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-pages", "2", "--sort", "stars"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["bob/config", "alice/dotfiles"]);
  expect(output.map((candidate) => candidate.stars)).toEqual([90, 42]);
  expect(client.callOrder).toEqual([
    "searchCode:settings filename:settings.json path:.claude",
    "searchCode:settings filename:settings.json path:.claude",
    "getRepository:alice/dotfiles",
    "getRepository:bob/config",
    "getRepository:charlie/workstation",
  ]);
});

test("code search mode can sort by owner followers and emits the metric", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "settings path:**/.claude/settings.json", "--code-search-pages", "2", "--sort", "owner-followers"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as Record<string, unknown>[];

  expect(exitCode).toBe(EXIT_CODE_SUCCESS);
  expect(output.map((candidate) => candidate.fullName)).toEqual(["bob/config", "alice/dotfiles"]);
  expect(output.map((candidate) => candidate.ownerFollowers)).toEqual([120, 12]);
  expect(output.map((candidate) => candidate.stars)).toEqual([90, 42]);
  expect(Object.keys(output[0])).toEqual([
    "url",
    "fullName",
    "description",
    "stars",
    "ownerFollowers",
    "forks",
    "language",
    "isFork",
    "isArchived",
    "updatedAt",
    "pushedAt",
    "matchedFiles",
    "score",
  ]);
});

test("code search mode rejects unauthenticated REST before scanning and keeps stdout empty", async () => {
  const io = createCliIo();
  const warning: ScanWarning = { code: "partial-failure", message: "Using unauthenticated GitHub REST API; rate limits will be lower." };
  const client = new FakeGitHubClient();
  const exitCode = await runCli(["--code-search", "path:**/.claude/settings.json"], io.writers, createFakeCliDependencies(client, { kind: "rest-public", warnings: [warning] }));

  expect(exitCode).toBe(1);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("GitHub code search requires authentication");
  expect(io.stderr.join("\n").includes("unauthenticated GitHub REST API")).toBe(false);
  expect(client.callOrder).toEqual([]);
});

test("code search mode uses cache across CLI runs", async () => {
  const cacheDir = await createTempCliCacheDir();
  const firstIo = createCliIo();
  const firstClient = new FakeGitHubClient();
  const firstExit = await runCli(["--code-search", "settings path:**/.claude/settings.json"], firstIo.writers, createFakeCliDependencies(firstClient, { cacheDir }));

  const secondIo = createCliIo();
  const secondClient = new FakeGitHubClient();
  const secondExit = await runCli(["--code-search", "settings path:**/.claude/settings.json"], secondIo.writers, createFakeCliDependencies(secondClient, { cacheDir }));

  expect(firstExit).toBe(EXIT_CODE_SUCCESS);
  expect(secondExit).toBe(EXIT_CODE_SUCCESS);
  expect(firstClient.callOrder).toEqual(["searchCode:settings filename:settings.json path:.claude"]);
  expect(secondClient.callOrder).toEqual([]);
  expect(JSON.parse(secondIo.stdout.join("\n")).length).toBeGreaterThan(0);
});

test("expands --file and @path before normalizing scan inputs", async () => {
  const io = createCliIo();
  const tempDir = await mkdtemp(join(tmpdir(), "octosift-cli-input-test-"));
  const inputFile = join(tempDir, "inputs.txt");
  const moreFile = join(tempDir, "more.txt");
  await Bun.write(inputFile, ["# ignored", " alice ", "", "bob"].join("\n"));
  await Bun.write(moreFile, "https://github.com/charlie/workstation/issues\n");
  const seenValues: unknown[] = [];

  const exitCode = await runCli(["dotfiles", "--file", inputFile, `@${moreFile}`], io.writers, {
    normalizeInputs: async (values) => {
      seenValues.push(...values);
      return {
        inputs: [{ kind: "user", login: "alice", url: "https://github.com/alice" }],
        errors: [],
      };
    },
    createDefaultGitHubClient: async () => ({
      kind: "rest-token",
      cachePartition: { kind: "rest-token", credentialIdentity: "test-token:sha256:stable" },
      client: new FakeGitHubClient(),
      warnings: [],
    }),
    scanInputs: async () => emptyScanResult(0),
  });

  expect(exitCode).toBe(0);
  expect(seenValues).toEqual([
    { value: "alice", source: "--file" },
    { value: "bob", source: "--file" },
    { value: "https://github.com/charlie/workstation/issues", source: `@${moreFile}` },
  ]);
  expect(io.stdout.join("\n")).toBe("[]");
  expect(io.stderr.join("\n")).toBe("");
});

test("rejects invalid format and numeric flags with exit 1 and empty stdout", async () => {
  const invalidFormat = createCliIo();
  const invalidFormatExit = await runCli(["dotfiles", "--format", "xml", "alice"], invalidFormat.writers, createFakeCliDependencies(new FakeGitHubClient()));
  const invalidNumber = createCliIo();
  const invalidNumberExit = await runCli(["dotfiles", "--max-repos", "0", "alice"], invalidNumber.writers, createFakeCliDependencies(new FakeGitHubClient()));

  expect(invalidFormatExit).toBe(1);
  expect(invalidFormat.stdout.join("\n")).toBe("");
  expect(invalidFormat.stderr.join("\n")).toContain("--format must be one of: json, csv");
  expect(invalidNumberExit).toBe(1);
  expect(invalidNumber.stdout.join("\n")).toBe("");
  expect(invalidNumber.stderr.join("\n")).toContain("Invalid --max-repos value: 0");
});

test("normalizer errors exit 1 before selecting a GitHub client", async () => {
  const io = createCliIo();
  const exitCode = await runCli(["dotfiles", "bad/input/value"], io.writers, {
    normalizeInputs: async () => ({
      inputs: [],
      errors: [{ code: "invalid-input", input: "bad/input/value", message: "Invalid GitHub input: bad/input/value" }],
    }),
    createDefaultGitHubClient: async () => {
      throw new Error("GitHub should not be touched after input errors");
    },
  });

  expect(exitCode).toBe(1);
  expect(io.stdout.join("\n")).toBe("");
  expect(io.stderr.join("\n")).toContain("Invalid GitHub input: bad/input/value");
});

test("client selection warnings go to stderr while stdout stays valid JSON", async () => {
  const io = createCliIo();
  const warning: ScanWarning = { code: "partial-failure", message: "Using unauthenticated GitHub REST API; rate limits will be lower." };
  const exitCode = await runCli(["dotfiles", "alice"], io.writers, createFakeCliDependencies(new FakeGitHubClient(), { warnings: [warning] }));

  expect(exitCode).toBe(0);
  expect(Array.isArray(JSON.parse(io.stdout.join("\n")))).toBe(true);
  expect(io.stderr.join("\n")).toContain("unauthenticated GitHub REST API");
});

test("partial scanner warnings map to exit 2 with usable JSON", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  client.queueFailure("listUserRepos", "bob", createFakeGitHubApiError(403, "bob forbidden"));

  const exitCode = await runCli(["dotfiles", "alice", "bob"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as { fullName: string }[];

  expect(exitCode).toBe(EXIT_CODE_PARTIAL_FAILURE);
  expect(output.map((candidate) => candidate.fullName).join(",")).toContain("alice/dotfiles");
  expect(io.stderr.join("\n")).toContain("partial-failure: bob forbidden");
});

test("rate-limit scanner warnings map to exit 3 with valid partial JSON", async () => {
  const io = createCliIo();
  const client = new FakeGitHubClient();
  client.queueFailure("listUserRepos", "bob", createFakeGitHubApiError(429, "rate limited", 30));

  const exitCode = await runCli(["dotfiles", "alice", "bob", "charlie"], io.writers, createFakeCliDependencies(client));
  const output = JSON.parse(io.stdout.join("\n")) as { fullName: string }[];

  expect(exitCode).toBe(EXIT_CODE_RATE_LIMIT_EXHAUSTED);
  expect(output.map((candidate) => candidate.fullName).join(",")).toContain("alice/dotfiles");
  expect(client.callOrder.join(",")).toBe("listUserRepos:alice,listUserRepos:bob");
  expect(io.stderr.join("\n")).toContain("rate-limit: rate limited");
  expect(io.stderr.join("\n")).toContain("retry-after=30s");
});

function candidateForCli(fullName: string, score: number, updatedAt: string | null, overrides: Partial<SearchCandidate> = {}): SearchCandidate {
  const [owner = "alice", name = "repo"] = fullName.split("/");

  return {
    url: `https://github.com/${fullName}`,
    owner,
    name,
    fullName,
    description: null,
    topics: [],
    stars: 0,
    forks: 0,
    language: null,
    isFork: false,
    isArchived: false,
    updatedAt,
    pushedAt: updatedAt,
    matchedFiles: [],
    matchedSignals: [],
    score,
    sourceUser: [owner],
    sourceInput: [owner],
    ...overrides,
  };
}
