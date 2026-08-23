import type { OutputFormat } from "../output/format";
import type { CodeSearchSort, SearchIntent } from "../domain/types";

const DEFAULT_FORMAT: OutputFormat = "json";
const DEFAULT_MIN_SCORE = 3;
const DEFAULT_MAX_CONTRIBUTORS = 50;
const DEFAULT_CACHE_TTL_SECONDS = 72 * 60 * 60;

type ExclusiveFlag = "--help" | "--version" | "--clear-cache";
type PresenceFlag = "--no-cache" | "--verbose" | "--ignore-forks" | "--ignore-organizations" | "--default-branch";
type ScalarValueFlag = "--format" | "--min-score" | "--max-contributors" | "--max-repos" | "--cache-ttl" | "--config-dir" | "--code-search" | "--code-search-pages" | "--code-search-limit" | "--sort";
type ValueFlag = ScalarValueFlag | "--file";

export type CommandIntent =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "clear-cache" }
  | {
    kind: "scan";
    searchIntent: SearchIntent;
    inputArgs: string[];
    format: OutputFormat;
    minScore: number;
    maxContributors: number;
    maxRepos: number | undefined;
    useCache: boolean;
    cacheTtlSeconds: number;
    verbose: boolean;
    ignoreForks: boolean;
    ignoreOrganizations: boolean;
    configDir: string | undefined;
  }
  | {
    kind: "code-search";
    query: string;
    format: OutputFormat;
    pages: number;
    limit: number | undefined;
    useCache: boolean;
    cacheTtlSeconds: number;
    verbose: boolean;
    ignoreForks: boolean;
    ignoreOrganizations: boolean;
    defaultBranch: boolean;
    sort: CodeSearchSort;
  };

export type ParseCommandIntentResult = { intent: CommandIntent } | { errors: string[] };

export function parseCommandIntent(args: readonly string[]): ParseCommandIntentResult {
  if (args.length === 0) {
    return { intent: { kind: "help" } };
  }

  const inputArgs: string[] = [];
  const errors: string[] = [];
  const seenScalarFlags = new Set<ScalarValueFlag>();
  let exclusiveFlag: ExclusiveFlag | undefined;
  let multipleExclusiveErrorAdded = false;
  let exclusiveConflictAdded = false;
  let scanTokenSeen = false;
  let format: OutputFormat = DEFAULT_FORMAT;
  let minScore = DEFAULT_MIN_SCORE;
  let maxContributors = DEFAULT_MAX_CONTRIBUTORS;
  let maxRepos: number | undefined;
  let useCache = true;
  let cacheTtlSeconds = DEFAULT_CACHE_TTL_SECONDS;
  let verbose = false;
  let ignoreForks = false;
  let ignoreOrganizations = false;
  let defaultBranch = false;
  let codeSearchSort: CodeSearchSort = "pushed";
  let searchIntent: SearchIntent | undefined;
  let configDir: string | undefined;
  let codeSearchQuery: string | undefined;
  let codeSearchPages = 1;
  let codeSearchLimit: number | undefined;

  const markScanToken = () => {
    scanTokenSeen = true;
    if (exclusiveFlag !== undefined && !exclusiveConflictAdded) {
      errors.push(`${exclusiveFlag} cannot be combined with scan inputs or flags`);
      exclusiveConflictAdded = true;
    }
  };

  const registerExclusive = (flag: ExclusiveFlag) => {
    if (exclusiveFlag !== undefined && !multipleExclusiveErrorAdded) {
      errors.push("Only one exclusive command can be used: --help, --version, or --clear-cache");
      multipleExclusiveErrorAdded = true;
    }
    if (exclusiveFlag === undefined) {
      exclusiveFlag = flag;
    }
    if (scanTokenSeen && !exclusiveConflictAdded) {
      errors.push(`${exclusiveFlag} cannot be combined with scan inputs or flags`);
      exclusiveConflictAdded = true;
    }
  };

  const registerScalarFlag = (flag: ScalarValueFlag): boolean => {
    if (seenScalarFlags.has(flag)) {
      errors.push(`Duplicate ${flag}.`);
      return false;
    }
    seenScalarFlags.add(flag);
    return true;
  };

  for (let index = 0; index < args.length; index += 1) {
    const rawArg = args[index];
    const parsed = parseFlagToken(rawArg);

    if (parsed !== undefined && isExclusiveFlag(parsed.flag)) {
      if (parsed.hasEquals) {
        errors.push(`${parsed.flag} does not take a value.`);
        continue;
      }
      registerExclusive(parsed.flag);
      continue;
    }

    if (parsed !== undefined && isPresenceFlag(parsed.flag)) {
      if (parsed.hasEquals) {
        errors.push(`${parsed.flag} does not take a value.`);
        continue;
      }
      markScanToken();
      if (parsed.flag === "--no-cache") {
        useCache = false;
      }
      if (parsed.flag === "--verbose") {
        verbose = true;
      }
      if (parsed.flag === "--ignore-forks") {
        ignoreForks = true;
      }
      if (parsed.flag === "--ignore-organizations") {
        ignoreOrganizations = true;
      }
      if (parsed.flag === "--default-branch") {
        defaultBranch = true;
      }
      continue;
    }

    if (parsed !== undefined && isValueFlag(parsed.flag)) {
      markScanToken();
      const valueResult = readValue(args, index, parsed.flag, parsed.value, parsed.hasEquals, errors);
      if (!parsed.hasEquals && valueResult !== undefined) {
        index += 1;
      }
      if (valueResult === undefined) {
        continue;
      }

      if (parsed.flag === "--file") {
        inputArgs.push("--file", valueResult);
        continue;
      }

      const firstOccurrence = registerScalarFlag(parsed.flag);
      switch (parsed.flag) {
        case "--format": {
          const parsedFormat = parseFormat(valueResult, errors);
          if (firstOccurrence && parsedFormat !== undefined) {
            format = parsedFormat;
          }
          break;
        }
        case "--min-score": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: true, integer: false });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            minScore = parsedNumber;
          }
          break;
        }
        case "--max-contributors": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: false, integer: true });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            maxContributors = parsedNumber;
          }
          break;
        }
        case "--max-repos": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: false, integer: true });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            maxRepos = parsedNumber;
          }
          break;
        }
        case "--cache-ttl": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: true, integer: true });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            cacheTtlSeconds = parsedNumber;
          }
          break;
        }
        case "--config-dir": {
          if (firstOccurrence) {
            configDir = valueResult;
          }
          break;
        }
        case "--code-search": {
          const query = parseCodeSearchQuery(valueResult, errors);
          if (firstOccurrence && query !== undefined) {
            codeSearchQuery = query;
          }
          break;
        }
        case "--code-search-pages": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: false, integer: true });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            codeSearchPages = parsedNumber;
          }
          break;
        }
        case "--code-search-limit": {
          const parsedNumber = parseNumberFlag(valueResult, parsed.flag, { allowZero: false, integer: true });
          if (typeof parsedNumber === "string") {
            errors.push(parsedNumber);
          } else if (firstOccurrence) {
            codeSearchLimit = parsedNumber;
          }
          break;
        }
        case "--sort": {
          const parsedSort = parseCodeSearchSort(valueResult, errors);
          if (firstOccurrence && parsedSort !== undefined) {
            codeSearchSort = parsedSort;
          }
          break;
        }
      }
      continue;
    }

    if (rawArg.startsWith("-")) {
      errors.push(`Unknown option: ${rawArg}`);
      continue;
    }

    markScanToken();
    if (searchIntent === undefined && inputArgs.length === 0) {
      searchIntent = rawArg;
      continue;
    }

    inputArgs.push(rawArg);
  }

  if (errors.length > 0) {
    return { errors };
  }

  if (exclusiveFlag !== undefined) {
    return { intent: exclusiveIntentFor(exclusiveFlag) };
  }

  if (codeSearchQuery !== undefined) {
    const codeSearchErrors = validateCodeSearchMode(inputArgs, searchIntent, seenScalarFlags);
    if (codeSearchErrors.length > 0) {
      return { errors: codeSearchErrors };
    }

    return { intent: { kind: "code-search", query: codeSearchQuery, format, pages: codeSearchPages, limit: codeSearchLimit, useCache, cacheTtlSeconds, verbose, ignoreForks, ignoreOrganizations, defaultBranch, sort: codeSearchSort } };
  }

  const scanModeErrors = validateScanMode(seenScalarFlags, defaultBranch);
  if (scanModeErrors.length > 0) {
    return { errors: scanModeErrors };
  }

  if (searchIntent === undefined) {
    return { errors: ["Search intent is required."] };
  }

  return { intent: { kind: "scan", searchIntent, inputArgs, format, minScore, maxContributors, maxRepos, useCache, cacheTtlSeconds, verbose, ignoreForks, ignoreOrganizations, configDir } };
}

function parseFlagToken(arg: string): { flag: string; value: string | undefined; hasEquals: boolean } | undefined {
  if (!arg.startsWith("--")) {
    return undefined;
  }

  const equalsIndex = arg.indexOf("=");
  if (equalsIndex === -1) {
    return { flag: arg, value: undefined, hasEquals: false };
  }

  return { flag: arg.slice(0, equalsIndex), value: arg.slice(equalsIndex + 1), hasEquals: true };
}

function isExclusiveFlag(flag: string): flag is ExclusiveFlag {
  return flag === "--help" || flag === "--version" || flag === "--clear-cache";
}

function isPresenceFlag(flag: string): flag is PresenceFlag {
  return flag === "--no-cache" || flag === "--verbose" || flag === "--ignore-forks" || flag === "--ignore-organizations" || flag === "--default-branch";
}

function isValueFlag(flag: string): flag is ValueFlag {
  return flag === "--format"
    || flag === "--file"
    || flag === "--min-score"
    || flag === "--max-contributors"
    || flag === "--max-repos"
    || flag === "--cache-ttl"
    || flag === "--config-dir"
    || flag === "--code-search"
    || flag === "--code-search-pages"
    || flag === "--code-search-limit"
    || flag === "--sort";
}

function readValue(
  args: readonly string[],
  index: number,
  flag: ValueFlag,
  equalsValue: string | undefined,
  hasEquals: boolean,
  errors: string[],
): string | undefined {
  if (hasEquals) {
    if (equalsValue === undefined || equalsValue.trim().length === 0) {
      errors.push(`Missing value for ${flag}.`);
      return undefined;
    }
    return equalsValue;
  }

  const value = args[index + 1];
  if (value === undefined || value.trim().length === 0 || value.startsWith("--")) {
    errors.push(`Missing value for ${flag}.`);
    return undefined;
  }

  return value;
}

function parseFormat(value: string, errors: string[]): OutputFormat | undefined {
  if (value === "json" || value === "csv") {
    return value;
  }

  errors.push("--format must be one of: json, csv");
  return undefined;
}

function parseCodeSearchSort(value: string, errors: string[]): CodeSearchSort | undefined {
  if (value === "pushed" || value === "file-size" || value === "stars" || value === "owner-followers") {
    return value;
  }

  errors.push("--sort must be one of: pushed, file-size, stars, owner-followers");
  return undefined;
}

function parseNumberFlag(value: string, flag: ScalarValueFlag, options: { allowZero: boolean; integer: boolean }): number | string {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || (options.integer && !Number.isInteger(parsed)) || parsed < 0 || (!options.allowZero && parsed === 0)) {
    const lowerBound = options.allowZero ? "0 or greater" : "1 or greater";
    const kind = options.integer ? "integer" : "number";
    return `Invalid ${flag} value: ${value}. Expected a finite ${kind} ${lowerBound}.`;
  }

  return parsed;
}

function parseCodeSearchQuery(value: string, errors: string[]): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    errors.push("--code-search query must not be empty.");
    return undefined;
  }

  const parsedUrl = parseUrl(trimmed);
  if (parsedUrl === undefined) {
    return trimmed;
  }

  const fromUrl = queryFromGitHubCodeSearchUrl(parsedUrl);
  if (fromUrl === undefined) {
    errors.push("--code-search URL must be a GitHub code search URL with a non-empty q parameter.");
  }

  return fromUrl;
}

function parseUrl(value: string): URL | undefined {
  if (!value.includes("://")) {
    return undefined;
  }

  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function queryFromGitHubCodeSearchUrl(url: URL): string | undefined {
  if (url.hostname !== "github.com" || url.pathname !== "/search" || url.searchParams.get("type") !== "code") {
    return undefined;
  }

  const query = url.searchParams.get("q")?.trim();
  return query === undefined || query.length === 0 ? undefined : query;
}

function validateCodeSearchMode(
  inputArgs: readonly string[],
  searchIntent: SearchIntent | undefined,
  seenScalarFlags: ReadonlySet<ScalarValueFlag>,
): string[] {
  const errors: string[] = [];

  if (searchIntent !== undefined || inputArgs.length > 0) {
    errors.push("--code-search cannot be combined with scan positional inputs.");
  }
  if (inputArgs.includes("--file")) {
    errors.push("--code-search cannot be combined with --file.");
  }
  if (seenScalarFlags.has("--min-score")) {
    errors.push("--code-search cannot be combined with --min-score.");
  }
  if (seenScalarFlags.has("--max-contributors")) {
    errors.push("--code-search cannot be combined with --max-contributors.");
  }
  if (seenScalarFlags.has("--max-repos")) {
    errors.push("--code-search cannot be combined with --max-repos.");
  }
  if (seenScalarFlags.has("--config-dir")) {
    errors.push("--code-search cannot be combined with --config-dir.");
  }

  return errors;
}

function validateScanMode(seenScalarFlags: ReadonlySet<ScalarValueFlag>, defaultBranch: boolean): string[] {
  const errors: string[] = [];

  if (seenScalarFlags.has("--code-search-pages")) {
    errors.push("--code-search-pages requires --code-search.");
  }
  if (seenScalarFlags.has("--code-search-limit")) {
    errors.push("--code-search-limit requires --code-search.");
  }
  if (defaultBranch) {
    errors.push("--default-branch requires --code-search.");
  }
  if (seenScalarFlags.has("--sort")) {
    errors.push("--sort requires --code-search.");
  }

  return errors;
}

function exclusiveIntentFor(flag: ExclusiveFlag): CommandIntent {
  switch (flag) {
    case "--help":
      return { kind: "help" };
    case "--version":
      return { kind: "version" };
    case "--clear-cache":
      return { kind: "clear-cache" };
  }
}
