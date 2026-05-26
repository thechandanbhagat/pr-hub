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
   * Initialize connection with a bearer token (e.g. from az CLI)
   */
  public async initializeWithBearerToken(orgUrl: string, token: string): Promise<void> {
    try {
      this.organization = orgUrl;
      const authHandler = azdev.getBearerHandler(token);
      this.connection = new azdev.WebApi(this.organization, authHandler);
      this.gitApi = await this.connection.getGitApi();

      console.log('[AzureClient] Initialized with bearer token for:', this.organization);
    } catch (error) {
      console.error('[AzureClient] Bearer initialization failed:', error);
      throw new Error(`Failed to initialize Azure DevOps client with bearer token: ${error}`);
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
      // Get PR iterations with commit info
      const iterations = await this.gitApi.getPullRequestIterations(
        repositoryId,
        pullRequestId,
        project,
        true // includeCommits
      );

      if (iterations.length === 0) {
        return { changeEntries: [], fileStats: {} };
      }

      // Get the latest iteration
      const latestIteration = iterations[iterations.length - 1];

      console.log('[AzureClient] Latest iteration:', JSON.stringify(latestIteration, null, 2));

      // Get changes for the latest iteration
      const changes = await this.gitApi.getPullRequestIterationChanges(
        repositoryId,
        pullRequestId,
        latestIteration.id!,
        project,
        undefined, // top
        undefined, // skip
        undefined  // compareTo - undefined means compare to base
      );

      console.log('[AzureClient] Change entries count:', changes.changeEntries?.length || 0);
      
      // Log a sample change to see structure
      if (changes.changeEntries && changes.changeEntries.length > 0) {
        console.log('[AzureClient] Sample change entry:', JSON.stringify(changes.changeEntries[0], null, 2));
      }

      return changes;
    } catch (error) {
      console.error('[AzureClient] Error getting PR changes:', error);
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
        // lastMergeSourceCommit is the correct field for the PR's source HEAD commit
        commitId = prAny.lastMergeSourceCommit?.commitId || '';
        branchName = prAny.sourceRefName || '';
      } else {
        // Get from target branch (original/base version)
        // lastMergeTargetCommit is the correct field for the PR's target HEAD commit
        commitId = prAny.lastMergeTargetCommit?.commitId || '';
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
          undefined,   // scopePath
          undefined,   // recursionLevel
          undefined,   // includeContentMetadata
          undefined,   // latestProcessedChange
          undefined,   // download
          versionDescriptor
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
            const blobStream = await this.gitApi.getBlobContent(
              repositoryId,
              item.objectId,
              project
            );

            // getBlobContent returns a NodeJS.ReadableStream — consume it into a string
            const content = await new Promise<string>((resolve, reject) => {
              const chunks: Buffer[] = [];
              (blobStream as any).on('data', (chunk: Buffer | string) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
              });
              (blobStream as any).on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
              (blobStream as any).on('error', reject);
            });

            return content;
          } catch (blobError) {
            console.warn(`[AzureClient] Failed to get blob content for ${normalizedPath}:`, blobError);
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
   * Get pull request commits
   */
  public async getPullRequestCommits(
    project: string,
    repositoryId: string,
    pullRequestId: number
  ): Promise<any[]> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      const commits = await this.gitApi.getPullRequestCommits(
        repositoryId,
        pullRequestId,
        project
      );

      console.log('[AzureClient] PR commits retrieved:', commits?.length || 0);
      return commits || [];
    } catch (error) {
      console.error('[AzureClient] Failed to get commits:', error);
      throw new Error(`Failed to get pull request commits: ${error}`);
    }
  }

  /**
   * Get file diff between two commits
   */
  public async getFileDiff(
    project: string,
    repositoryId: string,
    pullRequestId: number,
    filePath: string
  ): Promise<any> {
    if (!this.gitApi) {
      throw new Error('Client not initialized');
    }

    try {
      // Get iterations to find the base and target commits
      const iterations = await this.gitApi.getPullRequestIterations(
        repositoryId,
        pullRequestId,
        project,
        true // includeCommits
      );

      if (!iterations || iterations.length === 0) {
        return null;
      }

      const latestIteration = iterations[iterations.length - 1];
      
      // Get the diff for this file in the iteration
      const changes = await this.gitApi.getPullRequestIterationChanges(
        repositoryId,
        pullRequestId,
        latestIteration.id!,
        project
      );

      // Find the specific file change
      const fileChange = changes.changeEntries?.find((change: any) => {
        const path = change.item?.path || change.originalPath;
        return path === filePath || path === '/' + filePath;
      });

      console.log('[AzureClient] File diff for', filePath, ':', fileChange ? 'found' : 'not found');
      return fileChange;
    } catch (error) {
      console.error('[AzureClient] Failed to get file diff:', error);
      return null;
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
