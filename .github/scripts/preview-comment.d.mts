export declare const MARKER: string;
export declare const BOT_LOGIN: string;
export declare const CLEANUP_WORKFLOW: string;
export interface Row {
  label: string;
  resource: string;
  links: string;
  commit: string;
  updated: string;
}
export interface PreviewLink {
  label: string;
  worker: string;
  url: string;
  paths: readonly string[];
  deployedAt: string;
  note?: string;
}
export interface IssueComment {
  id: number;
  body?: string | null;
  updated_at?: string;
  user?: { login?: string } | null;
}
export interface Failure {
  pr?: string;
  site: string;
}
export interface CleanupResult {
  prs: string[];
  at: string;
  failed: Failure[];
}
export declare class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number);
}
export declare function previewRows(input: {
  sha: string;
  previews: readonly PreviewLink[];
  runUrl?: string;
}): Row[];
export declare function parseRows(comment: IssueComment | undefined): Row[];
export declare function mergeRows(
  current: readonly Row[],
  fresh: readonly Row[],
): Row[];
export declare function commentBody(
  rows: readonly Row[],
  note?: string,
): string;
export declare function removedBody(
  rows: readonly Row[],
  cleanup: {
    pr: string;
    at: string;
    failed: readonly Failure[];
    runUrl?: string;
  },
): string;
export declare function templatePreviews(
  directory: string | undefined,
): PreviewLink[];
export declare function findStickyComment(
  comments: readonly IssueComment[],
): IssueComment | undefined;
export declare function githubClient(input: {
  token: string;
  fetchImpl?: typeof fetch;
}): (url: string, init?: RequestInit) => Promise<any>;
export declare function everyPage(
  call: (url: string) => Promise<any>,
  url: string,
): Promise<any[]>;
export declare function findOpenPullRequests(input: {
  apiUrl?: string;
  repository: string;
  branch: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<number[]>;
export declare function updateComment(input: {
  apiUrl?: string;
  repository: string;
  issue: number;
  token: string;
  change: (comment: IssueComment | undefined) => string | undefined;
  removeShopComments?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ action: "created" | "updated" | "unchanged"; id?: number }>;
export declare function startCleanup(input: {
  apiUrl?: string;
  repository: string;
  token: string;
  pr: string;
  log?: (line: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<boolean>;
export declare function run(
  env: Record<string, string | undefined>,
  options?: {
    fetchImpl?: typeof fetch;
    log?: (line: string) => void;
    appendSummary?: (path: string, text: string) => void;
  },
): Promise<{
  rows: Row[];
  comments: { pr: number; action: string; id?: number }[];
}>;
export declare function runRemoved(
  env: Record<string, string | undefined>,
  options?: { fetchImpl?: typeof fetch; log?: (line: string) => void },
): Promise<void>;
