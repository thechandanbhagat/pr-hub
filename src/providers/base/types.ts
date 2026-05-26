/**
 * Common types shared across all platform providers
 */

export type PlatformType = 'azure-devops' | 'github' | 'gitlab' | 'bitbucket';

export type PRStatus = 'open' | 'merged' | 'closed' | 'abandoned';

export type ChangeType = 'add' | 'edit' | 'delete' | 'rename';

export type DiffLineType = 'context' | 'add' | 'delete';

export type CommentType = 'general' | 'inline';

export type ReviewSeverity = 'error' | 'warning' | 'info';

export type SyncStatus = 'fresh' | 'stale' | 'outdated' | 'error';

export type WatchStatus = 'unwatched' | 'watching';

export type AuthMethod = 'pat' | 'oauth' | 'app-password' | 'cli';

/**
 * Common identity information
 */
export interface Identity {
  id: string;
  displayName: string;
  email?: string;
  avatarUrl?: string;
}

/**
 * Repository information
 */
export interface RepositoryInfo {
  id: string;
  name: string;
  owner: string;
  platform: PlatformType;
  fullPath: string; // e.g., "owner/repo" or "org/project/repo"
  url: string;
}

/**
 * Pull Request summary (for lists)
 */
export interface PRSummary {
  id: string;
  platformType: PlatformType;
  title: string;
  status: PRStatus;
  author: Identity;
  repository: RepositoryInfo;
  createdAt: Date;
  updatedAt: Date;
  url: string;
}

/**
 * Commit information
 */
export interface Commit {
  id: string;
  message: string;
  author: Identity;
  timestamp: Date;
  url?: string;
}

/**
 * Full Pull Request details
 */
export interface PRDetails extends PRSummary {
  description: string;
  sourceBranch: string;
  targetBranch: string;
  reviewers: Reviewer[];
  labels?: string[];
  isDraft?: boolean;
  commits?: Commit[];
}

/**
 * Reviewer information
 */
export interface Reviewer extends Identity {
  status?: 'pending' | 'approved' | 'rejected' | 'commented';
  isRequired?: boolean;
}

/**
 * File change in a PR
 */
export interface FileChange {
  path: string;
  changeType: ChangeType;
  originalPath?: string; // For renames
  additions: number;
  deletions: number;
  diff?: DiffHunk[];
  content?: string; // Full file content if needed
}

/**
 * A hunk of diff
 */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
  header?: string;
}

/**
 * A single line in a diff
 */
export interface DiffLine {
  type: DiffLineType;
  oldLineNumber?: number;
  newLineNumber?: number;
  content: string;
}

/**
 * Comment on a PR
 */
export interface Comment {
  id?: string;
  content: string;
  author?: Identity;
  createdAt?: Date;
  updatedAt?: Date;
  type: CommentType;
}

/**
 * Inline comment on specific file/line
 */
export interface InlineComment extends Comment {
  filePath: string;
  line: number;
  side?: 'left' | 'right'; // For diff context
}

/**
 * Review issue found by AI
 */
export interface ReviewIssue {
  severity: ReviewSeverity;
  line: number;
  message: string;
  category: string;
  suggestedFix?: string;
}

/**
 * Review result for a single file
 */
export interface FileReview {
  file: FileChange;
  issues: ReviewIssue[];
  suggestions: string[];
}

/**
 * Complete PR review
 */
export interface PRReview {
  prId: string;
  platformType: PlatformType;
  fileReviews: FileReview[];
  summary: string;
  stats: ReviewStats;
  reviewedAt: Date;
}

/**
 * Review statistics
 */
export interface ReviewStats {
  totalIssues: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  filesReviewed: number;
}

/**
 * Platform capabilities
 */
export interface PlatformCapabilities {
  supportsCommentPosting: boolean;
  supportsInlineComments: boolean;
  supportsThreads: boolean;
  supportsReactions: boolean;
  supportsReviewStatus: boolean;
  supportsDraftPRs: boolean;
  authMethods: AuthMethod[];
}

/**
 * Authentication configuration
 */
export interface AuthConfig {
  method: AuthMethod;
  token?: string;
  username?: string;
  password?: string;
  refreshToken?: string;
  expiresAt?: Date;
}

/**
 * Options for listing PRs
 */
export interface ListPROptions {
  repository?: RepositoryInfo;
  status?: PRStatus[];
  author?: string;
  limit?: number;
  offset?: number;
}

/**
 * Review context for AI
 */
export interface ReviewContext {
  prTitle: string;
  prDescription: string;
  language: string;
  relatedFiles?: string[];
}

/**
 * Cached PR data
 */
export interface CachedPR {
  // Metadata
  platformType: PlatformType;
  prId: string;

  // Cached data
  details: PRDetails;
  files: FileChange[];

  // Cache metadata
  cachedAt: Date;
  lastSyncedAt: Date;
  lastModifiedAt?: Date; // From API
  syncStatus: SyncStatus;

  // Sync policy
  watchStatus: WatchStatus;
}

/**
 * Cache configuration
 */
export interface CacheConfig {
  enabled: boolean;
  strategy: 'manual' | 'auto-sync' | 'hybrid';
  autoSyncInterval: number; // minutes
  maxCacheSize: number; // MB
  cacheRetention: number; // days
  showCacheIndicators: boolean;
}

/**
 * Platform configuration
 */
export interface PlatformConfig {
  enabled: boolean;
  [key: string]: any; // Platform-specific settings
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  reason?: string;
  user?: string;
  organization?: string;
  scopes?: string[];
}
