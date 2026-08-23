import type { CodeSearchResult, Contributor, GitHubOwnerProfile, RateLimitInfo, RepoMetadata, ScanWarning } from "../domain/types";

export interface GitHubListOptions {
  perPage?: number;
}

export interface GitHubCodeSearchOptions {
  perPage?: number;
  page?: number;
}

export interface GitHubFileMetadata {
  path: string;
  sha: string;
}

export interface GitHubSizedFileMetadata extends GitHubFileMetadata {
  size: number;
}

export interface GitHubClient {
  getOwnerProfile(username: string): Promise<GitHubOwnerProfile>;
  getRepository(owner: string, repo: string): Promise<RepoMetadata>;
  listUserRepos(username: string, options?: GitHubListOptions): Promise<readonly RepoMetadata[]>;
  listRepoContributors(owner: string, repo: string, options?: GitHubListOptions): Promise<readonly Contributor[]>;
  searchCode(query: string, options?: GitHubCodeSearchOptions): Promise<CodeSearchResult>;
  resolveDefaultBranchFile(owner: string, repo: string, path: string): Promise<GitHubFileMetadata | undefined>;
  resolveDefaultBranchFileMetadata(owner: string, repo: string, path: string): Promise<GitHubSizedFileMetadata | undefined>;
}

export type GitHubClientKind = "gh" | "rest-token" | "rest-public";

export type GitHubCachePartition =
  | { kind: "gh" }
  | { kind: "rest-token"; credentialIdentity: string }
  | { kind: "rest-public" };

export interface SelectedGitHubClient {
  kind: GitHubClientKind;
  cachePartition: GitHubCachePartition;
  client: GitHubClient;
  warnings: readonly ScanWarning[];
}

export type GitHubErrorKind = "forbidden" | "partial" | "rate-limit";

export interface GitHubClientErrorOptions {
  kind: GitHubErrorKind;
  message: string;
  status?: number;
  endpoint?: string;
  retryAfterSeconds?: number;
  rateLimit?: RateLimitInfo;
  cause?: unknown;
}

export class GitHubClientError extends Error {
  readonly kind: GitHubErrorKind;
  readonly status?: number;
  readonly endpoint?: string;
  readonly retryAfterSeconds?: number;
  readonly rateLimit?: RateLimitInfo;
  override readonly cause?: unknown;

  constructor(options: GitHubClientErrorOptions) {
    super(options.message);
    this.name = "GitHubClientError";
    this.kind = options.kind;
    this.status = options.status;
    this.endpoint = options.endpoint;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.rateLimit = options.rateLimit;
    this.cause = options.cause;
  }
}

export function createUnauthenticatedRestWarning(): ScanWarning {
  return {
    code: "partial-failure",
    message: "Using unauthenticated GitHub REST API; rate limits will be lower.",
  };
}
