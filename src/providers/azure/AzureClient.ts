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

      console.log('[AzureClient] PR changes raw response:', JSON.stringify(changes, null, 2));

      return changes;
    } catch (error) {
      throw new Error(`Failed to get file changes: ${error}`);
    }
  }

  /**
   * Get file content from a PR
   */
  public async getFileContent(
    project: string,
    repositoryId: string,
    pullRequestId: number,
    filePath: string,
    version: 'current' | 'original' = 'current'
  ): Promise<string> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      // Get the PR to access commit information
      const pr = await this.gitApi.getPullRequest(repositoryId, pullRequestId, project);

      if (!pr) {
        throw new Error('Pull request not found');
      }

      let commitId: string = '';
      let branchName: string = '';

      const prAny = pr as any;

      if (version === 'current') {
        // Get from source branch (current/modified version)
        commitId = prAny.sourceRefCommit?.commitId || '';
        branchName = prAny.sourceRefName || '';
      } else {
        // Get from target branch (original/base version)
        commitId = prAny.targetRefCommit?.commitId || '';
        branchName = prAny.targetRefName || '';
      }

      // If we don't have a commit ID, try to get it from PR iterations
      if (!commitId) {
        try {
          const iterations = await this.gitApi.getPullRequestIterations(
            repositoryId,
            pullRequestId,
            project
          );

          if (iterations && iterations.length > 0) {
            if (version === 'current') {
              // Get the latest iteration (most recent commit)
              const latestIteration = iterations[iterations.length - 1];
              commitId = latestIteration.sourceRefCommit?.commitId || '';
              console.log('[AzureClient] Got commitId from iteration:', commitId);
            } else {
              // For original version, we still need the target commit
              // The PR's target commit should have been set above
              commitId = prAny.targetRefCommit?.commitId || '';
            }
          }
        } catch (iterError) {
          console.warn('[AzureClient] Could not fetch iterations:', iterError);
        }
      }

      if (!commitId && !branchName) {
        throw new Error('Could not determine commit or branch for file content');
      }

      // Normalize file path - Azure API expects path without leading slash
      const normalizedPath = filePath.startsWith('/') ? filePath.slice(1) : filePath;

      try {
        // Get the item first to find the blob ID
        console.log('[AzureClient] Fetching item:', normalizedPath, 'from', version, 'version');
        console.log('[AzureClient] Using commitId:', commitId || 'none', 'branchName:', branchName);

        // Azure DevOps API requires commit ID for getItem - branch names don't always work
        // So if we have a branchName but no commitId, we need to resolve the branch to a commit
        let versionDescriptor: any;

        if (commitId) {
          versionDescriptor = {
            versionType: 'commit',
            version: commitId
          };
        } else {
          // Use branch name, but strip the refs/heads/ prefix if present
          const cleanBranchName = branchName.replace(/^refs\/heads\//, '');
          versionDescriptor = {
            versionType: 'branch',
            version: cleanBranchName
          };
          console.log('[AzureClient] Using cleaned branch name:', cleanBranchName);
        }

        const item = await this.gitApi.getItem(
          repositoryId,
          normalizedPath,
          project,
          { versionDescriptor } as any
        );

        console.log('[AzureClient] Item retrieved:', item?.objectId, item?.path);
        console.log('[AzureClient] Full item response:', JSON.stringify(item, null, 2));

        if (!item || !item.objectId) {
          console.warn('[AzureClient] File not found or no objectId:', {
            itemExists: !!item,
            objectId: item?.objectId,
            path: item?.path,
            filePath: normalizedPath,
            version,
            commitId,
            branchName
          });
          return `// File did not exist in this version\n// Path: ${normalizedPath}`;
        }

        // Get the blob content using the object ID
        if (item.objectId) {
          try {
            console.log('[AzureClient] Fetching blob content for:', item.objectId);
            const blob = await this.gitApi.getBlobContent(
              repositoryId,
              item.objectId,
              project
            );

            console.log('[AzureClient] Blob retrieved, type:', typeof blob);

            if (blob) {
              // The blob might be returned as a string or as a stream
              if (typeof blob === 'string') {
                return blob;
              }
              // If it's a stream-like object, try to convert it
              if (blob instanceof Buffer) {
                return blob.toString('utf-8');
              }
              // Try to get the content property
              if ((blob as any).content) {
                return (blob as any).content;
              }
              console.log('[AzureClient] Blob type not recognized, returning stringified:', Object.keys(blob || {}));
              return JSON.stringify(blob, null, 2);
            }
          } catch (blobError) {
            console.warn(`[AzureClient] Failed to get blob content for ${normalizedPath}:`, blobError);
            // If blob fetch fails, return a message indicating the file exists but content couldn't be retrieved
            return `// File content could not be retrieved via API\n// This may be a limitation of the Azure DevOps API connection\n// Path: ${normalizedPath}`;
          }
        }

        console.log('[AzureClient] No object ID in item response');
        return `// File found but no object ID returned\n// Path: ${normalizedPath}`;
      } catch (error: any) {
        console.error('[AzureClient] Error fetching file:', error);
        // If file doesn't exist in this version, return empty content
        if (error.status === 404 || error.message?.includes('not found')) {
          return `// File did not exist in this version\n// Path: ${normalizedPath}`;
        }
        throw error;
      }
    } catch (error) {
      throw new Error(`Failed to get file content: ${error}`);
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
