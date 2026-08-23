import type { CodeSearchResult, Contributor, GitHubOwnerProfile, RepoMetadata } from "../../src/domain/types";
import type { GitHubClient, GitHubCodeSearchOptions, GitHubFileMetadata, GitHubListOptions, GitHubSizedFileMetadata } from "../../src/github/client";
import { cloneCodeSearchMatch, cloneContributor, cloneRepo, GITHUB_FIXTURE_CODE_SEARCH, GITHUB_FIXTURE_CONTRIBUTORS, GITHUB_FIXTURE_DEFAULT_BRANCH_FILE_METADATA, GITHUB_FIXTURE_DEFAULT_BRANCH_FILES, GITHUB_FIXTURE_OWNER_PROFILES, GITHUB_FIXTURE_USER_REPOS } from "../fixtures/github";

export interface FakeGitHubApiError extends Error {
  status: 403 | 429;
  retryAfterSeconds?: number;
  remaining?: number;
}

export interface FakeGitHubClientCall {
  method: "getOwnerProfile" | "getRepository" | "listUserRepos" | "listRepoContributors" | "searchCode" | "resolveDefaultBranchFile" | "resolveDefaultBranchFileMetadata";
  target: string;
  options: GitHubListOptions | GitHubCodeSearchOptions;
}

interface QueuedFailure {
  method: FakeGitHubClientCall["method"];
  target: string;
  error: FakeGitHubApiError;
}

export class FakeGitHubClient implements GitHubClient {
  readonly callOrder: string[] = [];
  readonly calls: FakeGitHubClientCall[] = [];

  private readonly failures: QueuedFailure[] = [];

  queueFailure(method: QueuedFailure["method"], target: string, error: FakeGitHubApiError): void {
    this.failures.push({ method, target, error });
  }

  async getOwnerProfile(username: string): Promise<GitHubOwnerProfile> {
    this.recordCall("getOwnerProfile", username, {});
    this.throwQueuedFailure("getOwnerProfile", username);

    return { ...(GITHUB_FIXTURE_OWNER_PROFILES[username] ?? { login: username, followers: 0 }) };
  }

  async getRepository(owner: string, repo: string): Promise<RepoMetadata> {
    const target = `${owner}/${repo}`;
    this.recordCall("getRepository", target, {});
    this.throwQueuedFailure("getRepository", target);

    const repository = Object.values(GITHUB_FIXTURE_USER_REPOS).flat().find((candidate) => candidate.fullName === target);
    if (repository === undefined) {
      throw new Error(`Missing repository fixture: ${target}`);
    }
    return cloneRepo(repository);
  }

  async listUserRepos(username: string, options: GitHubListOptions = {}): Promise<readonly RepoMetadata[]> {
    this.recordCall("listUserRepos", username, options);
    this.throwQueuedFailure("listUserRepos", username);

    const repos = GITHUB_FIXTURE_USER_REPOS[username] ?? [];
    return repos.map(cloneRepo);
  }

  async listRepoContributors(owner: string, repo: string, options: GitHubListOptions = {}): Promise<readonly Contributor[]> {
    const target = `${owner}/${repo}`;
    this.recordCall("listRepoContributors", target, options);
    this.throwQueuedFailure("listRepoContributors", target);

    const contributors = GITHUB_FIXTURE_CONTRIBUTORS[target] ?? [];
    return contributors.map(cloneContributor);
  }

  async searchCode(query: string, options: GitHubCodeSearchOptions = {}): Promise<CodeSearchResult> {
    this.recordCall("searchCode", query, options);
    this.throwQueuedFailure("searchCode", query);

    const page = options.page ?? 1;
    const matches = GITHUB_FIXTURE_CODE_SEARCH[query]?.[page] ?? [];
    return {
      totalCount: matches.length,
      incompleteResults: false,
      matches: matches.map(cloneCodeSearchMatch),
    };
  }

  async resolveDefaultBranchFile(owner: string, repo: string, path: string): Promise<GitHubFileMetadata | undefined> {
    const target = `${owner}/${repo}/${path}`;
    this.recordCall("resolveDefaultBranchFile", target, {});
    this.throwQueuedFailure("resolveDefaultBranchFile", target);

    const file = GITHUB_FIXTURE_DEFAULT_BRANCH_FILES[target];
    return file === undefined ? undefined : { ...file };
  }

  async resolveDefaultBranchFileMetadata(owner: string, repo: string, path: string): Promise<GitHubSizedFileMetadata | undefined> {
    const target = `${owner}/${repo}/${path}`;
    this.recordCall("resolveDefaultBranchFileMetadata", target, {});
    this.throwQueuedFailure("resolveDefaultBranchFileMetadata", target);

    const file = GITHUB_FIXTURE_DEFAULT_BRANCH_FILE_METADATA[target];
    return file === undefined ? undefined : { ...file };
  }

  private recordCall(method: FakeGitHubClientCall["method"], target: string, options: GitHubListOptions | GitHubCodeSearchOptions): void {
    this.callOrder.push(`${method}:${target}`);
    this.calls.push({ method, target, options });
  }

  private throwQueuedFailure(method: QueuedFailure["method"], target: string): void {
    const index = this.failures.findIndex((failure) => failure.method === method && failure.target === target);

    if (index === -1) {
      return;
    }

    const [failure] = this.failures.splice(index, 1);
    throw failure.error;
  }
}

export function createFakeGitHubApiError(status: 403 | 429, message: string, retryAfterSeconds?: number): FakeGitHubApiError {
  const error = new Error(message) as FakeGitHubApiError;
  error.status = status;

  if (retryAfterSeconds !== undefined) {
    error.retryAfterSeconds = retryAfterSeconds;
    error.remaining = 0;
  }

  return error;
}
