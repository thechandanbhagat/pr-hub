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
  private defaultRepositoryInfo?: RepositoryInfo;

  constructor(secretStorage: vscode.SecretStorage, globalState?: vscode.Memento) {
    super('azure-devops', 'Azure DevOps', 'azure-devops');
    this.authManager = new AzureAuthManager(secretStorage, globalState);
    this.client = new AzureClient('');
  }

  /**
   * Restore authentication from stored credentials
   */
  public async restoreAuth(): Promise<boolean> {
    try {
      console.log('[AzureDevOpsProvider] Attempting to restore authentication...');

      // Try to get stored organization from workspace state
      const storedOrg = await this.authManager.getStoredOrganization();
      console.log('[AzureDevOpsProvider] Retrieved stored organization:', storedOrg);

      if (!storedOrg) {
        console.log('[AzureDevOpsProvider] No stored organization found');
        return false;
      }

      const token = await this.authManager.getToken(storedOrg);
      console.log('[AzureDevOpsProvider] Retrieved token:', token ? 'YES (length: ' + token.length + ')' : 'NO');

      if (!token) {
        console.log('[AzureDevOpsProvider] No token found for organization:', storedOrg);
        return false;
      }

      // Re-authenticate
      this.organization = storedOrg;
      this.client = new AzureClient(this.organization);
      await this.client.initialize(token);

      const isValid = await this.client.testConnection();
      console.log('[AzureDevOpsProvider] Connection test result:', isValid);

      if (isValid) {
        this._isAuthenticated = true;
        console.log('[AzureDevOpsProvider] Authentication restored successfully');
        return true;
      }

      console.log('[AzureDevOpsProvider] Connection test failed');
      return false;
    } catch (error) {
      console.error('[AzureDevOpsProvider] Failed to restore auth:', error);
      return false;
    }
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
    console.log('[AzureDevOpsProvider] Normalized organization URL:', this.organization);

    // Initialize client
    this.client = new AzureClient(this.organization);
    await this.client.initialize(config.token);

    // Test connection
    const isValid = await this.client.testConnection();
    if (!isValid) {
      throw new Error('Failed to connect to Azure DevOps. Please check your token and organization URL.');
    }

    // Store token and organization
    console.log('[AzureDevOpsProvider] Storing token for organization:', this.organization);
    await this.authManager.storeToken(this.organization, config.token);
    console.log('[AzureDevOpsProvider] Token stored successfully');

    console.log('[AzureDevOpsProvider] Storing organization:', this.organization);
    await this.authManager.storeOrganization(this.organization);
    console.log('[AzureDevOpsProvider] Organization stored successfully');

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
      // Get ALL repositories from all projects
      const allRepos = await this.listRepositories();

      console.log(`[AzureDevOpsProvider] Fetching PRs from ${allRepos.length} repositories...`);

      // Fetch PRs from all repositories
      const allPRs: PRSummary[] = [];

      for (const repo of allRepos) {
        try {
          const criteria: any = {
            status: this.mapStatusToPRStatus(options?.status)
          };

          if (options?.author) {
            criteria.creatorId = options.author;
          }

          // Fetch PRs for this repository
          const azurePRs = await this.client.listPullRequests(repo.owner, repo.id, criteria);

          // Map to common format
          const prSummaries = azurePRs.map(pr => this.mapToPRSummary(pr, repo));
          allPRs.push(...prSummaries);
        } catch (error) {
          console.warn(`[AzureDevOpsProvider] Failed to fetch PRs from ${repo.fullPath}:`, error);
          // Continue with other repos
        }
      }

      console.log(`[AzureDevOpsProvider] Found ${allPRs.length} total PRs across all repositories`);

      // Apply pagination
      let results = allPRs;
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

      console.log('[AzureDevOpsProvider] Raw changeEntries:', JSON.stringify(changes.changeEntries || [], null, 2));

      const mappedChanges = this.mapToFileChanges(changes.changeEntries || []);

      console.log('[AzureDevOpsProvider] Mapped file changes:', mappedChanges.map(f => ({ path: f.path, changeType: f.changeType })));

      return mappedChanges;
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
      const { project, repository } = await this.getProjectAndRepo();

      // Normalize file path for Azure DevOps (remove leading slash)
      const normalizedPath = filePath.startsWith('/') ? filePath.slice(1) : filePath;

      const content = await this.client.getFileContent(project, repository.id, numericId, normalizedPath, 'current');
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
      const { project, repository } = await this.getProjectAndRepo();

      // Normalize file path for Azure DevOps (remove leading slash)
      const normalizedPath = filePath.startsWith('/') ? filePath.slice(1) : filePath;

      const content = await this.client.getFileContent(project, repository.id, numericId, normalizedPath, 'original');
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
   * Set default repository from RepositoryInfo
   */
  public setDefaultRepository(repo: RepositoryInfo): void {
    this.defaultProject = repo.owner;
    this.defaultRepository = repo.name;
    this.defaultRepositoryInfo = repo;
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

    // Use stored repository info if available
    if (this.defaultRepositoryInfo) {
      return {
        project: this.defaultRepositoryInfo.owner,
        repository: this.defaultRepositoryInfo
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
      .filter(change => {
        // Include changes that have a path (item.path, originalPath, or sourceServerItem)
        return (change.item?.path) || change.originalPath || change.sourceServerItem;
      })
      .map(change => {
        // Priority: item.path > originalPath > sourceServerItem
        const filePath = change.item?.path || change.originalPath || change.sourceServerItem;

        console.log('[AzureDevOpsProvider] File change details:', {
          filePath,
          'item.path': change.item?.path,
          originalPath: change.originalPath,
          sourceServerItem: change.sourceServerItem,
          changeType: change.changeType,
          fullChangeObject: change
        });

        return {
          path: filePath,
          changeType: this.mapChangeType(change.changeType),
          originalPath: change.originalPath !== filePath ? change.originalPath : undefined,
          additions: change.additions || 0,
          deletions: change.deletions || 0,
          diff: []
        };
      });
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
    // Azure DevOps change type values:
    // 1 = add, 2 = edit, 4 = delete, 8 = rename, 16 = sourceRename (rename in source)
    switch (azureChangeType) {
      case 1: return 'add';
      case 2: return 'edit';
      case 4: return 'delete';
      case 8: return 'rename';
      case 16: return 'edit'; // sourceRename - treat as edit in PR context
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
