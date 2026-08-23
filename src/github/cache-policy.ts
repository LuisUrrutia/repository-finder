import { FileCache } from "../cache/file-cache";
import type { GitHubCachePartition, GitHubCodeSearchOptions, GitHubListOptions } from "./client";

export interface GitHubCachePolicyOptions {
  cache?: FileCache;
  cachePartition?: GitHubCachePartition;
  ttlSeconds?: number;
}

const DEFAULT_TTL_SECONDS = 72 * 60 * 60;
const DEFAULT_CACHE_PARTITION: GitHubCachePartition = { kind: "rest-public" };
const OWNER_PROFILE_PAYLOAD_SHAPE = "owner-profile-v1";
const REPOSITORY_PAYLOAD_SHAPE = "repository-v2";
const USER_REPOS_PAYLOAD_SHAPE = "repository-list-v2";
const REPO_CONTRIBUTORS_PAYLOAD_SHAPE = "contributor-list-v1";
const CODE_SEARCH_PAYLOAD_SHAPE = "code-search-result-v2";
const DEFAULT_BRANCH_FILE_PAYLOAD_SHAPE = "default-branch-file-v1";
const DEFAULT_BRANCH_FILE_METADATA_PAYLOAD_SHAPE = "default-branch-file-metadata-v1";

export class GitHubCachePolicy {
  private readonly cache: FileCache;
  private readonly cachePartition: GitHubCachePartition;
  private readonly ttlSeconds: number;

  constructor(options: GitHubCachePolicyOptions = {}) {
    this.cache = options.cache ?? new FileCache();
    this.cachePartition = options.cachePartition ?? DEFAULT_CACHE_PARTITION;
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  }

  async readOwnerProfile<T>(username: string, load: () => Promise<T>): Promise<T> {
    return this.readThrough(ownerProfileCacheKey(username, this.cachePartition), load);
  }

  async readRepository<T>(owner: string, repo: string, load: () => Promise<T>): Promise<T> {
    return this.readThrough(repositoryCacheKey(owner, repo, this.cachePartition), load);
  }

  async readUserRepos<T>(username: string, options: GitHubListOptions, load: () => Promise<readonly T[]>): Promise<readonly T[]> {
    return this.readThrough(userReposCacheKey(username, options, this.cachePartition), load);
  }

  async readRepoContributors<T>(owner: string, repo: string, options: GitHubListOptions, load: () => Promise<readonly T[]>): Promise<readonly T[]> {
    return this.readThrough(repoContributorsCacheKey(owner, repo, options, this.cachePartition), load);
  }

  async readCodeSearch<T>(query: string, options: GitHubCodeSearchOptions, load: () => Promise<T>): Promise<T> {
    return this.readThrough(codeSearchCacheKey(query, options, this.cachePartition), load);
  }

  async readDefaultBranchFile<T>(owner: string, repo: string, path: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
    const key = defaultBranchFileCacheKey(owner, repo, path, this.cachePartition);
    return this.readOptional(key, load);
  }

  async readDefaultBranchFileMetadata<T>(owner: string, repo: string, path: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
    const key = defaultBranchFileMetadataCacheKey(owner, repo, path, this.cachePartition);
    return this.readOptional(key, load);
  }

  private async readOptional<T>(key: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
    const cached = await this.cache.read<T>(key);
    if (cached.status === "hit") {
      return cached.value;
    }

    const value = await load();
    if (value !== undefined) {
      await this.cache.write(key, value, this.ttlSeconds);
    }
    return value;
  }

  private async readThrough<T>(key: string, load: () => Promise<T>): Promise<T> {
    const cached = await this.cache.read<T>(key);

    if (cached.status === "hit") {
      return cached.value;
    }

    const value = await load();
    await this.cache.write(key, value, this.ttlSeconds);
    return value;
  }
}

export function defaultCacheTtlSeconds(): number {
  return DEFAULT_TTL_SECONDS;
}

export function userReposCacheKey(username: string, options: GitHubListOptions = {}, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("user-repos", USER_REPOS_PAYLOAD_SHAPE, cachePartition, username, options);
}

export function ownerProfileCacheKey(username: string, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("owner-profile", OWNER_PROFILE_PAYLOAD_SHAPE, cachePartition, username, {});
}

export function repositoryCacheKey(owner: string, repo: string, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("repository", REPOSITORY_PAYLOAD_SHAPE, cachePartition, `${owner}/${repo}`, {});
}

export function repoContributorsCacheKey(owner: string, repo: string, options: GitHubListOptions = {}, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("repo-contributors", REPO_CONTRIBUTORS_PAYLOAD_SHAPE, cachePartition, `${owner}/${repo}`, options);
}

export function codeSearchCacheKey(query: string, options: GitHubCodeSearchOptions = {}, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("code-search", CODE_SEARCH_PAYLOAD_SHAPE, cachePartition, query, normalizeCodeSearchOptions(options));
}

export function defaultBranchFileCacheKey(owner: string, repo: string, path: string, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("default-branch-file", DEFAULT_BRANCH_FILE_PAYLOAD_SHAPE, cachePartition, `${owner}/${repo}/${path}`, {});
}

export function defaultBranchFileMetadataCacheKey(owner: string, repo: string, path: string, cachePartition: GitHubCachePartition = DEFAULT_CACHE_PARTITION): string {
  return stableCacheKey("default-branch-file-metadata", DEFAULT_BRANCH_FILE_METADATA_PAYLOAD_SHAPE, cachePartition, `${owner}/${repo}/${path}`, {});
}

function stableCacheKey(namespace: string, payloadShape: string, cachePartition: GitHubCachePartition, target: string, options: GitHubListOptions): string {
  return `${namespace}:${payloadShape}:${cachePartitionKey(cachePartition)}:${target}:${listOptionsKey(options)}`;
}

function normalizeListOptions(options: GitHubListOptions): GitHubListOptions {
  return options.perPage === undefined ? {} : { perPage: options.perPage };
}

function normalizeCodeSearchOptions(options: GitHubCodeSearchOptions): Required<GitHubCodeSearchOptions> {
  return { perPage: options.perPage ?? 100, page: options.page ?? 1 };
}

function cachePartitionKey(cachePartition: GitHubCachePartition): string {
  return cachePartition.kind === "rest-token" ? `${cachePartition.kind}:${cachePartition.credentialIdentity}` : cachePartition.kind;
}

function listOptionsKey(options: GitHubListOptions | Required<GitHubCodeSearchOptions>): string {
  const page = "page" in options ? `:page=${options.page}` : "";
  const normalized = "page" in options ? options : normalizeListOptions(options);
  return normalized.perPage === undefined ? `default${page}` : `perPage=${normalized.perPage}${page}`;
}
