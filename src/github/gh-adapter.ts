import type { CodeSearchResult, Contributor, GitHubOwnerProfile, RepoMetadata } from "../domain/types";
import { GitHubClientError, type GitHubClient, type GitHubCodeSearchOptions, type GitHubFileMetadata, type GitHubListOptions, type GitHubSizedFileMetadata } from "./client";
import { mapGitHubCodeSearchResult, mapGitHubContributor, mapGitHubOwnerProfile, mapGitHubRepo } from "./response-mapping";

export interface GhCommand {
  command: string;
  args: readonly string[];
  env: Record<string, string>;
}

export interface GhCommandResult {
  stdout: string;
  stderr?: string;
  status?: number;
}

export type GhCommandRunner = (command: GhCommand) => Promise<GhCommandResult>;

export interface GhGitHubClientOptions {
  run: GhCommandRunner;
  env?: Record<string, string | undefined>;
}

type GitHubRepoResponse = Parameters<typeof mapGitHubRepo>[0];
type GitHubContributorResponse = Parameters<typeof mapGitHubContributor>[0];
type GitHubOwnerProfileResponse = Parameters<typeof mapGitHubOwnerProfile>[0];
type GitHubCodeSearchResponse = Parameters<typeof mapGitHubCodeSearchResult>[0];

interface GitHubContentsFileResponse {
  path: string;
  sha: string;
  size: number;
}

export class GhGitHubClient implements GitHubClient {
  private readonly run: GhCommandRunner;
  private readonly env: Record<string, string | undefined>;

  constructor(options: GhGitHubClientOptions) {
    this.run = options.run;
    this.env = options.env ?? {};
  }

  async getOwnerProfile(username: string): Promise<GitHubOwnerProfile> {
    const endpoint = `/users/${encodeSafeSegment(username, "/users")}`;
    const result = await this.callSingleApi(endpoint);
    return mapGitHubOwnerProfile(parseOwnerProfileResponse(result.stdout, endpoint));
  }

  async getRepository(owner: string, repo: string): Promise<RepoMetadata> {
    const ownerEndpoint = `/repos/${encodeSafeSegment(owner, "/repos")}`;
    const endpoint = `${ownerEndpoint}/${encodeSafeSegment(repo, ownerEndpoint)}`;
    const result = await this.callSingleApi(endpoint);
    return mapGitHubRepo(parseJsonObject<GitHubRepoResponse>(result.stdout, endpoint));
  }

  async listUserRepos(username: string, options: GitHubListOptions = {}): Promise<readonly RepoMetadata[]> {
    const endpoint = `/users/${username}/repos`;
    const result = await this.callApi(endpoint, options.perPage);
    return parseJsonArray<GitHubRepoResponse>(result.stdout, endpoint).map(mapGitHubRepo);
  }

  async listRepoContributors(owner: string, repo: string, options: GitHubListOptions = {}): Promise<readonly Contributor[]> {
    const endpoint = `/repos/${owner}/${repo}/contributors`;
    const result = await this.callApi(endpoint, options.perPage);
    return parseJsonArray<GitHubContributorResponse>(result.stdout, endpoint).map(mapGitHubContributor);
  }

  async searchCode(query: string, options: GitHubCodeSearchOptions = {}): Promise<CodeSearchResult> {
    const endpoint = "/search/code";
    const result = await this.callCodeSearchApi(endpoint, query, options);
    return mapGitHubCodeSearchResult(parseCodeSearchResponse(result.stdout, endpoint));
  }

  async resolveDefaultBranchFile(owner: string, repo: string, path: string): Promise<GitHubFileMetadata | undefined> {
    const endpoint = buildContentsEndpoint(owner, repo, path);
    const result = await this.callContentsHeadApi(endpoint);
    return result === undefined ? undefined : defaultBranchFileFromHeaders(path, result.stdout, endpoint);
  }

  async resolveDefaultBranchFileMetadata(owner: string, repo: string, path: string): Promise<GitHubSizedFileMetadata | undefined> {
    const endpoint = buildContentsEndpoint(owner, repo, path);
    const result = await this.callContentsMetadataApi(endpoint);
    return result === undefined ? undefined : defaultBranchFileMetadataFromJson(result.stdout, endpoint);
  }

  private async callApi(endpoint: string, perPage = 100): Promise<GhCommandResult> {
    try {
      const result = await this.run({
        command: "gh",
        args: ["api", endpoint, "--method", "GET", "-F", `per_page=${perPage}`, "--paginate"],
        env: {
          ...definedEnv(this.env),
          GH_PROMPT_DISABLED: "1",
        },
      });

      if (result.status !== undefined && result.status !== 0) {
        throw mapGhApiFailure({ endpoint, stdout: result.stdout, stderr: result.stderr, status: result.status });
      }

      return result;
    } catch (error) {
      if (error instanceof GitHubClientError) {
        throw error;
      }

      throw mapGhApiFailure({ endpoint, error });
    }
  }

  private async callSingleApi(endpoint: string): Promise<GhCommandResult> {
    try {
      const result = await this.run({
        command: "gh",
        args: ["api", endpoint, "--method", "GET"],
        env: {
          ...definedEnv(this.env),
          GH_PROMPT_DISABLED: "1",
        },
      });

      if (result.status !== undefined && result.status !== 0) {
        throw mapGhApiFailure({ endpoint, stdout: result.stdout, stderr: result.stderr, status: result.status });
      }

      return result;
    } catch (error) {
      if (error instanceof GitHubClientError) {
        throw error;
      }

      throw mapGhApiFailure({ endpoint, error });
    }
  }

  private async callCodeSearchApi(endpoint: string, query: string, options: GitHubCodeSearchOptions): Promise<GhCommandResult> {
    try {
      const result = await this.run({
        command: "gh",
        args: ["api", endpoint, "--method", "GET", "-f", `q=${query}`, "-F", `per_page=${options.perPage ?? 100}`, "-F", `page=${options.page ?? 1}`],
        env: {
          ...definedEnv(this.env),
          GH_PROMPT_DISABLED: "1",
        },
      });

      if (result.status !== undefined && result.status !== 0) {
        throw mapGhApiFailure({ endpoint, stdout: result.stdout, stderr: result.stderr, status: result.status });
      }

      return result;
    } catch (error) {
      if (error instanceof GitHubClientError) {
        throw error;
      }

      throw mapGhApiFailure({ endpoint, error });
    }
  }

  private async callContentsHeadApi(endpoint: string): Promise<GhCommandResult | undefined> {
    try {
      const result = await this.run({
        command: "gh",
        args: ["api", endpoint, "--method", "HEAD", "--include"],
        env: {
          ...definedEnv(this.env),
          GH_PROMPT_DISABLED: "1",
        },
      });

      if (result.status !== undefined && result.status !== 0) {
        if (parseHttpStatus([result.stderr, result.stdout].filter((part) => part !== undefined && part.length > 0).join("\n")) === 404) {
          return undefined;
        }
        throw mapGhApiFailure({ endpoint, stdout: result.stdout, stderr: result.stderr, status: result.status });
      }

      return result;
    } catch (error) {
      if (error instanceof GitHubClientError) {
        throw error;
      }

      throw mapGhApiFailure({ endpoint, error });
    }
  }

  private async callContentsMetadataApi(endpoint: string): Promise<GhCommandResult | undefined> {
    try {
      const result = await this.run({
        command: "gh",
        args: ["api", endpoint, "--method", "GET", "-H", "Accept: application/vnd.github.object+json", "--jq", "{path:.path,sha:.sha,size:.size}"],
        env: {
          ...definedEnv(this.env),
          GH_PROMPT_DISABLED: "1",
        },
      });

      if (result.status !== undefined && result.status !== 0) {
        if (parseHttpStatus([result.stderr, result.stdout].filter((part) => part !== undefined && part.length > 0).join("\n")) === 404) {
          return undefined;
        }
        throw mapGhApiFailure({ endpoint, stdout: result.stdout, stderr: result.stderr, status: result.status });
      }

      return result;
    } catch (error) {
      if (error instanceof GitHubClientError) {
        throw error;
      }

      throw mapGhApiFailure({ endpoint, error });
    }
  }
}

function buildContentsEndpoint(owner: string, repo: string, path: string): string {
  const ownerEndpoint = `/repos/${encodeSafeSegment(owner, "/repos")}`;
  const repoEndpoint = `${ownerEndpoint}/${encodeSafeSegment(repo, ownerEndpoint)}`;
  const contentsEndpoint = `${repoEndpoint}/contents`;
  return `${contentsEndpoint}/${encodePath(path, contentsEndpoint)}`;
}

function encodePath(path: string, endpoint: string): string {
  return path.split("/").map((segment) => encodeSafeSegment(segment, endpoint)).join("/");
}

function encodeSafeSegment(segment: string, endpoint: string): string {
  if (segment.length === 0 || segment === "." || segment === "..") {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `Refusing unsafe GitHub contents path segment for ${endpoint}` });
  }

  return encodeURIComponent(segment);
}

interface GhApiFailureContext {
  endpoint: string;
  stdout?: string;
  stderr?: string;
  status?: number;
  error?: unknown;
}

function mapGhApiFailure(context: GhApiFailureContext): GitHubClientError {
  const text = [context.stderr, context.stdout, errorMessage(context.error)].filter((part) => part !== undefined && part.length > 0).join("\n");
  const parsedHttpStatus = parseHttpStatus(text);
  const status = parsedHttpStatus ?? (context.status === 403 || context.status === 429 ? context.status : undefined);
  const retryAfterSeconds = parseRetryAfterSeconds(text);

  if (isGhRateLimitFailure(text, status, retryAfterSeconds)) {
    return new GitHubClientError({
      kind: "rate-limit",
      endpoint: context.endpoint,
      status,
      retryAfterSeconds,
      message: ghFailureMessage(text, context.endpoint, status),
      cause: context.error,
    });
  }

  return new GitHubClientError({
    kind: status === 403 ? "forbidden" : "partial",
    endpoint: context.endpoint,
    status,
    message: ghFailureMessage(text, context.endpoint, status),
    cause: context.error,
  });
}

function errorMessage(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : undefined;
}

function parseHttpStatus(text: string): number | undefined {
  const match = /(?:HTTP|status)\D+(\d{3})\b/i.exec(text);
  if (match === null) {
    return undefined;
  }

  return Number(match[1]);
}

function defaultBranchFileFromHeaders(path: string, headers: string, endpoint: string): GitHubFileMetadata {
  const sha = parseBlobShaEtag(headerValue(headers, "etag"));
  if (sha === undefined) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned default-branch file metadata without a blob SHA for ${endpoint}` });
  }

  return { path, sha };
}

function defaultBranchFileMetadataFromJson(stdout: string, endpoint: string): GitHubSizedFileMetadata {
  const parsed = parseJsonObject<Record<string, unknown>>(stdout, endpoint);
  if (!isContentsFileResponse(parsed)) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned invalid default-branch file metadata for ${endpoint}` });
  }

  return { path: parsed.path, sha: parsed.sha, size: parsed.size };
}

function isContentsFileResponse(value: unknown): value is GitHubContentsFileResponse {
  if (!isJsonObject(value)) {
    return false;
  }

  const size = value.size;
  return typeof value.path === "string"
    && value.path.length > 0
    && typeof value.sha === "string"
    && value.sha.length > 0
    && typeof size === "number"
    && Number.isInteger(size)
    && size >= 0;
}

function headerValue(headers: string, name: string): string | null {
  const lowerName = name.toLowerCase();
  for (const line of headers.split("\n")) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }
    if (line.slice(0, separatorIndex).trim().toLowerCase() === lowerName) {
      return line.slice(separatorIndex + 1).trim();
    }
  }

  return null;
}

function parseBlobShaEtag(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  const normalized = value.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  return /^[0-9a-f]{40}$/i.test(normalized) ? normalized : undefined;
}

function parseRetryAfterSeconds(text: string): number | undefined {
  const match = /retry-after\D+(\d+)/i.exec(text) ?? /retry after\D+(\d+)/i.exec(text);
  if (match === null) {
    return undefined;
  }

  return Number(match[1]);
}

function isGhRateLimitFailure(text: string, status: number | undefined, retryAfterSeconds: number | undefined): boolean {
  const normalized = text.toLowerCase();
  return status === 429 || retryAfterSeconds !== undefined || normalized.includes("rate limit") || normalized.includes("rate-limit");
}

function ghFailureMessage(text: string, endpoint: string, status: number | undefined): string {
  const firstLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (firstLine !== undefined) {
    return firstLine;
  }

  if (status !== undefined) {
    return `gh api request failed for ${endpoint} with status ${status}`;
  }

  return `gh api request failed for ${endpoint}`;
}

function definedEnv(env: Record<string, string | undefined>): Record<string, string> {
  const next: Record<string, string> = {};

  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }

  return next;
}

function parseJsonArray<T>(stdout: string, endpoint: string): T[] {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (Array.isArray(parsed)) {
      return parsed as T[];
    }
  } catch {
    return parseConcatenatedJsonArrays<T>(stdout, endpoint);
  }

  throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned a non-array response for ${endpoint}` });
}

function parseJsonObject<T>(stdout: string, endpoint: string): T {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned invalid JSON for ${endpoint}` });
  }

  throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned a non-object response for ${endpoint}` });
}

function parseCodeSearchResponse(stdout: string, endpoint: string): GitHubCodeSearchResponse {
  const parsed = parseJsonObject<Record<string, unknown>>(stdout, endpoint);

  if (!isCodeSearchResponse(parsed)) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned an invalid code-search response for ${endpoint}` });
  }

  return parsed;
}

function parseOwnerProfileResponse(stdout: string, endpoint: string): GitHubOwnerProfileResponse {
  const parsed = parseJsonObject<Record<string, unknown>>(stdout, endpoint);

  if (!isOwnerProfileResponse(parsed)) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned an invalid owner profile response for ${endpoint}` });
  }

  return parsed;
}

function isOwnerProfileResponse(value: unknown): value is GitHubOwnerProfileResponse {
  return isJsonObject(value)
    && typeof value.login === "string"
    && value.login.length > 0
    && typeof value.followers === "number"
    && Number.isInteger(value.followers)
    && value.followers >= 0;
}

function isCodeSearchResponse(value: unknown): value is GitHubCodeSearchResponse {
  return isJsonObject(value)
    && typeof value.total_count === "number"
    && typeof value.incomplete_results === "boolean"
    && Array.isArray(value.items);
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConcatenatedJsonArrays<T>(stdout: string, endpoint: string): T[] {
  const pages: T[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;

  for (let index = 0; index < stdout.length; index += 1) {
    const character = stdout[index];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
      continue;
    }

    if (character === "[" || character === "{") {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
    } else if (character === "]" || character === "}") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        const parsed = JSON.parse(stdout.slice(start, index + 1)) as unknown;
        if (!Array.isArray(parsed)) {
          throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned a non-array page for ${endpoint}` });
        }
        pages.push(...(parsed as T[]));
        start = -1;
      }
    }
  }

  if (pages.length > 0 && depth === 0) {
    return pages;
  }

  throw new GitHubClientError({ kind: "partial", endpoint, message: `gh returned invalid JSON for ${endpoint}` });
}
