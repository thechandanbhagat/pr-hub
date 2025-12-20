import * as vscode from 'vscode';
import { BasePlatformProvider } from '../base/BasePlatformProvider';
import {
  AuthConfig,
  ValidationResult,
  PRSummary,
  PRDetails,
  FileChange,
  Comment,
  InlineComment,
  PlatformCapabilities,
  ListPROptions,
  RepositoryInfo,
  Identity,
  Reviewer,
  ChangeType
} from '../base/types';
import { GitHubAuthManager } from './GitHubAuthManager';
import { GitHubClient } from './GitHubClient';

/**
 * GitHub platform provider
 * Implements IPlatformProvider for GitHub
 */
export class GitHubProvider extends BasePlatformProvider {
  private authManager: GitHubAuthManager;
  private client: GitHubClient;
  private defaultOwner?: string;
  private defaultRepo?: string;

  constructor(secretStorage: vscode.SecretStorage, globalState?: vscode.Memento) {
    super('github', 'GitHub', 'github');
    this.authManager = new GitHubAuthManager(secretStorage, globalState);
    this.client = new GitHubClient();
  }

  /**
   * Restore authentication from stored credentials
   */
  public async restoreAuth(): Promise<boolean> {
    try {
      const storedAuth = await this.authManager.getAuth();
      if (!storedAuth || !storedAuth.token) {
        return false;
      }

      // Check if OAuth token is expired
      if (storedAuth.method === 'oauth' && this.authManager.isTokenExpired(storedAuth.expiresAt)) {
        console.log('[GitHubProvider] OAuth token expired, cannot restore');
        return false;
      }

      // Initialize client with stored token
      this.client.initialize(storedAuth.token);

      // Test connection
      const isValid = await this.client.testConnection();
      if (isValid) {
        this._isAuthenticated = true;
        this.authConfig = storedAuth;
        console.log('[GitHubProvider] Authentication restored');
        return true;
      }

      return false;
    } catch (error) {
      console.error('[GitHubProvider] Failed to restore auth:', error);
      return false;
    }
  }

  /**
   * Authentication
   */
  public async authenticate(config: AuthConfig): Promise<void> {
    console.log('[GitHubProvider] authenticate() called');

    if (config.method === 'oauth') {
      // OAuth will be implemented in Phase 4
      throw new Error('OAuth authentication not yet implemented for GitHub');
    }

    if (!config.token) {
      throw new Error('Token is required');
    }

    // Validate PAT format
    if (!this.authManager.validatePATFormat(config.token)) {
      throw new Error('Invalid GitHub PAT format. Expected ghp_... or github_pat_...');
    }

    // Initialize client
    this.client.initialize(config.token);

    // Test connection
    const isValid = await this.client.testConnection();
    if (!isValid) {
      throw new Error('Failed to authenticate with GitHub. Please check your token.');
    }

    // Store auth
    console.log('[GitHubProvider] Calling storeAuth...');
    try {
      await this.authManager.storeAuth(config);
      console.log('[GitHubProvider] ✅ storeAuth completed successfully');
    } catch (error) {
      console.error('[GitHubProvider] ❌ storeAuth failed:', error);
      throw error;
    }

    this._isAuthenticated = true;
    this.authConfig = config;

    console.log('[GitHubProvider] Authenticated successfully');
  }

  public async validateAuth(): Promise<ValidationResult> {
    if (!this._isAuthenticated) {
      return {
        valid: false,
        reason: 'Not authenticated'
      };
    }

    try {
      const user = await this.client.getAuthenticatedUser();

      return {
        valid: true,
        user: user.login,
        organization: user.company || undefined
      };
    } catch (error: any) {
      return {
        valid: false,
        reason: `Authentication validation failed: ${error.message}`
      };
    }
  }

  public async getCurrentUser(): Promise<{ id: string; displayName: string; email?: string }> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    const user = await this.client.getAuthenticatedUser();

    return {
      id: user.id.toString(),
      displayName: user.login,
      email: user.email || undefined
    };
  }

  /**
   * PR Operations
   */
  public async listPRs(options?: ListPROptions): Promise<PRSummary[]> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const { owner, repo } = this.getOwnerRepo(options?.repository);

      // Map status
      const state = this.mapStatusToGitHubState(options?.status);

      // Fetch PRs
      const githubPRs = await this.client.listPullRequests(
        owner,
        repo,
        state,
        1,
        options?.limit || 30
      );

      // Map to common format
      const repository: RepositoryInfo = {
        id: `${owner}/${repo}`,
        name: repo,
        owner,
        platform: 'github',
        fullPath: `${owner}/${repo}`,
        url: `https://github.com/${owner}/${repo}`
      };

      return githubPRs.map(pr => this.mapToPRSummary(pr, repository));
    } catch (error) {
      this.handleError('list PRs', error);
    }
  }

  public async getPRDetails(prId: string | number): Promise<PRDetails> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      const githubPR = await this.client.getPullRequest(owner, repo, numericId);

      const repository: RepositoryInfo = {
        id: `${owner}/${repo}`,
        name: repo,
        owner,
        platform: 'github',
        fullPath: `${owner}/${repo}`,
        url: `https://github.com/${owner}/${repo}`
      };

      return this.mapToPRDetails(githubPR, repository);
    } catch (error) {
      this.handleError('get PR details', error);
    }
  }

  public async getFileChanges(prId: string | number): Promise<FileChange[]> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      const files = await this.client.getPullRequestFiles(owner, repo, numericId);

      return files.map(file => this.mapToFileChange(file));
    } catch (error) {
      this.handleError('get file changes', error);
    }
  }

  public async getFileContent(prId: string | number, filePath: string): Promise<string> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      // Get PR details to find the head commit
      const pr = await this.client.getPullRequest(owner, repo, numericId);
      const headSha = pr.head.sha;

      // Normalize file path - remove leading slash for GitHub API
      const normalizedPath = filePath.startsWith('/') ? filePath.slice(1) : filePath;

      // Fetch file content from the PR's source branch
      const content = await this.client.getFileContent(owner, repo, normalizedPath, headSha);
      return content;
    } catch (error) {
      this.handleError('get file content', error);
    }
  }

  public async getFileContentOriginal(prId: string | number, filePath: string): Promise<string> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      // Get PR details to find the base commit
      const pr = await this.client.getPullRequest(owner, repo, numericId);
      const baseSha = pr.base.sha;

      // Normalize file path - remove leading slash for GitHub API
      const normalizedPath = filePath.startsWith('/') ? filePath.slice(1) : filePath;

      // Fetch file content from the target branch
      const content = await this.client.getFileContent(owner, repo, normalizedPath, baseSha);
      return content;
    } catch (error) {
      this.handleError('get original file content', error);
    }
  }

  public async listRepositories(): Promise<RepositoryInfo[]> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const repos = await this.client.listUserRepositories(1, 100);

      return repos.map(repo => ({
        id: repo.id.toString(),
        name: repo.name,
        owner: repo.owner.login,
        platform: 'github' as const,
        fullPath: `${repo.owner.login}/${repo.name}`,
        url: repo.html_url
      }));
    } catch (error) {
      this.handleError('list repositories', error);
    }
  }

  /**
   * Comment Operations
   */
  public async postComment(prId: string | number, comment: Comment): Promise<void> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      await this.client.createComment(owner, repo, numericId, comment.content);
    } catch (error) {
      this.handleError('post comment', error);
    }
  }

  public async postInlineComment(prId: string | number, comment: InlineComment): Promise<void> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
      const { owner, repo } = this.getOwnerRepo();

      // Get PR to get the latest commit SHA
      const pr = await this.client.getPullRequest(owner, repo, numericId);

      await this.client.createReviewComment(
        owner,
        repo,
        numericId,
        comment.content,
        comment.filePath,
        comment.line,
        pr.head.sha,
        comment.side === 'left' ? 'LEFT' : 'RIGHT'
      );
    } catch (error) {
      this.handleError('post inline comment', error);
    }
  }

  /**
   * Capabilities
   */
  public getCapabilities(): PlatformCapabilities {
    return {
      supportsCommentPosting: true,
      supportsInlineComments: true,
      supportsThreads: true,
      supportsReactions: true,
      supportsReviewStatus: true,
      supportsDraftPRs: true,
      authMethods: ['pat', 'oauth']
    };
  }

  /**
   * Utility Methods
   */
  public async testConnection(): Promise<boolean> {
    return await this.client.testConnection();
  }

  public getPRUrl(prId: string | number): string {
    const numericId = typeof prId === 'string' ? parseInt(prId, 10) : prId;
    const { owner, repo } = this.getOwnerRepo();
    return `https://github.com/${owner}/${repo}/pull/${numericId}`;
  }

  public parsePRUrl(url: string): string | undefined {
    // Match: https://github.com/{owner}/{repo}/pull/{number}
    const match = url.match(/github\.com\/[^\/]+\/[^\/]+\/pull\/(\d+)/);
    return match ? match[1] : undefined;
  }

  public dispose(): void {
    super.dispose();
    this.client.dispose();
  }

  /**
   * Set default owner and repo
   */
  public setDefaults(owner: string, repo: string): void {
    this.defaultOwner = owner;
    this.defaultRepo = repo;
  }

  /**
   * Helper: Get owner and repo
   */
  private getOwnerRepo(repo?: RepositoryInfo): { owner: string; repo: string } {
    if (repo) {
      return {
        owner: repo.owner,
        repo: repo.name
      };
    }

    if (this.defaultOwner && this.defaultRepo) {
      return {
        owner: this.defaultOwner,
        repo: this.defaultRepo
      };
    }

    throw new Error('No repository specified and no defaults set. Please configure a repository.');
  }

  /**
   * Mapping helpers
   */
  private mapToPRSummary(githubPR: any, repository: RepositoryInfo): PRSummary {
    return {
      id: githubPR.number.toString(),
      platformType: 'github',
      title: githubPR.title,
      status: this.mapStatus(githubPR.state, githubPR.merged_at),
      author: this.mapIdentity(githubPR.user),
      repository,
      createdAt: new Date(githubPR.created_at),
      updatedAt: new Date(githubPR.updated_at),
      url: githubPR.html_url
    };
  }

  private mapToPRDetails(githubPR: any, repository: RepositoryInfo): PRDetails {
    const summary = this.mapToPRSummary(githubPR, repository);

    return {
      ...summary,
      description: githubPR.body || '',
      sourceBranch: githubPR.head.ref,
      targetBranch: githubPR.base.ref,
      reviewers: (githubPR.requested_reviewers || []).map((r: any) => this.mapReviewer(r)),
      labels: (githubPR.labels || []).map((l: any) => l.name),
      isDraft: githubPR.draft || false
    };
  }

  private mapToFileChange(file: any): FileChange {
    return {
      path: file.filename,
      changeType: this.mapChangeType(file.status),
      originalPath: file.previous_filename,
      additions: file.additions,
      deletions: file.deletions,
      diff: [] // Patch parsing would go here
    };
  }

  private mapIdentity(githubUser: any): Identity {
    if (!githubUser) {
      return {
        id: '',
        displayName: 'Unknown'
      };
    }

    return {
      id: githubUser.id.toString(),
      displayName: githubUser.login,
      email: githubUser.email,
      avatarUrl: githubUser.avatar_url
    };
  }

  private mapReviewer(githubReviewer: any): Reviewer {
    return {
      ...this.mapIdentity(githubReviewer),
      status: 'pending' // GitHub doesn't include review status in PR list
    };
  }

  private mapStatus(state: string, mergedAt: string | null): 'open' | 'merged' | 'closed' | 'abandoned' {
    if (mergedAt) {
      return 'merged';
    }

    return state === 'open' ? 'open' : 'closed';
  }

  private mapStatusToGitHubState(statuses?: ('open' | 'merged' | 'closed' | 'abandoned')[]): 'open' | 'closed' | 'all' {
    if (!statuses || statuses.length === 0) {
      return 'open';
    }

    if (statuses.includes('open')) {
      return 'open';
    }

    if (statuses.includes('merged') || statuses.includes('closed')) {
      return 'closed';
    }

    return 'all';
  }

  private mapChangeType(status: string): ChangeType {
    switch (status) {
      case 'added': return 'add';
      case 'removed': return 'delete';
      case 'renamed': return 'rename';
      case 'modified':
      default:
        return 'edit';
    }
  }
}
