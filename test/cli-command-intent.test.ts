import { expect, test } from "bun:test";

import { parseCommandIntent } from "../src/cli/command-intent";

test("classifies empty args and exclusive commands", () => {
  expect(parseCommandIntent([])).toEqual({ intent: { kind: "help" } });
  expect(parseCommandIntent(["--help"])).toEqual({ intent: { kind: "help" } });
  expect(parseCommandIntent(["--version"])).toEqual({ intent: { kind: "version" } });
  expect(parseCommandIntent(["--clear-cache"])).toEqual({ intent: { kind: "clear-cache" } });
});

test("builds complete scan intent with defaults", () => {
  expect(expectIntent(["dotfiles", "--format", "csv"])).toEqual({
    kind: "scan",
    searchIntent: "dotfiles",
    inputArgs: [],
    format: "csv",
    minScore: 3,
    maxContributors: 50,
    maxRepos: undefined,
    useCache: true,
    cacheTtlSeconds: 259200,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    configDir: undefined,
  });
});

test("accepts arbitrary first positional token as the search intent", () => {
  expect(expectIntent(["homebrew", "alice"])).toMatchObject({
    kind: "scan",
    searchIntent: "homebrew",
    inputArgs: ["alice"],
  });

  expect(expectIntent(["--format", "csv", "homebrew", "alice"])).toMatchObject({
    kind: "scan",
    searchIntent: "homebrew",
    inputArgs: ["alice"],
  });
});

test("accepts skills search intent as scan command", () => {
  expect(expectIntent(["skills", "alice"])).toEqual({
    kind: "scan",
    searchIntent: "skills",
    inputArgs: ["alice"],
    format: "json",
    minScore: 3,
    maxContributors: 50,
    maxRepos: undefined,
    useCache: true,
    cacheTtlSeconds: 259200,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    configDir: undefined,
  });
});

test("supports config-dir as a scalar value flag", () => {
  expect(expectIntent(["homebrew", "--config-dir", "custom-config", "alice"])).toMatchObject({
    kind: "scan",
    searchIntent: "homebrew",
    inputArgs: ["alice"],
    configDir: "custom-config",
  });
});

test("supports equals-form value flags and canonicalizes file inputs", () => {
  expect(expectIntent([
    "dotfiles",
    "--format=csv",
    "--min-score=2.5",
    "--max-contributors",
    "25",
    "--max-repos=10",
    "--cache-ttl=60",
    "--no-cache",
    "--file=inputs.txt",
    "@more.txt",
    "alice",
  ])).toEqual({
    kind: "scan",
    searchIntent: "dotfiles",
    inputArgs: ["--file", "inputs.txt", "@more.txt", "alice"],
    format: "csv",
    minScore: 2.5,
    maxContributors: 25,
    maxRepos: 10,
    useCache: false,
    cacheTtlSeconds: 60,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    configDir: undefined,
  });
});

test("allows repeated file inputs and repeated no-cache", () => {
  const intent = expectIntent(["dotfiles", "--file", "one.txt", "--file=two.txt", "--no-cache", "--no-cache", "alice"]);

  expect(intent).toEqual({
    kind: "scan",
    searchIntent: "dotfiles",
    inputArgs: ["--file", "one.txt", "--file", "two.txt", "alice"],
    format: "json",
    minScore: 3,
    maxContributors: 50,
    maxRepos: undefined,
    useCache: false,
    cacheTtlSeconds: 259200,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    configDir: undefined,
  });
});

test("supports verbose as a presence-only scan flag", () => {
  const intent = expectIntent(["dotfiles", "--verbose", "alice"]);

  expect(intent.kind).toBe("scan");
  if (intent.kind === "scan") {
    expect(intent.verbose).toBe(true);
    expect(intent.inputArgs).toEqual(["alice"]);
  }
});

test("supports ignore-forks as a presence-only scan flag", () => {
  const intent = expectIntent(["dotfiles", "--ignore-forks", "alice"]);

  expect(intent.kind).toBe("scan");
  if (intent.kind === "scan") {
    expect(intent.ignoreForks).toBe(true);
    expect(intent.inputArgs).toEqual(["alice"]);
  }
});

test("supports ignore-organizations in scan and code-search modes", () => {
  expect(expectIntent(["dotfiles", "--ignore-organizations", "alice"])).toMatchObject({
    kind: "scan",
    ignoreOrganizations: true,
  });
  expect(expectIntent(["--code-search", "path:**/.claude/settings.json", "--ignore-organizations"])).toMatchObject({
    kind: "code-search",
    ignoreOrganizations: true,
  });
});

test("builds code search intent from raw query with defaults and accepted output flags", () => {
  expect(expectIntent(["--code-search", "path:**/.claude/settings.json", "--format", "csv", "--verbose", "--ignore-forks", "--no-cache"])).toEqual({
    kind: "code-search",
    query: "path:**/.claude/settings.json",
    format: "csv",
    pages: 1,
    limit: undefined,
    useCache: false,
    cacheTtlSeconds: 259200,
    verbose: true,
    ignoreForks: true,
    ignoreOrganizations: false,
    defaultBranch: false,
    sort: "pushed",
  });
});

test("builds code search intent from GitHub code search URL and numeric controls", () => {
  const intent = expectIntent(["--code-search", "https://github.com/search?q=path%3A**%2F.claude%2Fsettings.json+is%3Afork&type=code", "--code-search-pages=3", "--code-search-limit", "25", "--cache-ttl", "60"]);

  expect(intent).toEqual({
    kind: "code-search",
    query: "path:**/.claude/settings.json is:fork",
    format: "json",
    pages: 3,
    limit: 25,
    useCache: true,
    cacheTtlSeconds: 60,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    defaultBranch: false,
    sort: "pushed",
  });
});

test("builds code search intent with default branch resolution enabled", () => {
  const intent = expectIntent(["--code-search", "settings path:**/.claude/settings.json", "--default-branch"]);

  expect(intent).toEqual({
    kind: "code-search",
    query: "settings path:**/.claude/settings.json",
    format: "json",
    pages: 1,
    limit: undefined,
    useCache: true,
    cacheTtlSeconds: 259200,
    verbose: false,
    ignoreForks: false,
    ignoreOrganizations: false,
    defaultBranch: true,
    sort: "pushed",
  });
});

test("builds code search intent with supported sorting criteria", () => {
  expect(expectIntent(["--code-search", "settings path:**/.claude/settings.json", "--sort", "file-size"])).toMatchObject({
    kind: "code-search",
    query: "settings path:**/.claude/settings.json",
    sort: "file-size",
  });
  expect(expectIntent(["--code-search", "settings path:**/.claude/settings.json", "--sort=pushed"])).toMatchObject({
    kind: "code-search",
    sort: "pushed",
  });
  expect(expectIntent(["--code-search", "settings path:**/.claude/settings.json", "--sort", "stars"])).toMatchObject({
    kind: "code-search",
    sort: "stars",
  });
  expect(expectIntent(["--code-search", "settings path:**/.claude/settings.json", "--sort=owner-followers"])).toMatchObject({
    kind: "code-search",
    sort: "owner-followers",
  });
});

test("rejects invalid code search sort values", () => {
  expect(expectErrors(["--code-search", "settings path:**/.claude/settings.json", "--sort", "popularity"])).toEqual([
    "--sort must be one of: pushed, file-size, stars, owner-followers",
  ]);
});

test("rejects scan-only inputs and flags with code search", () => {
  expect(expectErrors(["dotfiles", "--code-search", "path:**/.claude/settings.json", "alice", "--file", "inputs.txt", "--min-score", "3", "--max-contributors", "50", "--max-repos", "10", "--config-dir", "config"])).toEqual([
    "--code-search cannot be combined with scan positional inputs.",
    "--code-search cannot be combined with --file.",
    "--code-search cannot be combined with --min-score.",
    "--code-search cannot be combined with --max-contributors.",
    "--code-search cannot be combined with --max-repos.",
    "--code-search cannot be combined with --config-dir.",
  ]);
});

test("rejects invalid code search page and limit values", () => {
  expect(expectErrors(["--code-search", "path:**/.claude/settings.json", "--code-search-pages", "0", "--code-search-limit=1.5"])).toEqual([
    "Invalid --code-search-pages value: 0. Expected a finite integer 1 or greater.",
    "Invalid --code-search-limit value: 1.5. Expected a finite integer 1 or greater.",
  ]);
});

test("rejects code search controls without code search mode", () => {
  expect(expectErrors(["dotfiles", "--code-search-pages", "3", "alice"])).toEqual([
    "--code-search-pages requires --code-search.",
  ]);
  expect(expectErrors(["dotfiles", "--code-search-limit=25", "alice"])).toEqual([
    "--code-search-limit requires --code-search.",
  ]);
  expect(expectErrors(["dotfiles", "--code-search-pages", "3", "--code-search-limit", "25", "alice"])).toEqual([
    "--code-search-pages requires --code-search.",
    "--code-search-limit requires --code-search.",
  ]);
  expect(expectErrors(["dotfiles", "--default-branch", "alice"])).toEqual([
    "--default-branch requires --code-search.",
  ]);
  expect(expectErrors(["dotfiles", "--sort", "file-size", "alice"])).toEqual([
    "--sort requires --code-search.",
  ]);
});

test("rejects unsupported URL values for code search", () => {
  expect(expectErrors(["--code-search", "https://github.com/search?q=dotfiles&type=repositories"])).toEqual([
    "--code-search URL must be a GitHub code search URL with a non-empty q parameter.",
  ]);
  expect(expectErrors(["--code-search", "https://github.com/search?type=code"])).toEqual([
    "--code-search URL must be a GitHub code search URL with a non-empty q parameter.",
  ]);
});

test("rejects short flags, option terminator, and unknown long flags", () => {
  expect(expectErrors(["-h", "--", "--unknown"])).toEqual([
    "Unknown option: -h",
    "Unknown option: --",
    "Unknown option: --unknown",
  ]);
});

test("rejects equals values for presence-only flags while keeping following tokens as inputs", () => {
  expect(expectErrors(["--help=true", "--version=false", "--clear-cache=1", "--no-cache=false", "--verbose=false", "--ignore-forks=false", "--ignore-organizations=false", "--default-branch=true"])).toEqual([
    "--help does not take a value.",
    "--version does not take a value.",
    "--clear-cache does not take a value.",
    "--no-cache does not take a value.",
    "--verbose does not take a value.",
    "--ignore-forks does not take a value.",
    "--ignore-organizations does not take a value.",
    "--default-branch does not take a value.",
  ]);

  const intent = expectIntent(["dotfiles", "--no-cache", "alice"]);
  expect(intent.kind).toBe("scan");
  if (intent.kind === "scan") {
    expect(intent.inputArgs).toEqual(["alice"]);
    expect(intent.useCache).toBe(false);
  }
});

test("rejects exclusive commands mixed with scan flags or other exclusive commands", () => {
  expect(expectErrors(["--help", "dotfiles", "--format", "xml", "alice"])).toEqual([
    "--help cannot be combined with scan inputs or flags",
    "--format must be one of: json, csv",
  ]);
  expect(expectErrors(["--help", "--version"])).toEqual([
    "Only one exclusive command can be used: --help, --version, or --clear-cache",
  ]);
});

test("rejects duplicate scalar flags", () => {
  expect(expectErrors(["dotfiles", "--format", "json", "--format", "csv", "alice"])).toEqual(["Duplicate --format."]);
});

test("rejects missing and invalid values in argument order", () => {
  expect(expectErrors(["--format=", "--file=", "--max-repos", "0", "--cache-ttl", "1.5"])).toEqual([
    "Missing value for --format.",
    "Missing value for --file.",
    "Invalid --max-repos value: 0. Expected a finite integer 1 or greater.",
    "Invalid --cache-ttl value: 1.5. Expected a finite integer 0 or greater.",
  ]);
});

function expectIntent(args: readonly string[]): Exclude<ReturnType<typeof parseCommandIntent>, { errors: string[] }>["intent"] {
  const result = parseCommandIntent(args);

  if ("errors" in result) {
    throw new Error(`Expected command intent, got errors: ${result.errors.join(" | ")}`);
  }

  return result.intent;
}

function expectErrors(args: readonly string[]): string[] {
  const result = parseCommandIntent(args);

  if ("intent" in result) {
    throw new Error(`Expected parse errors, got intent: ${JSON.stringify(result.intent)}`);
  }

  return result.errors;
}
