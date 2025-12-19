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
import { AzureAuthManager } from './AzureAuthManager';
import { AzureClient } from './AzureClient';
import { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces';

/**
 * Azure DevOps platform provider
 * Implements the IPlatformProvider interface for Azure DevOps
 */
export class AzureDevOpsProvider extends BasePlatformProvider {
  private authManager: AzureAuthManager;
  private client: AzureClient;
  private organization: string = '';
  private defaultProject?: string;
  private defaultRepository?: string;

  constructor(secretStorage: vscode.SecretStorage) {
    super('azure-devops', 'Azure DevOps', 'azure-devops');
    this.authManager = new AzureAuthManager(secretStorage);
    this.client = new AzureClient('');
  }

  /**
   * Authentication
   */
  public async authenticate(config: AuthConfig): Promise<void> {
    if (config.method !== 'pat') {
      throw new Error('Azure DevOps only supports PAT authentication');
    }

    if (!config.token) {
      throw new Error('PAT token is required');
    }

    // Extract organization from token info or config
    const organization = (config as any).organization;
    if (!organization) {
      throw new Error('Organization URL is required');
    }

    this.organization = this.authManager.normalizeOrganizationUrl(organization);

    // Validate token format
    if (!this.authManager.validateTokenFormat(config.token)) {
      throw new Error('Invalid PAT token format. Expected 52 characters.');
    }

    // Initialize client
    this.client = new AzureClient(this.organization);
    await this.client.initialize(config.token);

    // Test connection
    const isValid = await this.client.testConnection();
    if (!isValid) {
      throw new Error('Failed to connect to Azure DevOps. Please check your token and organization URL.');
    }

    // Store token
    await this.authManager.storeToken(this.organization, config.token);

    this._isAuthenticated = true;
    this.authConfig = config;

    console.log('[AzureDevOpsProvider] Authenticated successfully');
  }

  public async validateAuth(): Promise<ValidationResult> {
    if (!this._isAuthenticated) {
      return {
        valid: false,
        reason: 'Not authenticated'
      };
    }

    try {
      const user = await this.client.getCurrentUser();

      return {
        valid: true,
        user: user.displayName,
        organization: this.organization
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

    return await this.client.getCurrentUser();
  }

  /**
   * PR Operations
   */
  public async listPRs(options?: ListPROptions): Promise<PRSummary[]> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      // Get project and repository
      const { project, repository } = await this.getProjectAndRepo(options?.repository);

      // Build search criteria
      const criteria: any = {
        status: this.mapStatusToPRStatus(options?.status)
      };

      if (options?.author) {
        criteria.creatorId = options.author;
      }

      // Fetch PRs
      const azurePRs = await this.client.listPullRequests(project, repository.id, criteria);

      // Map to common format
      const prSummaries = azurePRs.map(pr => this.mapToPRSummary(pr, repository));

      // Apply pagination
      let results = prSummaries;
      if (options?.offset) {
        results = results.slice(options.offset);
      }
      if (options?.limit) {
        results = results.slice(0, options.limit);
      }

      return results;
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
      const { project, repository } = await this.getProjectAndRepo();

      const azurePR = await this.client.getPullRequest(project, repository.id, numericId);

      return this.mapToPRDetails(azurePR, repository);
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
      const { project, repository } = await this.getProjectAndRepo();

      const changes = await this.client.getPullRequestChanges(project, repository.id, numericId);

      return this.mapToFileChanges(changes.changeEntries || []);
    } catch (error) {
      this.handleError('get file changes', error);
    }
  }

  public async listRepositories(): Promise<RepositoryInfo[]> {
    if (!this._isAuthenticated) {
      throw new Error('Not authenticated');
    }

    try {
      const projects = await this.client.getProjects();
      const repositories: RepositoryInfo[] = [];

      for (const project of projects) {
        const repos = await this.client.getRepositories(project.name!);

        for (const repo of repos) {
          repositories.push({
            id: repo.id!,
            name: repo.name!,
            owner: project.name!,
            platform: 'azure-devops',
            fullPath: `${project.name}/${repo.name}`,
            url: repo.webUrl || ''
          });
        }
      }

      return repositories;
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
      const { project, repository } = await this.getProjectAndRepo();

      await this.client.postComment(project, repository.id, numericId, comment);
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
      const { project, repository } = await this.getProjectAndRepo();

      await this.client.postInlineComment(project, repository.id, numericId, comment);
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
      supportsReactions: false,
      supportsReviewStatus: true,
      supportsDraftPRs: true,
      authMethods: ['pat']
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
    return `${this.organization}/${this.defaultProject}/_git/${this.defaultRepository}/pullrequest/${numericId}`;
  }

  public parsePRUrl(url: string): string | undefined {
    // Match: https://dev.azure.com/{org}/{project}/_git/{repo}/pullrequest/{id}
    const match = url.match(/pullrequest\/(\d+)/);
    return match ? match[1] : undefined;
  }

  public dispose(): void {
    super.dispose();
    this.client.dispose();
  }

  /**
   * Set default project and repository
   */
  public setDefaults(project: string, repository: string): void {
    this.defaultProject = project;
    this.defaultRepository = repository;
  }

  /**
   * Helper: Get project and repository
   */
  private async getProjectAndRepo(repo?: RepositoryInfo): Promise<{
    project: string;
    repository: RepositoryInfo;
  }> {
    if (repo) {
      return {
        project: repo.owner,
        repository: repo
      };
    }

    if (this.defaultProject && this.defaultRepository) {
      return {
        project: this.defaultProject,
        repository: {
          id: this.defaultRepository,
          name: this.defaultRepository,
          owner: this.defaultProject,
          platform: 'azure-devops',
          fullPath: `${this.defaultProject}/${this.defaultRepository}`,
          url: ''
        }
      };
    }

    // Auto-detect from workspace
    throw new Error('No repository specified and no defaults set. Please configure a repository.');
  }

  /**
   * Mapping helpers
   */
  private mapToPRSummary(azurePR: GitPullRequest, repository: RepositoryInfo): PRSummary {
    return {
      id: azurePR.pullRequestId!.toString(),
      platformType: 'azure-devops',
      title: azurePR.title || '',
      status: this.mapStatus(azurePR.status),
      author: this.mapIdentity(azurePR.createdBy),
      repository,
      createdAt: this.parseDate(azurePR.creationDate),
      updatedAt: this.parseDate(azurePR.closedDate || azurePR.creationDate),
      url: azurePR.url || ''
    };
  }

  private mapToPRDetails(azurePR: GitPullRequest, repository: RepositoryInfo): PRDetails {
    const summary = this.mapToPRSummary(azurePR, repository);

    return {
      ...summary,
      description: azurePR.description || '',
      sourceBranch: azurePR.sourceRefName || '',
      targetBranch: azurePR.targetRefName || '',
      reviewers: (azurePR.reviewers || []).map(r => this.mapReviewer(r)),
      labels: azurePR.labels?.map(l => l.name!) || [],
      isDraft: azurePR.isDraft || false
    };
  }

  private mapToFileChanges(changeEntries: any[]): FileChange[] {
    return changeEntries
      .filter(change => change.item && !change.item.isFolder)
      .map(change => ({
        path: change.item.path,
        changeType: this.mapChangeType(change.changeType),
        originalPath: change.sourceServerItem,
        additions: 0, // Would need additional API call
        deletions: 0,
        diff: []
      }));
  }

  private mapIdentity(azureIdentity: any): Identity {
    return {
      id: azureIdentity?.id || '',
      displayName: azureIdentity?.displayName || 'Unknown',
      email: azureIdentity?.uniqueName,
      avatarUrl: azureIdentity?.imageUrl
    };
  }

  private mapReviewer(azureReviewer: any): Reviewer {
    return {
      ...this.mapIdentity(azureReviewer),
      status: this.mapReviewerStatus(azureReviewer.vote),
      isRequired: azureReviewer.isRequired || false
    };
  }

  private mapStatus(azureStatus: any): 'open' | 'merged' | 'closed' | 'abandoned' {
    switch (azureStatus) {
      case 1: return 'open'; // Active
      case 2: return 'abandoned';
      case 3: return 'merged'; // Completed
      default: return 'closed';
    }
  }

  private mapStatusToPRStatus(statuses?: ('open' | 'merged' | 'closed' | 'abandoned')[]): number {
    if (!statuses || statuses.length === 0) {
      return 1; // Active
    }

    // Return first status mapped
    const status = statuses[0];
    switch (status) {
      case 'open': return 1;
      case 'abandoned': return 2;
      case 'merged': return 3;
      default: return 1;
    }
  }

  private mapChangeType(azureChangeType: number): ChangeType {
    switch (azureChangeType) {
      case 1: return 'add';
      case 2: return 'edit';
      case 4: return 'delete';
      case 8: return 'rename';
      default: return 'edit';
    }
  }

  private mapReviewerStatus(vote: number): 'pending' | 'approved' | 'rejected' | 'commented' {
    switch (vote) {
      case 10: return 'approved';
      case -10: return 'rejected';
      case 5: return 'approved'; // Approved with suggestions
      case -5: return 'rejected'; // Waiting for author
      default: return 'pending';
    }
  }
}
