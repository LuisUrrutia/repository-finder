import type { CodeSearchMatch, CodeSearchSort, MatchedFile, MatchedSignal, NormalizedInput, RepoMetadata, ScanResult, SearchCandidate } from "../domain/types";
import { GitHubClientError, type GitHubClient } from "../github/client";
import type { SearchIntentScorer } from "../rules/scoring";
import { scanCandidateLifecycle } from "./scan-candidate-lifecycle";
import { createScanOutcomePolicy } from "./scan-outcome-policy";

export interface ScanOptions {
  scorer: SearchIntentScorer;
  maxContributors?: number;
  maxRepos?: number;
}

export interface CodeSearchScanOptions {
  pages?: number;
  limit?: number;
  defaultBranch?: boolean;
  sort?: CodeSearchSort;
}

interface CodeSearchCandidateDraft {
  repo: RepoMetadata;
  files: MatchedFile[];
  signals: MatchedSignal[];
  firstSeen: number;
}

interface CodeSearchQueryPlan {
  apiQuery: string;
  pathSuffixes: string[];
}

export async function scanInputs(inputs: readonly NormalizedInput[], client: GitHubClient, options: ScanOptions): Promise<ScanResult> {
  return scanCandidateLifecycle(inputs, client, options);
}

export async function scanCodeSearch(query: string, client: GitHubClient, options: CodeSearchScanOptions = {}): Promise<ScanResult> {
  const pages = options.pages ?? 1;
  const limit = options.limit;
  const sort = options.sort ?? "pushed";
  const queryPlan = createCodeSearchQueryPlan(query);
  const outcomePolicy = createScanOutcomePolicy();
  const matches: CodeSearchMatch[] = [];

  for (let page = 1; page <= pages; page += 1) {
    if (limit !== undefined && matches.length >= limit) {
      break;
    }

    try {
      const result = await client.searchCode(queryPlan.apiQuery, { perPage: 100, page });
      if (result.incompleteResults) {
        outcomePolicy.recordFailure({
          error: new GitHubClientError({ kind: "partial", endpoint: "/search/code", message: "GitHub code search returned incomplete results." }),
          context: { input: query },
        });
      }

      if (result.matches.length === 0) {
        break;
      }

      for (const match of result.matches) {
        if (!matchesQueryPlan(match, queryPlan)) {
          continue;
        }
        if (limit !== undefined && matches.length >= limit) {
          break;
        }
        matches.push(match);
      }
    } catch (error) {
      outcomePolicy.recordFailure({ error, context: { input: query } });
      break;
    }
  }

  const resolvedMatches = await resolveMatchesForOptions(matches, client, query, outcomePolicy, { defaultBranch: options.defaultBranch === true, sort });
  const enrichedMatches = sort === "stars" || sort === "owner-followers"
    ? await loadRepositoryMetadata(resolvedMatches, client, query, outcomePolicy)
    : resolvedMatches;
  const ownerFollowers = sort === "owner-followers"
    ? await loadOwnerFollowers(enrichedMatches, client, query, outcomePolicy)
    : undefined;
  return outcomePolicy.buildResult(buildCodeSearchCandidates(enrichedMatches, query, sort, ownerFollowers));
}

async function loadRepositoryMetadata(
  matches: readonly CodeSearchMatch[],
  client: GitHubClient,
  query: string,
  outcomePolicy: ReturnType<typeof createScanOutcomePolicy>,
): Promise<CodeSearchMatch[]> {
  const metadataByRepo = new Map<string, RepoMetadata>();

  for (const match of matches) {
    const { repository } = match;
    if (metadataByRepo.has(repository.fullName)) {
      continue;
    }

    try {
      metadataByRepo.set(repository.fullName, await client.getRepository(repository.owner, repository.name));
    } catch (error) {
      const decision = outcomePolicy.recordFailure({ error, context: { input: query, repository: repository.fullName } });
      if (decision === "stop") {
        break;
      }
    }
  }

  return matches.map((match) => {
    const repository = metadataByRepo.get(match.repository.fullName);
    return repository === undefined
      ? match
      : {
        ...match,
        repository: snapshotRepo({
          ...repository,
          ownerType: repository.ownerType ?? match.repository.ownerType,
        }),
      };
  });
}

async function loadOwnerFollowers(
  matches: readonly CodeSearchMatch[],
  client: GitHubClient,
  query: string,
  outcomePolicy: ReturnType<typeof createScanOutcomePolicy>,
): Promise<ReadonlyMap<string, number>> {
  const followersByOwner = new Map<string, number>();
  const owners = new Set(newestMatchesBySha(matches).map((match) => match.repository.owner));

  for (const owner of owners) {
    try {
      const profile = await client.getOwnerProfile(owner);
      followersByOwner.set(owner, profile.followers);
    } catch (error) {
      const decision = outcomePolicy.recordFailure({ error, context: { input: query } });
      if (decision === "stop") {
        break;
      }
    }
  }

  return followersByOwner;
}

async function resolveMatchesForOptions(
  matches: readonly CodeSearchMatch[],
  client: GitHubClient,
  query: string,
  outcomePolicy: ReturnType<typeof createScanOutcomePolicy>,
  options: { defaultBranch: boolean; sort: CodeSearchSort },
): Promise<readonly CodeSearchMatch[]> {
  if (options.sort === "file-size") {
    return resolveDefaultBranchFileMetadataMatches(matches, client, query, outcomePolicy);
  }

  return options.defaultBranch ? resolveDefaultBranchMatches(matches, client, query, outcomePolicy) : matches;
}

async function resolveDefaultBranchMatches(
  matches: readonly CodeSearchMatch[],
  client: GitHubClient,
  query: string,
  outcomePolicy: ReturnType<typeof createScanOutcomePolicy>,
): Promise<CodeSearchMatch[]> {
  const resolved: CodeSearchMatch[] = [];

  for (const match of matches) {
    try {
      const file = await client.resolveDefaultBranchFile(match.repository.owner, match.repository.name, match.path);
      if (file === undefined) {
        continue;
      }
      resolved.push({
        ...match,
        path: file.path,
        sha: file.sha,
        url: defaultBranchFileUrl(match.repository.url, file.path),
      });
    } catch (error) {
      const decision = outcomePolicy.recordFailure({ error, context: { input: query, repository: match.repository.fullName } });
      if (decision === "stop") {
        break;
      }
    }
  }

  return resolved;
}

async function resolveDefaultBranchFileMetadataMatches(
  matches: readonly CodeSearchMatch[],
  client: GitHubClient,
  query: string,
  outcomePolicy: ReturnType<typeof createScanOutcomePolicy>,
): Promise<CodeSearchMatch[]> {
  const resolved: CodeSearchMatch[] = [];

  for (const match of matches) {
    try {
      const file = await client.resolveDefaultBranchFileMetadata(match.repository.owner, match.repository.name, match.path);
      if (file === undefined) {
        continue;
      }
      resolved.push({
        ...match,
        path: file.path,
        sha: file.sha,
        url: defaultBranchFileUrl(match.repository.url, file.path),
        size: file.size,
      });
    } catch (error) {
      const decision = outcomePolicy.recordFailure({ error, context: { input: query, repository: match.repository.fullName } });
      if (decision === "stop") {
        break;
      }
    }
  }

  return resolved;
}

function defaultBranchFileUrl(repositoryUrl: string, path: string): string {
  return `${repositoryUrl}/blob/HEAD/${encodePath(path)}`;
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function createCodeSearchQueryPlan(query: string): CodeSearchQueryPlan {
  const apiQueryTokens: string[] = [];
  const pathSuffixes: string[] = [];

  for (const token of query.trim().split(/\s+/)) {
    if (token.length === 0) {
      continue;
    }

    if (token === "is:fork") {
      apiQueryTokens.push("fork:true");
      continue;
    }

    const translated = translateWebPathGlob(token);
    if (translated === undefined) {
      apiQueryTokens.push(token);
      continue;
    }

    apiQueryTokens.push(...translated.apiTokens);
    pathSuffixes.push(translated.pathSuffix);
  }

  return {
    apiQuery: apiQueryTokens.join(" "),
    pathSuffixes,
  };
}

function translateWebPathGlob(token: string): { apiTokens: string[]; pathSuffix: string } | undefined {
  const prefix = "path:**/";
  if (!token.startsWith(prefix)) {
    return undefined;
  }

  const pathSuffix = token.slice(prefix.length).replace(/^\/+/, "");
  if (pathSuffix.length === 0 || pathSuffix.includes("*")) {
    return undefined;
  }

  const slashIndex = pathSuffix.lastIndexOf("/");
  const filename = slashIndex === -1 ? pathSuffix : pathSuffix.slice(slashIndex + 1);
  if (filename.length === 0) {
    return undefined;
  }

  const apiTokens = [`filename:${filename}`];
  if (slashIndex > 0) {
    apiTokens.push(`path:${pathSuffix.slice(0, slashIndex)}`);
  }

  return { apiTokens, pathSuffix };
}

function matchesQueryPlan(match: CodeSearchMatch, queryPlan: CodeSearchQueryPlan): boolean {
  return queryPlan.pathSuffixes.every((suffix) => match.path === suffix || match.path.endsWith(`/${suffix}`));
}

function buildCodeSearchCandidates(
  matches: readonly CodeSearchMatch[],
  query: string,
  sort: CodeSearchSort,
  ownerFollowers?: ReadonlyMap<string, number>,
): SearchCandidate[] {
  const drafts = new Map<string, CodeSearchCandidateDraft>();
  let firstSeen = 0;

  for (const match of newestMatchesBySha(matches)) {
    const existing = drafts.get(match.repository.fullName);
    const file = codeSearchFile(match);
    const signal = codeSearchSignal(match);

    if (existing !== undefined) {
      if (!existing.files.some((item) => item.sha === file.sha && item.path === file.path)) {
        existing.files.push(file);
      }
      if (!existing.signals.some((item) => item.key === signal.key)) {
        existing.signals.push(signal);
      }
      continue;
    }

    drafts.set(match.repository.fullName, {
      repo: snapshotRepo(match.repository),
      files: [file],
      signals: [signal],
      firstSeen,
    });
    firstSeen += 1;
  }

  return [...drafts.values()]
    .sort((left, right) => compareDrafts(left, right, sort, ownerFollowers))
    .map((draft) => codeSearchCandidate(
      draft,
      query,
      ownerFollowers === undefined ? undefined : (ownerFollowers.get(draft.repo.owner) ?? null),
    ));
}

function newestMatchesBySha(matches: readonly CodeSearchMatch[]): CodeSearchMatch[] {
  const newestBySha = new Map<string, CodeSearchMatch>();

  for (const match of matches) {
    const existing = newestBySha.get(match.sha);
    if (existing === undefined || compareMatchFreshness(match, existing) < 0) {
      newestBySha.set(match.sha, match);
    }
  }

  return [...newestBySha.values()];
}

function codeSearchCandidate(draft: CodeSearchCandidateDraft, query: string, ownerFollowers?: number | null): SearchCandidate {
  const candidate: SearchCandidate = {
    url: draft.repo.url,
    owner: draft.repo.owner,
    ownerType: draft.repo.ownerType,
    name: draft.repo.name,
    fullName: draft.repo.fullName,
    description: draft.repo.description,
    topics: [...draft.repo.topics],
    stars: draft.repo.stars,
    forks: draft.repo.forks,
    language: draft.repo.language,
    isFork: draft.repo.isFork,
    isArchived: draft.repo.isArchived,
    updatedAt: draft.repo.updatedAt,
    pushedAt: draft.repo.pushedAt,
    matchedFiles: [...draft.files].sort(compareFiles),
    matchedSignals: [...draft.signals].sort(compareSignals),
    score: 0,
    sourceUser: [draft.repo.owner],
    sourceInput: [query],
  };

  if (ownerFollowers !== undefined) {
    candidate.ownerFollowers = ownerFollowers;
  }

  return candidate;
}

function codeSearchFile(match: CodeSearchMatch): MatchedFile {
  const file: MatchedFile = {
    path: match.path,
    url: match.url,
    sha: match.sha,
  };
  if (match.size !== undefined) {
    file.size = match.size;
  }

  return file;
}

function codeSearchSignal(match: CodeSearchMatch): MatchedSignal {
  return {
    key: `code-search:${match.sha}:${match.path}`,
    label: "GitHub code search match",
    score: 0,
    evidence: `${match.path} (${match.sha})`,
  };
}

function compareDrafts(
  left: CodeSearchCandidateDraft,
  right: CodeSearchCandidateDraft,
  sort: CodeSearchSort,
  ownerFollowers?: ReadonlyMap<string, number>,
): number {
  if (sort === "file-size") {
    const sizeComparison = largestFileSize(right) - largestFileSize(left);
    if (sizeComparison !== 0) {
      return sizeComparison;
    }
  }

  if (sort === "stars") {
    const starsComparison = right.repo.stars - left.repo.stars;
    if (starsComparison !== 0) {
      return starsComparison;
    }
  }

  if (sort === "owner-followers") {
    const followersComparison = (ownerFollowers?.get(right.repo.owner) ?? -1) - (ownerFollowers?.get(left.repo.owner) ?? -1);
    if (followersComparison !== 0) {
      return followersComparison;
    }
  }

  const pushedComparison = timestampValue(right.repo.pushedAt) - timestampValue(left.repo.pushedAt);
  if (pushedComparison !== 0) {
    return pushedComparison;
  }

  return left.firstSeen - right.firstSeen || left.repo.fullName.localeCompare(right.repo.fullName);
}

function largestFileSize(draft: CodeSearchCandidateDraft): number {
  return draft.files.reduce((largest, file) => Math.max(largest, file.size ?? 0), 0);
}

function compareMatchFreshness(left: CodeSearchMatch, right: CodeSearchMatch): number {
  const pushedComparison = timestampValue(right.repository.pushedAt) - timestampValue(left.repository.pushedAt);
  if (pushedComparison !== 0) {
    return pushedComparison;
  }

  return left.repository.fullName.localeCompare(right.repository.fullName) || left.path.localeCompare(right.path);
}

function compareSignals(left: MatchedSignal, right: MatchedSignal): number {
  return left.evidence.localeCompare(right.evidence);
}

function compareFiles(left: MatchedFile, right: MatchedFile): number {
  return (right.size ?? 0) - (left.size ?? 0) || left.path.localeCompare(right.path) || left.sha.localeCompare(right.sha) || left.url.localeCompare(right.url);
}

function snapshotRepo(repo: RepoMetadata): RepoMetadata {
  return {
    ...repo,
    topics: [...repo.topics],
  };
}

function timestampValue(value: string | null): number {
  if (value === null) {
    return 0;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}
