import {
  PlatformType,
  AuthConfig,
  ValidationResult,
  PRSummary,
  PRDetails,
  FileChange,
  Comment,
  InlineComment,
  PlatformCapabilities,
  ListPROptions,
  RepositoryInfo
} from './types';

/**
 * Core interface that all platform providers must implement
 * This abstraction allows the extension to work with multiple platforms
 * (Azure DevOps, GitHub, GitLab, Bitbucket) through a unified interface
 */
export interface IPlatformProvider {
  /**
   * Platform identification
   */
  readonly platformType: PlatformType;
  readonly displayName: string;
  readonly iconName: string; // Codicon name for UI

  /**
   * Authentication
   */

  /**
   * Authenticate with the platform
   * @param config Authentication configuration (PAT, OAuth, etc.)
   * @throws Error if authentication fails
   */
  authenticate(config: AuthConfig): Promise<void>;

  /**
   * Validate current authentication
   * @returns Validation result with user info if valid
   */
  validateAuth(): Promise<ValidationResult>;

  /**
   * Check if currently authenticated
   */
  isAuthenticated(): boolean;

  /**
   * Get current authenticated user
   */
  getCurrentUser(): Promise<{ id: string; displayName: string; email?: string }>;

  /**
   * PR Operations
   */

  /**
   * List pull requests based on options
   * @param options Filtering and pagination options
   * @returns List of PR summaries
   */
  listPRs(options?: ListPROptions): Promise<PRSummary[]>;

  /**
   * Get detailed information about a specific PR
   * @param prId Pull request ID (string or number depending on platform)
   * @returns Complete PR details
   */
  getPRDetails(prId: string | number): Promise<PRDetails>;

  /**
   * Get all file changes in a PR
   * @param prId Pull request ID
   * @returns List of file changes with diffs
   */
  getFileChanges(prId: string | number): Promise<FileChange[]>;

  /**
   * Get file content from a PR (current version in the PR)
   * @param prId Pull request ID
   * @param filePath Path to the file
   * @returns File content as string
   */
  getFileContent?(prId: string | number, filePath: string): Promise<string>;

  /**
   * Get original file content from the target branch
   * @param prId Pull request ID
   * @param filePath Path to the file
   * @returns Original file content as string
   */
  getFileContentOriginal?(prId: string | number, filePath: string): Promise<string>;

  /**
   * Get list of repositories accessible to the user
   * @returns List of repositories
   */
  listRepositories(): Promise<RepositoryInfo[]>;

  /**
   * Comment Operations (Optional - Phase 2 feature)
   * Not all platforms may support all comment features initially
   */

  /**
   * Post a general comment on the PR
   * @param prId Pull request ID
   * @param comment Comment to post
   */
  postComment?(prId: string | number, comment: Comment): Promise<void>;

  /**
   * Post an inline comment on a specific file and line
   * @param prId Pull request ID
   * @param comment Inline comment with file and line info
   */
  postInlineComment?(prId: string | number, comment: InlineComment): Promise<void>;

  /**
   * Update PR status or merge
   */
  updatePRStatus?(
    prId: string | number,
    status: 'approved' | 'rejected' | 'merged'
  ): Promise<void>;

  /**
   * Capabilities
   */

  /**
   * Get platform capabilities
   * Used by UI to show/hide features based on what the platform supports
   */
  getCapabilities(): PlatformCapabilities;

  /**
   * Utility Methods
   */

  /**
   * Test connection to the platform
   * @returns true if connection is successful
   */
  testConnection(): Promise<boolean>;

  /**
   * Get the web URL for a PR
   * @param prId Pull request ID
   * @returns URL string
   */
  getPRUrl(prId: string | number): string;

  /**
   * Parse a PR URL to extract PR ID
   * @param url PR URL
   * @returns PR ID if valid, undefined otherwise
   */
  parsePRUrl(url: string): string | undefined;

  /**
   * Cleanup resources (e.g., API clients)
   */
  dispose(): void;
}
