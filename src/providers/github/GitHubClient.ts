import { Octokit } from '@octokit/rest';
import type { RestEndpointMethodTypes } from '@octokit/rest';

type PullRequest = RestEndpointMethodTypes['pulls']['get']['response']['data'];
type PullRequestFile = RestEndpointMethodTypes['pulls']['listFiles']['response']['data'][0];
type Repository = RestEndpointMethodTypes['repos']['get']['response']['data'];
type User = RestEndpointMethodTypes['users']['getAuthenticated']['response']['data'];

/**
 * GitHub API client using Octokit
 */
export class GitHubClient {
  private octokit?: Octokit;

  /**
   * Initialize with token
   */
  public initialize(token: string): void {
    this.octokit = new Octokit({
      auth: token
    });

    console.log('[GitHubClient] Initialized');
  }

  /**
   * Test connection
   */
  public async testConnection(): Promise<boolean> {
    if (!this.octokit) {
      return false;
    }

    try {
      await this.octokit.users.getAuthenticated();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get authenticated user
   */
  public async getAuthenticatedUser(): Promise<User> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.users.getAuthenticated();
    return data;
  }

  /**
   * List pull requests
   */
  public async listPullRequests(
    owner: string,
    repo: string,
    state: 'open' | 'closed' | 'all' = 'open',
    page: number = 1,
    perPage: number = 30
  ): Promise<PullRequest[]> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.pulls.list({
      owner,
      repo,
      state,
      page,
      per_page: perPage,
      sort: 'updated',
      direction: 'desc'
    });

    return data as PullRequest[];
  }

  /**
   * Get pull request details
   */
  public async getPullRequest(owner: string, repo: string, pullNumber: number): Promise<PullRequest> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.pulls.get({
      owner,
      repo,
      pull_number: pullNumber
    });

    return data;
  }

  /**
   * Get pull request files
   */
  public async getPullRequestFiles(
    owner: string,
    repo: string,
    pullNumber: number
  ): Promise<PullRequestFile[]> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.pulls.listFiles({
      owner,
      repo,
      pull_number: pullNumber
    });

    return data;
  }

  /**
   * Get file content from a specific commit
   */
  public async getFileContent(
    owner: string,
    repo: string,
    filePath: string,
    ref: string = 'HEAD'
  ): Promise<string> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    try {
      const { data } = await this.octokit.repos.getContent({
        owner,
        repo,
        path: filePath,
        ref
      });

      if (Array.isArray(data)) {
        throw new Error('Path is a directory, not a file');
      }

      // Handle different file types
      if ('content' in data && data.type === 'file') {
        // Decode base64 content
        const content = Buffer.from(data.content, 'base64').toString('utf-8');
        return content;
      }

      throw new Error('Cannot read file content');
    } catch (error: any) {
      if (error.status === 404) {
        throw new Error(`File not found: ${filePath}`);
      }
      throw error;
    }
  }

  /**
   * Create a comment on a pull request
   */
  public async createComment(
    owner: string,
    repo: string,
    pullNumber: number,
    body: string
  ): Promise<void> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    await this.octokit.issues.createComment({
      owner,
      repo,
      issue_number: pullNumber,
      body
    });
  }

  /**
   * Create a review comment (inline comment)
   * Note: GitHub requires commit_id for review comments
   */
  public async createReviewComment(
    owner: string,
    repo: string,
    pullNumber: number,
    body: string,
    path: string,
    line: number,
    commitId: string,
    side: 'LEFT' | 'RIGHT' = 'RIGHT'
  ): Promise<void> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    await this.octokit.pulls.createReviewComment({
      owner,
      repo,
      pull_number: pullNumber,
      commit_id: commitId,
      body,
      path,
      line,
      side
    });
  }

  /**
   * Search pull requests involving the authenticated user across all repositories.
   * Uses GitHub's search API with involves:@me to capture authored, assigned, and review-requested PRs.
   */
  public async searchPullRequests(
    state: 'open' | 'closed' | 'all' = 'open',
    perPage: number = 100
  ): Promise<any[]> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const stateFilter = state !== 'all' ? ` state:${state}` : '';
    const query = `is:pr${stateFilter} involves:@me`;

    const { data } = await this.octokit.search.issuesAndPullRequests({
      q: query,
      sort: 'updated',
      order: 'desc',
      per_page: Math.min(perPage, 100) // GitHub search API caps at 100
    });

    return data.items;
  }

  /**
   * List user's repositories
   */
  public async listUserRepositories(page: number = 1, perPage: number = 30): Promise<Repository[]> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.repos.listForAuthenticatedUser({
      page,
      per_page: perPage,
      sort: 'updated',
      direction: 'desc'
    });

    return data as Repository[];
  }

  /**
   * Get a specific repository
   */
  public async getRepository(owner: string, repo: string): Promise<Repository> {
    if (!this.octokit) {
      throw new Error('Client not initialized');
    }

    const { data } = await this.octokit.repos.get({
      owner,
      repo
    });

    return data;
  }

  /**
   * Parse owner and repo from various formats
   */
  public static parseOwnerRepo(input: string): { owner: string; repo: string } | null {
    // Handle formats: "owner/repo", "https://github.com/owner/repo", etc.
    const match = input.match(/(?:github\.com\/)?([^\/]+)\/([^\/\s]+)/);

    if (!match) {
      return null;
    }

    return {
      owner: match[1],
      repo: match[2].replace(/\.git$/, '')
    };
  }

  /**
   * Dispose client
   */
  public dispose(): void {
    this.octokit = undefined;
  }
}
