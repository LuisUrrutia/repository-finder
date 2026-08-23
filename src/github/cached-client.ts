import type { CodeSearchResult, Contributor, GitHubOwnerProfile, RepoMetadata } from "../domain/types";
import type { GitHubCachePartition, GitHubClient, GitHubCodeSearchOptions, GitHubFileMetadata, GitHubListOptions, GitHubSizedFileMetadata } from "./client";
import { FileCache } from "../cache/file-cache";
import { GitHubCachePolicy } from "./cache-policy";

export { codeSearchCacheKey, defaultBranchFileCacheKey, defaultBranchFileMetadataCacheKey, defaultCacheTtlSeconds, ownerProfileCacheKey, repoContributorsCacheKey, repositoryCacheKey, userReposCacheKey } from "./cache-policy";

export interface CachedGitHubClientOptions {
  cache?: FileCache;
  cachePartition?: GitHubCachePartition;
  ttlSeconds?: number;
}

export class CachedGitHubClient implements GitHubClient {
  private readonly inner: GitHubClient;
  private readonly cachePolicy: GitHubCachePolicy;

  constructor(inner: GitHubClient, options: CachedGitHubClientOptions = {}) {
    this.inner = inner;
    this.cachePolicy = new GitHubCachePolicy(options);
  }

  async getOwnerProfile(username: string): Promise<GitHubOwnerProfile> {
    return this.cachePolicy.readOwnerProfile(username, () => this.inner.getOwnerProfile(username));
  }

  async getRepository(owner: string, repo: string): Promise<RepoMetadata> {
    return this.cachePolicy.readRepository(owner, repo, () => this.inner.getRepository(owner, repo));
  }

  async listUserRepos(username: string, options: GitHubListOptions = {}): Promise<readonly RepoMetadata[]> {
    return this.cachePolicy.readUserRepos(username, options, () => this.inner.listUserRepos(username, options));
  }

  async listRepoContributors(owner: string, repo: string, options: GitHubListOptions = {}): Promise<readonly Contributor[]> {
    return this.cachePolicy.readRepoContributors(owner, repo, options, () => this.inner.listRepoContributors(owner, repo, options));
  }

  async searchCode(query: string, options: GitHubCodeSearchOptions = {}): Promise<CodeSearchResult> {
    return this.cachePolicy.readCodeSearch(query, options, () => this.inner.searchCode(query, options));
  }

  async resolveDefaultBranchFile(owner: string, repo: string, path: string): Promise<GitHubFileMetadata | undefined> {
    return this.cachePolicy.readDefaultBranchFile(owner, repo, path, () => this.inner.resolveDefaultBranchFile(owner, repo, path));
  }

  async resolveDefaultBranchFileMetadata(owner: string, repo: string, path: string): Promise<GitHubSizedFileMetadata | undefined> {
    return this.cachePolicy.readDefaultBranchFileMetadata(owner, repo, path, () => this.inner.resolveDefaultBranchFileMetadata(owner, repo, path));
  }
}
