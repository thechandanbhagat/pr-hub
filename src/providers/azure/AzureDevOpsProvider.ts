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
  ChangeType,
  Commit,
  DiffHunk
} from '../base/types';
import { AzureAuthManager } from './AzureAuthManager';
import { AzureClient } from './AzureClient';
import { GitPullRequest } from 'azure-devops-node-api/interfaces/GitInterfaces';
import { detectAzureCLI, detectAzureDevOpsOrg } from '../../utils/CliAuthDetector';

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
   * Restore authentication from stored credentials, then fall back to az CLI.
   */
  public async restoreAuth(): Promise<boolean> {
    console.log('[AzureDevOpsProvider] Attempting to restore authentication...');

    // 1. Try stored PAT credentials
    try {
      const storedOrg = await this.authManager.getStoredOrganization();
      if (storedOrg) {
        const token = await this.authManager.getToken(storedOrg);
        if (token) {
          this.organization = storedOrg;
          this.client = new AzureClient(this.organization);
          await this.client.initialize(token);

          if (await this.client.testConnection()) {
            this._isAuthenticated = true;
            console.log('[AzureDevOpsProvider] Authentication restored from storage');
            return true;
          }
        }
      }
    } catch (error) {
      console.warn('[AzureDevOpsProvider] Failed to restore from storage:', error);
    }

    // 2. Fall back to az CLI (silent)
    try {
      const [cli, org] = await Promise.all([detectAzureCLI(), detectAzureDevOpsOrg()]);
      if (cli && org) {
        const normalizedOrg = this.authManager.normalizeOrganizationUrl(org);
        this.organization = normalizedOrg;
        this.client = new AzureClient(normalizedOrg);
        await this.client.initializeWithBearerToken(normalizedOrg, cli.token);

        if (await this.client.testConnection()) {
          this._isAuthenticated = true;
          // Persist the org so we can re-use it for future CLI auth
          await this.authManager.storeOrganization(normalizedOrg);
          console.log('[AzureDevOpsProvider] Authentication restored via az CLI');
          return true;
        }
      }
    } catch (error) {
      console.warn('[AzureDevOpsProvider] az CLI fallback failed:', error);
    }

    return false;
  }

  /**
   * Authentication
   */
  public async authenticate(config: AuthConfig): Promise<void> {
    const organization = (config as any).organization;

    if (config.method === 'cli') {
      // CLI bearer token path — org is required
      if (!organization || !config.token) {
        throw new Error('Organization URL and token are required for CLI authentication');
      }

      this.organization = this.authManager.normalizeOrganizationUrl(organization);
      this.client = new AzureClient(this.organization);
      await this.client.initializeWithBearerToken(this.organization, config.token);

      if (!await this.client.testConnection()) {
        throw new Error('Failed to connect to Azure DevOps with CLI token.');
      }

      // Only store the org (bearer tokens expire; re-detected on each restoreAuth)
      await this.authManager.storeOrganization(this.organization);
      this._isAuthenticated = true;
      this.authConfig = config;
      console.log('[AzureDevOpsProvider] Authenticated via CLI bearer token');
      return;
    }

    if (config.method !== 'pat') {
      throw new Error('Azure DevOps only supports PAT authentication');
    }

    if (!config.token) {
      throw new Error('PAT token is required');
    }

    // Extract organization from token info or config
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

      // Fetch commits
      let commits: any[] = [];
      try {
        commits = await this.client.getPullRequestCommits(project, repository.id, numericId);
        console.log('[AzureDevOpsProvider] Fetched', commits.length, 'commits for PR', numericId);
      } catch (error) {
        console.warn('[AzureDevOpsProvider] Failed to fetch commits:', error);
      }

      return this.mapToPRDetails(azurePR, repository, commits);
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

      const result = await this.client.getPullRequestChanges(project, repository.id, numericId);
      const changeEntries = result.changeEntries || [];

      console.log('[AzureDevOpsProvider] Processing', changeEntries.length, 'file changes');

      // Process changes with content-based diff computation
      const mappedChanges = await this.computeFileChangesWithDiff(
        changeEntries, 
        numericId, 
        project, 
        repository.id
      );

      const totalAdditions = mappedChanges.reduce((sum, f) => sum + f.additions, 0);
      const totalDeletions = mappedChanges.reduce((sum, f) => sum + f.deletions, 0);

      console.log('[AzureDevOpsProvider] File changes summary:', {
        files: mappedChanges.length,
        totalAdditions,
        totalDeletions
      });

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

  private mapToPRDetails(azurePR: GitPullRequest, repository: RepositoryInfo, commits?: any[]): PRDetails {
    const summary = this.mapToPRSummary(azurePR, repository);

    // Use description from PR, fallback to title if empty
    const description = azurePR.description || azurePR.title || 'No description provided';

    return {
      ...summary,
      description,
      sourceBranch: azurePR.sourceRefName || '',
      targetBranch: azurePR.targetRefName || '',
      reviewers: (azurePR.reviewers || []).map(r => this.mapReviewer(r)),
      labels: azurePR.labels?.map(l => l.name!) || [],
      isDraft: azurePR.isDraft || false,
      commits: commits ? commits.map(c => this.mapCommit(c)) : []
    };
  }

  private async computeFileChangesWithDiff(
    changeEntries: any[],
    prId: number,
    project: string,
    repositoryId: string
  ): Promise<FileChange[]> {
    const results: FileChange[] = [];

    for (const change of changeEntries) {
      const filePath = change.item?.path || change.originalPath || change.sourceServerItem;
      if (!filePath) {
        continue;
      }

      const changeType = this.mapChangeType(change.changeType);
      let additions = 0;
      let deletions = 0;

      let originalContent = '';
      let currentContent = '';
      let diff: DiffHunk[] = [];

      try {
        // Get both versions of the file and compute diff
        if (changeType === 'add') {
          // New file - all lines are additions
          currentContent = await this.client.getFileContent(project, repositoryId, prId, filePath, 'current');
          if (currentContent && !currentContent.startsWith('// File')) {
            additions = currentContent.split('\n').length;
          }
        } else if (changeType === 'delete') {
          // Deleted file - all lines are deletions
          originalContent = await this.client.getFileContent(project, repositoryId, prId, filePath, 'original');
          if (originalContent && !originalContent.startsWith('// File')) {
            deletions = originalContent.split('\n').length;
          }
        } else {
          // Modified or renamed file - compute diff
          [originalContent, currentContent] = await Promise.all([
            this.client.getFileContent(project, repositoryId, prId, filePath, 'original').catch(() => ''),
            this.client.getFileContent(project, repositoryId, prId, filePath, 'current').catch(() => '')
          ]);

          if (originalContent && currentContent &&
              !originalContent.startsWith('// File') &&
              !currentContent.startsWith('// File')) {
            const diffStats = this.computeSimpleDiff(originalContent, currentContent);
            additions = diffStats.additions;
            deletions = diffStats.deletions;
          }
        }

        // Build diff hunks from actual file content (used by AI analysis)
        if (originalContent || currentContent) {
          diff = this.buildDiffHunks(originalContent, currentContent, changeType);
        }
      } catch (err) {
        console.warn('[AzureDevOpsProvider] Error computing diff for', filePath, ':', err);
      }

      results.push({
        path: filePath,
        changeType,
        originalPath: change.originalPath !== filePath ? change.originalPath : undefined,
        additions,
        deletions,
        diff
      });
    }

    return results;
  }

  /**
   * Compute line-by-line diff using Myers diff algorithm (LCS-based)
   * Returns proper addition/deletion counts like `git diff --stat`
   */
  private computeSimpleDiff(original: string, current: string): { additions: number; deletions: number } {
    const originalLines = original.split('\n');
    const currentLines = current.split('\n');

    const m = originalLines.length;
    const n = currentLines.length;

    // Build LCS table
    const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (originalLines[i - 1] === currentLines[j - 1]) {
          lcs[i][j] = lcs[i - 1][j - 1] + 1;
        } else {
          lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
        }
      }
    }

    // Trace back through LCS to count additions and deletions
    let additions = 0;
    let deletions = 0;
    let i = m;
    let j = n;

    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && originalLines[i - 1] === currentLines[j - 1]) {
        i--;
        j--;
      } else if (j > 0 && (i === 0 || lcs[i][j - 1] >= lcs[i - 1][j])) {
        additions++;
        j--;
      } else {
        deletions++;
        i--;
      }
    }

    return { additions, deletions };
  }

  private buildDiffHunks(originalContent: string, currentContent: string, changeType: string): DiffHunk[] {
    if (changeType === 'add') {
      // Entire file is new
      const lines = currentContent.split('\n');
      return [{
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: lines.length,
        header: `@@ -0,0 +1,${lines.length} @@`,
        lines: lines.map((content, i) => ({ type: 'add' as const, newLineNumber: i + 1, content }))
      }];
    }

    if (changeType === 'delete') {
      // Entire file deleted
      const lines = originalContent.split('\n');
      return [{
        oldStart: 1,
        oldLines: lines.length,
        newStart: 0,
        newLines: 0,
        header: `@@ -1,${lines.length} +0,0 @@`,
        lines: lines.map((content, i) => ({ type: 'delete' as const, oldLineNumber: i + 1, content }))
      }];
    }

    // For edits/renames: generate hunks using LCS traceback
    const originalLines = originalContent.split('\n');
    const currentLines = currentContent.split('\n');
    const m = originalLines.length;
    const n = currentLines.length;

    // Build LCS table
    const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        if (originalLines[i - 1] === currentLines[j - 1]) {
          lcs[i][j] = lcs[i - 1][j - 1] + 1;
        } else {
          lcs[i][j] = Math.max(lcs[i - 1][j], lcs[i][j - 1]);
        }
      }
    }

    // Traceback to get diff operations
    type DiffOp = { type: 'context' | 'add' | 'delete'; oldLine?: number; newLine?: number; content: string };
    const ops: DiffOp[] = [];
    let i = m;
    let j = n;

    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && originalLines[i - 1] === currentLines[j - 1]) {
        ops.unshift({ type: 'context', oldLine: i, newLine: j, content: originalLines[i - 1] });
        i--;
        j--;
      } else if (j > 0 && (i === 0 || lcs[i][j - 1] >= lcs[i - 1][j])) {
        ops.unshift({ type: 'add', newLine: j, content: currentLines[j - 1] });
        j--;
      } else {
        ops.unshift({ type: 'delete', oldLine: i, content: originalLines[i - 1] });
        i--;
      }
    }

    // Group into hunks (changes within 3 lines of context)
    const CONTEXT = 3;
    const hunks: DiffHunk[] = [];
    let hunkStart = -1;

    for (let idx = 0; idx < ops.length; idx++) {
      if (ops[idx].type !== 'context') {
        // Start a new hunk if needed (include up to CONTEXT lines before)
        if (hunkStart === -1) {
          hunkStart = Math.max(0, idx - CONTEXT);
        }
        // Extend hunk to include up to CONTEXT lines after
        const hunkEnd = Math.min(ops.length - 1, idx + CONTEXT);

        // Merge with next change if close enough
        let nextChange = -1;
        for (let k = idx + 1; k <= hunkEnd + CONTEXT && k < ops.length; k++) {
          if (ops[k].type !== 'context') { nextChange = k; break; }
        }
        if (nextChange === -1) {
          // Emit this hunk
          const slice = ops.slice(hunkStart, hunkEnd + 1);
          const firstOld = slice.find(o => o.oldLine)?.oldLine || 1;
          const firstNew = slice.find(o => o.newLine)?.newLine || 1;
          const oldCount = slice.filter(o => o.type !== 'add').length;
          const newCount = slice.filter(o => o.type !== 'delete').length;
          hunks.push({
            oldStart: firstOld,
            oldLines: oldCount,
            newStart: firstNew,
            newLines: newCount,
            header: `@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`,
            lines: slice.map(o => ({
              type: o.type,
              oldLineNumber: o.oldLine,
              newLineNumber: o.newLine,
              content: o.content
            }))
          });
          hunkStart = -1;
          idx = hunkEnd;
        }
      }
    }

    return hunks;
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
    // Azure DevOps VersionControlChangeType (can be a bitmask):
    // Add = 1, Edit = 2, Encoding = 4, Rename = 8, Delete = 16
    if (azureChangeType & 16) { return 'delete'; }
    if (azureChangeType & 1)  { return 'add'; }
    if (azureChangeType & 8)  { return 'rename'; }
    return 'edit';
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

  private mapCommit(azureCommit: any): Commit {
    return {
      id: azureCommit.commitId || '',
      message: azureCommit.comment || azureCommit.message || 'No commit message',
      author: {
        id: azureCommit.author?.email || azureCommit.committer?.email || '',
        displayName: azureCommit.author?.name || azureCommit.committer?.name || 'Unknown',
        email: azureCommit.author?.email || azureCommit.committer?.email,
        avatarUrl: undefined
      },
      timestamp: this.parseDate(azureCommit.author?.date || azureCommit.committer?.date),
      url: azureCommit.url
    };
  }
}
