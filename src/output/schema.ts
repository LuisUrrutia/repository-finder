import { DEFAULT_SEARCH_CANDIDATE_FIELDS, SEARCH_CANDIDATE_FIELDS, type MatchedFile, type SearchCandidate, type MatchedSignal } from "../domain/types";

type OutputCandidateField = (typeof SEARCH_CANDIDATE_FIELDS)[number];

export interface OutputOptions {
  verbose?: boolean;
  includeMatchedFiles?: boolean;
}

export interface OutputMatchedSignal extends Record<keyof MatchedSignal, string | number> {
  key: string;
  label: string;
  score: number;
  evidence: string;
}

export interface OutputMatchedFile {
  path: string;
  url: string;
  sha: string;
  size?: number;
}

export type OutputCandidate = Partial<Record<OutputCandidateField, unknown>>;

function selectOutputFields(options: OutputOptions = {}): readonly OutputCandidateField[] {
  if (options.verbose === true) {
    return SEARCH_CANDIDATE_FIELDS;
  }

  if (options.includeMatchedFiles === true) {
    return insertAfter(DEFAULT_SEARCH_CANDIDATE_FIELDS, "pushedAt", "matchedFiles");
  }

  return DEFAULT_SEARCH_CANDIDATE_FIELDS;
}

function insertAfter(
  fields: readonly OutputCandidateField[],
  after: OutputCandidateField,
  field: OutputCandidateField,
): readonly OutputCandidateField[] {
  const index = fields.indexOf(after);
  if (index === -1) {
    return [...fields, field];
  }

  return [...fields.slice(0, index + 1), field, ...fields.slice(index + 1)];
}

function projectMatchedFile(file: MatchedFile): OutputMatchedFile {
  const output: OutputMatchedFile = {
    path: file.path,
    url: file.url,
    sha: file.sha,
  };
  if (file.size !== undefined) {
    output.size = file.size;
  }

  return output;
}

function projectMatchedSignal(signal: MatchedSignal): OutputMatchedSignal {
  return {
    key: signal.key,
    label: signal.label,
    score: signal.score,
    evidence: signal.evidence,
  };
}

function projectOutputValue(field: OutputCandidateField, candidate: SearchCandidate): unknown {
  const value = candidate[field];

  if (field === "matchedSignals") {
    return candidate.matchedSignals.map(projectMatchedSignal);
  }

  if (field === "matchedFiles") {
    return candidate.matchedFiles.map(projectMatchedFile);
  }

  if (Array.isArray(value)) {
    return [...value];
  }

  return value;
}

export function projectOutputCandidate(candidate: SearchCandidate, options: OutputOptions = {}): OutputCandidate {
  const outputCandidate: OutputCandidate = {};

  for (const field of selectOutputFields(options)) {
    outputCandidate[field] = projectOutputValue(field, candidate);
  }

  return outputCandidate;
}

export function projectOutputCandidates(candidates: readonly SearchCandidate[], options: OutputOptions = {}): OutputCandidate[] {
  return candidates.map((candidate) => projectOutputCandidate(candidate, options));
}

function serializeStringArray(values: readonly string[]): string {
  return values.join(";");
}

function serializeMatchedSignal(signal: MatchedSignal): string {
  return [signal.key, signal.label, String(signal.score), signal.evidence].join("|");
}

function serializeMatchedSignals(signals: readonly MatchedSignal[]): string {
  return signals.map(serializeMatchedSignal).join(";");
}

function serializeMatchedFile(file: MatchedFile): string {
  const values = [file.path, file.url, file.sha];
  if (file.size !== undefined) {
    values.push(String(file.size));
  }
  return values.join("|");
}

function serializeMatchedFiles(files: readonly MatchedFile[]): string {
  return files.map(serializeMatchedFile).join(";");
}

function serializeCsvValue(field: OutputCandidateField, candidate: SearchCandidate): string {
  if (field === "matchedSignals") {
    return serializeMatchedSignals(candidate.matchedSignals);
  }

  if (field === "matchedFiles") {
    return serializeMatchedFiles(candidate.matchedFiles);
  }

  const value = candidate[field];

  if (value === null) {
    return "";
  }

  if (Array.isArray(value)) {
    return serializeStringArray(value);
  }

  return String(value);
}

function escapeCsvCell(value: string): string {
  if (!/[",\n\r]/.test(value)) {
    return value;
  }

  return `"${value.replaceAll('"', '""')}"`;
}

export function serializeOutputCsvRow(candidate: SearchCandidate, options: OutputOptions = {}): string {
  return selectOutputFields(options).map((field) => escapeCsvCell(serializeCsvValue(field, candidate))).join(",");
}

export function serializeOutputCsvHeader(options: OutputOptions = {}): string {
  return selectOutputFields(options).join(",");
}
