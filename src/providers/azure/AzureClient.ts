import * as azdev from 'azure-devops-node-api';
import { GitApi } from 'azure-devops-node-api/GitApi';
import {
  GitPullRequest,
  GitPullRequestSearchCriteria,
  PullRequestStatus,
  GitPullRequestCommentThread
} from 'azure-devops-node-api/interfaces/GitInterfaces';
import { PRDetails, FileChange, Comment, InlineComment, DiffHunk, DiffLine } from '../base/types';

/**
 * Azure DevOps API client
 * Wraps the official Azure DevOps Node API
 */
export class AzureClient {
  private connection?: azdev.WebApi;
  private gitApi?: GitApi;
  private organization: string;

  constructor(organization: string) {
    this.organization = organization;
  }

  /**
   * Initialize connection with PAT token
   */
  public async initialize(token: string): Promise<void> {
    try {
      const authHandler = azdev.getPersonalAccessTokenHandler(token);
      this.connection = new azdev.WebApi(this.organization, authHandler);
      this.gitApi = await this.connection.getGitApi();

      console.log('[AzureClient] Initialized for:', this.organization);
    } catch (error) {
      console.error('[AzureClient] Initialization failed:', error);
      throw new Error(`Failed to initialize Azure DevOps client: ${error}`);
    }
  }

  /**
   * Test connection
   */
  public async testConnection(): Promise<boolean> {
    if (!this.connection) {
      return false;
    }

    try {
      const coreApi = await this.connection.getCoreApi();
      await coreApi.getProjects();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get current user
   */
  public async getCurrentUser(): Promise<{ id: string; displayName: string; email?: string }> {
    if (!this.connection) {
      throw new Error('Client not initialized');
    }

    try {
      // Use projects API to verify authentication
      const coreApi = await this.connection.getCoreApi();
      const projects = await coreApi.getProjects();

      // Return minimal user info
      // Note: Azure DevOps doesn't have a simple "get current user" API
      return {
        id: 'authenticated',
        displayName: 'Authenticated User',
        email: undefined
      };
    } catch (error) {
      throw new Error(`Failed to get current user: ${error}`);
    }
  }

  /**
   * List pull requests
   */
  public async listPullRequests(
    project: string,
    repositoryId: string,
    criteria?: GitPullRequestSearchCriteria
  ): Promise<GitPullRequest[]> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const prs = await this.gitApi.getPullRequests(
        repositoryId,
        criteria || { status: PullRequestStatus.Active },
        project
      );

      return prs;
    } catch (error) {
      throw new Error(`Failed to list pull requests: ${error}`);
    }
  }

  /**
   * Get pull request details
   */
  public async getPullRequest(
    project: string,
    repositoryId: string,
    pullRequestId: number
  ): Promise<GitPullRequest> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const pr = await this.gitApi.getPullRequest(repositoryId, pullRequestId, project);
      return pr;
    } catch (error) {
      throw new Error(`Failed to get pull request: ${error}`);
    }
  }

  /**
   * Get pull request file changes
   */
  public async getPullRequestChanges(
    project: string,
    repositoryId: string,
    pullRequestId: number
  ): Promise<any> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      // Get PR iterations (commits)
      const iterations = await this.gitApi.getPullRequestIterations(
        repositoryId,
        pullRequestId,
        project
      );

      if (iterations.length === 0) {
        return { changeEntries: [] };
      }

      // Get latest iteration
      const latestIteration = iterations[iterations.length - 1];

      // Get changes for this iteration
      const changes = await this.gitApi.getPullRequestIterationChanges(
        repositoryId,
        pullRequestId,
        latestIteration.id!,
        project
      );

      return changes;
    } catch (error) {
      throw new Error(`Failed to get file changes: ${error}`);
    }
  }

  /**
   * Post a comment on a pull request
   */
  public async postComment(
    project: string,
    repositoryId: string,
    pullRequestId: number,
    comment: Comment
  ): Promise<void> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const thread: GitPullRequestCommentThread = {
        comments: [
          {
            content: comment.content,
            commentType: 1 // Text
          }
        ],
        status: 1 // Active
      };

      await this.gitApi.createThread(thread, repositoryId, pullRequestId, project);
    } catch (error) {
      throw new Error(`Failed to post comment: ${error}`);
    }
  }

  /**
   * Post an inline comment on a specific file and line
   */
  public async postInlineComment(
    project: string,
    repositoryId: string,
    pullRequestId: number,
    comment: InlineComment
  ): Promise<void> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const thread: GitPullRequestCommentThread = {
        comments: [
          {
            content: comment.content,
            commentType: 1 // Text
          }
        ],
        status: 1, // Active
        threadContext: {
          filePath: comment.filePath,
          rightFileStart: {
            line: comment.line,
            offset: 1
          },
          rightFileEnd: {
            line: comment.line,
            offset: 999
          }
        }
      };

      await this.gitApi.createThread(thread, repositoryId, pullRequestId, project);
    } catch (error) {
      throw new Error(`Failed to post inline comment: ${error}`);
    }
  }

  /**
   * Get repositories in a project
   */
  public async getRepositories(project: string): Promise<any[]> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const repos = await this.gitApi.getRepositories(project);
      return repos;
    } catch (error) {
      throw new Error(`Failed to get repositories: ${error}`);
    }
  }

  /**
   * Get all projects
   */
  public async getProjects(): Promise<any[]> {
    if (!this.connection) {
      throw new Error('Client not initialized');
    }

    try {
      const coreApi = await this.connection.getCoreApi();
      const projects = await coreApi.getProjects();
      return projects;
    } catch (error) {
      throw new Error(`Failed to get projects: ${error}`);
    }
  }

  /**
   * Dispose connection
   */
  public dispose(): void {
    this.connection = undefined;
    this.gitApi = undefined;
  }
}
