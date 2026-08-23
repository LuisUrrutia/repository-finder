import type { SearchCandidate } from "../domain/types";

export interface FinalCandidateSelectionOptions {
  minScore: number;
  ignoreForks: boolean;
  ignoreOrganizations: boolean;
  preserveOrder?: boolean;
}

export function selectFinalCandidates(
  candidates: readonly SearchCandidate[],
  options: FinalCandidateSelectionOptions,
): SearchCandidate[] {
  const filtered = [...candidates]
    .filter((candidate) => candidate.score >= options.minScore)
    .filter((candidate) => !options.ignoreForks || !candidate.isFork)
    .filter((candidate) => !options.ignoreOrganizations || candidate.ownerType !== "Organization");

  return options.preserveOrder === true ? filtered : filtered.sort(compareFinalCandidates);
}

function compareFinalCandidates(left: SearchCandidate, right: SearchCandidate): number {
  const scoreComparison = right.score - left.score;

  if (scoreComparison !== 0) {
    return scoreComparison;
  }

  return timestampValue(right.pushedAt) - timestampValue(left.pushedAt);
}

function timestampValue(value: string | null): number {
  if (value === null) {
    return 0;
  }

  const timestamp = Date.parse(value);

  return Number.isFinite(timestamp) ? timestamp : 0;
}
