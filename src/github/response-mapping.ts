import type { CodeSearchMatch, CodeSearchResult, Contributor, GitHubOwnerProfile, RepoMetadata } from "../domain/types";
import { isBotContributor } from "../rules/bots";

interface GitHubRepoResponse {
  name: string;
  full_name: string;
  html_url: string;
  description?: string | null;
  topics?: unknown;
  stargazers_count?: number;
  forks_count?: number;
  size?: number;
  language?: string | null;
  fork?: boolean;
  archived?: boolean;
  updated_at?: string | null;
  pushed_at?: string | null;
  owner: { login: string; type?: string };
}

interface GitHubContributorResponse {
  login: string;
  html_url: string;
  contributions: number;
  type?: string | null;
}

interface GitHubOwnerProfileResponse {
  login: string;
  followers: number;
}

interface GitHubCodeSearchItemResponse {
  name: string;
  path: string;
  sha: string;
  html_url: string;
  repository: GitHubRepoResponse;
}

interface GitHubCodeSearchResponse {
  total_count: number;
  incomplete_results: boolean;
  items: readonly GitHubCodeSearchItemResponse[];
}

export function mapGitHubRepo(repo: GitHubRepoResponse): RepoMetadata {
  return {
    owner: repo.owner.login,
    ownerType: repo.owner.type === "Organization" ? "Organization" : repo.owner.type === "User" ? "User" : undefined,
    name: repo.name,
    fullName: repo.full_name,
    url: repo.html_url,
    description: repo.description ?? null,
    topics: Array.isArray(repo.topics) ? repo.topics : [],
    stars: nonNegativeIntegerOrZero(repo.stargazers_count),
    forks: nonNegativeIntegerOrZero(repo.forks_count),
    size: nonNegativeIntegerOrZero(repo.size),
    language: repo.language ?? null,
    isFork: repo.fork === true,
    isArchived: repo.archived === true,
    updatedAt: repo.updated_at ?? null,
    pushedAt: repo.pushed_at ?? null,
  };
}

function nonNegativeIntegerOrZero(value: number | undefined): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function mapGitHubContributor(contributor: GitHubContributorResponse): Contributor {
  return {
    login: contributor.login,
    url: contributor.html_url,
    contributions: contributor.contributions,
    isBot: isBotContributor(contributor),
  };
}

export function mapGitHubOwnerProfile(profile: GitHubOwnerProfileResponse): GitHubOwnerProfile {
  return {
    login: profile.login,
    followers: profile.followers,
  };
}

export function mapGitHubCodeSearchResult(result: GitHubCodeSearchResponse): CodeSearchResult {
  return {
    totalCount: result.total_count,
    incompleteResults: result.incomplete_results,
    matches: result.items.map(mapGitHubCodeSearchMatch),
  };
}

function mapGitHubCodeSearchMatch(match: GitHubCodeSearchItemResponse): CodeSearchMatch {
  return {
    name: match.name,
    path: match.path,
    sha: match.sha,
    url: match.html_url,
    repository: mapGitHubRepo(match.repository),
  };
}
