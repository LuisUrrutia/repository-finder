import type { CodeSearchResult, Contributor, GitHubOwnerProfile, RateLimitInfo, RepoMetadata } from "../domain/types";
import { GitHubClientError, type GitHubClient, type GitHubCodeSearchOptions, type GitHubFileMetadata, type GitHubListOptions, type GitHubSizedFileMetadata } from "./client";
import { mapGitHubCodeSearchResult, mapGitHubContributor, mapGitHubOwnerProfile, mapGitHubRepo } from "./response-mapping";

export type GitHubFetch = (input: string, init: { headers: Record<string, string>; method?: string }) => Promise<Response>;

export interface RestGitHubClientOptions {
  fetch?: GitHubFetch;
  token?: string;
  baseUrl?: string;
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

export class RestGitHubClient implements GitHubClient {
  private readonly fetchImpl: GitHubFetch;
  private readonly token?: string;
  private readonly baseUrl: string;

  constructor(options: RestGitHubClientOptions = {}) {
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.token = options.token;
    this.baseUrl = options.baseUrl ?? "https://api.github.com";
  }

  async getOwnerProfile(username: string): Promise<GitHubOwnerProfile> {
    const path = `/users/${encodeSafeSegment(username, "/users")}`;
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { headers: this.headers() });
    await assertOk(response, path);
    const body = (await response.json()) as unknown;
    return mapGitHubOwnerProfile(assertOwnerProfileResponse(body, path));
  }

  async getRepository(owner: string, repo: string): Promise<RepoMetadata> {
    const ownerPath = `/repos/${encodeSafeSegment(owner, "/repos")}`;
    const path = `${ownerPath}/${encodeSafeSegment(repo, ownerPath)}`;
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, { headers: this.headers() });
    await assertOk(response, path);
    const body = (await response.json()) as unknown;
    if (!isObject(body)) {
      throw new GitHubClientError({ kind: "partial", endpoint: path, message: `GitHub REST returned a non-object response for ${path}` });
    }
    return mapGitHubRepo(body as unknown as GitHubRepoResponse);
  }

  async listUserRepos(username: string, options: GitHubListOptions = {}): Promise<readonly RepoMetadata[]> {
    const path = `/users/${username}/repos`;
    const repos = await this.fetchPages<GitHubRepoResponse>(path, options.perPage);
    return repos.map(mapGitHubRepo);
  }

  async listRepoContributors(owner: string, repo: string, options: GitHubListOptions = {}): Promise<readonly Contributor[]> {
    const path = `/repos/${owner}/${repo}/contributors`;
    const contributors = await this.fetchPages<GitHubContributorResponse>(path, options.perPage);
    return contributors.map(mapGitHubContributor);
  }

  async searchCode(query: string, options: GitHubCodeSearchOptions = {}): Promise<CodeSearchResult> {
    const path = "/search/code";
    const response = await this.fetchImpl(this.buildCodeSearchUrl(query, options), { headers: this.headers() });
    await assertOk(response, path);
    const body = (await response.json()) as unknown;

    if (!isObject(body)) {
      throw new GitHubClientError({ kind: "partial", endpoint: path, message: `GitHub REST returned a non-object response for ${path}` });
    }

    return mapGitHubCodeSearchResult(assertCodeSearchResponse(body, path));
  }

  async resolveDefaultBranchFile(owner: string, repo: string, path: string): Promise<GitHubFileMetadata | undefined> {
    const endpoint = buildContentsEndpoint(owner, repo, path);
    const response = await this.fetchImpl(`${this.baseUrl}${endpoint}`, { headers: this.headers(), method: "HEAD" });
    if (response.status === 404) {
      return undefined;
    }

    await assertOk(response, endpoint);
    return defaultBranchFileFromHeaders(path, response.headers, endpoint);
  }

  async resolveDefaultBranchFileMetadata(owner: string, repo: string, path: string): Promise<GitHubSizedFileMetadata | undefined> {
    const endpoint = buildContentsEndpoint(owner, repo, path);
    const response = await this.fetchImpl(`${this.baseUrl}${endpoint}`, { headers: this.headers("application/vnd.github.object+json"), method: "GET" });
    if (response.status === 404) {
      return undefined;
    }

    await assertOk(response, endpoint);
    const body = (await response.json()) as unknown;
    return defaultBranchFileMetadataFromBody(body, endpoint);
  }

  private async fetchPages<T>(path: string, perPage = 100): Promise<T[]> {
    const allItems: T[] = [];
    let nextUrl: string | undefined = this.buildInitialUrl(path, perPage);

    while (nextUrl !== undefined) {
      const response = await this.fetchImpl(nextUrl, { headers: this.headers() });
      await assertOk(response, path);
      const page = (await response.json()) as unknown;

      if (!Array.isArray(page)) {
        throw new GitHubClientError({ kind: "partial", endpoint: path, message: `GitHub REST returned a non-array response for ${path}` });
      }

      allItems.push(...(page as T[]));
      nextUrl = parseNextLink(response.headers.get("link"));
    }

    return allItems;
  }

  private buildInitialUrl(path: string, perPage: number): string {
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set("per_page", String(perPage));
    return url.toString();
  }

  private buildCodeSearchUrl(query: string, options: GitHubCodeSearchOptions): string {
    const url = new URL(`${this.baseUrl}/search/code`);
    url.searchParams.set("q", query);
    url.searchParams.set("per_page", String(options.perPage ?? 100));
    url.searchParams.set("page", String(options.page ?? 1));
    return url.toString();
  }

  private headers(accept = "application/vnd.github+json"): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
    };

    if (this.token !== undefined && this.token.length > 0) {
      headers.Authorization = `Bearer ${this.token}`;
    }

    return headers;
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultBranchFileFromHeaders(path: string, headers: Headers, endpoint: string): GitHubFileMetadata {
  const sha = parseBlobShaEtag(headers.get("etag"));
  if (sha === undefined) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `GitHub REST returned default-branch file metadata without a blob SHA for ${endpoint}` });
  }

  return { path, sha };
}

function defaultBranchFileMetadataFromBody(value: unknown, endpoint: string): GitHubSizedFileMetadata {
  if (!isContentsFileResponse(value)) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `GitHub REST returned invalid default-branch file metadata for ${endpoint}` });
  }

  return { path: value.path, sha: value.sha, size: value.size };
}

function isContentsFileResponse(value: unknown): value is GitHubContentsFileResponse {
  if (!isObject(value)) {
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

function parseBlobShaEtag(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  const normalized = value.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  return /^[0-9a-f]{40}$/i.test(normalized) ? normalized : undefined;
}

function assertCodeSearchResponse(value: Record<string, unknown>, endpoint: string): GitHubCodeSearchResponse {
  if (!isCodeSearchResponse(value)) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `GitHub REST returned an invalid code-search response for ${endpoint}` });
  }

  return value;
}

function assertOwnerProfileResponse(value: unknown, endpoint: string): GitHubOwnerProfileResponse {
  if (!isObject(value)
    || typeof value.login !== "string"
    || value.login.length === 0
    || typeof value.followers !== "number"
    || !Number.isInteger(value.followers)
    || value.followers < 0) {
    throw new GitHubClientError({ kind: "partial", endpoint, message: `GitHub REST returned an invalid owner profile response for ${endpoint}` });
  }

  return value as unknown as GitHubOwnerProfileResponse;
}

function isCodeSearchResponse(value: unknown): value is GitHubCodeSearchResponse {
  return isObject(value) && typeof value.total_count === "number" && typeof value.incomplete_results === "boolean" && Array.isArray(value.items);
}

async function assertOk(response: Response, endpoint: string): Promise<void> {
  if (response.ok) {
    return;
  }

  const retryAfterSeconds = parseIntegerHeader(response.headers.get("retry-after"));
  const rateLimit = readRateLimit(response.headers);
  const kind = isRateLimited(response.status, retryAfterSeconds, rateLimit) ? "rate-limit" : response.status === 403 ? "forbidden" : "partial";

  throw new GitHubClientError({
    kind,
    status: response.status,
    endpoint,
    retryAfterSeconds,
    rateLimit,
    message: await responseMessage(response, endpoint),
  });
}

async function responseMessage(response: Response, endpoint: string): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown };
    if (typeof body.message === "string" && body.message.length > 0) {
      return body.message;
    }
  } catch {
    return `GitHub REST request failed for ${endpoint} with status ${response.status}`;
  }

  return `GitHub REST request failed for ${endpoint} with status ${response.status}`;
}

function isRateLimited(status: number, retryAfterSeconds: number | undefined, rateLimit: RateLimitInfo | undefined): boolean {
  return status === 429 || retryAfterSeconds !== undefined || (status === 403 && rateLimit?.remaining === 0);
}

function readRateLimit(headers: Headers): RateLimitInfo | undefined {
  const remaining = parseIntegerHeader(headers.get("x-ratelimit-remaining"));
  const limit = parseIntegerHeader(headers.get("x-ratelimit-limit"));
  const resetSeconds = parseIntegerHeader(headers.get("x-ratelimit-reset"));

  if (remaining === undefined || limit === undefined || resetSeconds === undefined) {
    return undefined;
  }

  return {
    remaining,
    limit,
    resetAt: new Date(resetSeconds * 1000).toISOString(),
  };
}

function parseIntegerHeader(value: string | null): number | undefined {
  if (value === null || value.trim() === "") {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function parseNextLink(link: string | null): string | undefined {
  if (link === null) {
    return undefined;
  }

  for (const part of link.split(",")) {
    const [urlPart, ...parameters] = part.trim().split(";").map((piece) => piece.trim());
    if (parameters.includes('rel="next"') && urlPart.startsWith("<") && urlPart.endsWith(">")) {
      return urlPart.slice(1, -1);
    }
  }

  return undefined;
}
