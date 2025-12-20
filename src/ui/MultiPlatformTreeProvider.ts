import * as vscode from 'vscode';
import { IPlatformProvider } from '../providers/base/IPlatformProvider';
import { PRSummary, PlatformType } from '../providers/base/types';

/**
 * Tree item types for the PR Reviewer view
 */
export type TreeItemType = 'platform' | 'project' | 'repository' | 'pr' | 'loading' | 'error' | 'empty';

/**
 * Tree item representing a platform or PR in the sidebar
 */
export class PRTreeItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly itemType: TreeItemType,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly platformType?: PlatformType,
    public readonly prSummary?: PRSummary,
    public readonly repositoryId?: string,
    public readonly projectId?: string
  ) {
    super(label, collapsibleState);

    // Set icon based on item type
    if (itemType === 'platform') {
      this.iconPath = this.getPlatformIcon(platformType!);
    } else if (itemType === 'project') {
      this.iconPath = new vscode.ThemeIcon('folder');
      this.contextValue = 'project';
    } else if (itemType === 'repository') {
      this.iconPath = new vscode.ThemeIcon('repo');
      this.contextValue = 'repository';
    } else if (itemType === 'pr') {
      this.iconPath = new vscode.ThemeIcon('git-pull-request');
      this.contextValue = 'pr';

      // Set description (author + time)
      if (prSummary) {
        const timeAgo = this.getTimeAgo(prSummary.updatedAt);
        this.description = `${prSummary.author.displayName} • ${timeAgo}`;

        // Set tooltip
        this.tooltip = new vscode.MarkdownString();
        this.tooltip.appendMarkdown(`**${prSummary.title}**\n\n`);
        this.tooltip.appendMarkdown(`Author: ${prSummary.author.displayName}\n\n`);
        this.tooltip.appendMarkdown(`Status: ${prSummary.status}\n\n`);
        this.tooltip.appendMarkdown(`Repository: ${prSummary.repository.fullPath}\n\n`);
        this.tooltip.appendMarkdown(`Created: ${prSummary.createdAt.toLocaleString()}\n\n`);
        this.tooltip.appendMarkdown(`Updated: ${prSummary.updatedAt.toLocaleString()}`);

        // Command to open PR details
        this.command = {
          command: 'prReviewer.openPRDetails',
          title: 'Open PR Details',
          arguments: [prSummary]
        };
      }
    } else if (itemType === 'loading') {
      this.iconPath = new vscode.ThemeIcon('loading~spin');
    } else if (itemType === 'error') {
      this.iconPath = new vscode.ThemeIcon('error');
    } else if (itemType === 'empty') {
      this.iconPath = new vscode.ThemeIcon('info');
    }

    // Set context value for platform items
    if (itemType === 'platform') {
      this.contextValue = 'platform';
    }
  }

  private getPlatformIcon(platformType: PlatformType): vscode.ThemeIcon {
    switch (platformType) {
      case 'azure-devops':
        return new vscode.ThemeIcon('azure');
      case 'github':
        return new vscode.ThemeIcon('github');
      case 'gitlab':
        return new vscode.ThemeIcon('git-merge');
      case 'bitbucket':
        return new vscode.ThemeIcon('repo');
      default:
        return new vscode.ThemeIcon('cloud');
    }
  }

  private getTimeAgo(date: Date): string {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);

    if (seconds < 60) {
      return 'just now';
    }

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return `${minutes}m ago`;
    }

    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      return `${hours}h ago`;
    }

    const days = Math.floor(hours / 24);
    if (days < 7) {
      return `${days}d ago`;
    }

    const weeks = Math.floor(days / 7);
    if (weeks < 4) {
      return `${weeks}w ago`;
    }

    const months = Math.floor(days / 30);
    return `${months}mo ago`;
  }
}

/**
 * Tree data provider for the multi-platform PR view
 */
export class MultiPlatformTreeProvider implements vscode.TreeDataProvider<PRTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<PRTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private prCache = new Map<PlatformType, PRSummary[]>();
  private loadingStates = new Map<PlatformType, boolean>();
  private errorStates = new Map<PlatformType, string>();
  private showEmptyRepos = false; // Toggle for showing repos without PRs

  constructor(
    private readonly providers: Map<string, IPlatformProvider>
  ) {}

  /**
   * Toggle showing empty repositories
   */
  public toggleShowEmptyRepos(): void {
    this.showEmptyRepos = !this.showEmptyRepos;
    this.refresh();
  }

  /**
   * Get current filter state
   */
  public isShowingEmptyRepos(): boolean {
    return this.showEmptyRepos;
  }

  /**
   * Refresh the tree view
   */
  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  /**
   * Refresh PRs for a specific platform
   */
  public async refreshPlatform(platformType: PlatformType): Promise<void> {
    const provider = this.providers.get(platformType);
    if (!provider) {
      return;
    }

    this.loadingStates.set(platformType, true);
    this.errorStates.delete(platformType);
    this.refresh();

    try {
      const prs = await provider.listPRs({ limit: 30 });
      this.prCache.set(platformType, prs);
      this.errorStates.delete(platformType);
    } catch (error: any) {
      console.error(`[MultiPlatformTreeProvider] Failed to refresh ${platformType}:`, error);
      this.errorStates.set(platformType, error.message || 'Unknown error');
      this.prCache.delete(platformType);
    } finally {
      this.loadingStates.set(platformType, false);
      this.refresh();
    }
  }

  /**
   * Refresh all platforms
   */
  public async refreshAll(): Promise<void> {
    const platformTypes: PlatformType[] = ['azure-devops', 'github', 'gitlab', 'bitbucket'];

    await Promise.all(
      platformTypes.map(platformType => this.refreshPlatform(platformType))
    );
  }

  /**
   * Get tree item representation
   */
  public getTreeItem(element: PRTreeItem): vscode.TreeItem {
    return element;
  }

  /**
   * Get children for a tree item
   */
  public async getChildren(element?: PRTreeItem): Promise<PRTreeItem[]> {
    // Root level - show platforms
    if (!element) {
      return this.getPlatformItems();
    }

    // Platform level - show projects/organizations or repositories
    if (element.itemType === 'platform' && element.platformType) {
      // For Azure DevOps, show projects first
      if (element.platformType === 'azure-devops') {
        return this.getProjectItems(element.platformType);
      }
      // For GitHub, show organizations first
      else if (element.platformType === 'github') {
        return this.getOrganizationItems(element.platformType);
      }
      // Fallback for other platforms
      return this.getRepositoryItems(element.platformType);
    }

    // Project/Organization level - show repositories
    if (element.itemType === 'project' && element.platformType && element.projectId) {
      return this.getRepositoryItemsForProject(element.platformType, element.projectId);
    }

    // Repository level - show PRs for that repository
    if (element.itemType === 'repository' && element.platformType && element.repositoryId) {
      return this.getPRItemsForRepository(element.platformType, element.repositoryId);
    }

    return [];
  }

  /**
   * Get platform tree items
   */
  private getPlatformItems(): PRTreeItem[] {
    const items: PRTreeItem[] = [];

    // Azure DevOps
    if (this.providers.has('azure-devops')) {
      const prCount = this.prCache.get('azure-devops')?.length || 0;
      const label = prCount > 0 ? `Azure DevOps (${prCount})` : 'Azure DevOps';
      items.push(new PRTreeItem(
        label,
        'platform',
        vscode.TreeItemCollapsibleState.Expanded,
        'azure-devops'
      ));
    }

    // GitHub
    if (this.providers.has('github')) {
      const prCount = this.prCache.get('github')?.length || 0;
      const label = prCount > 0 ? `GitHub (${prCount})` : 'GitHub';
      items.push(new PRTreeItem(
        label,
        'platform',
        vscode.TreeItemCollapsibleState.Expanded,
        'github'
      ));
    }

    // GitLab (future)
    if (this.providers.has('gitlab')) {
      const prCount = this.prCache.get('gitlab')?.length || 0;
      const label = prCount > 0 ? `GitLab (${prCount})` : 'GitLab';
      items.push(new PRTreeItem(
        label,
        'platform',
        vscode.TreeItemCollapsibleState.Collapsed,
        'gitlab'
      ));
    }

    // Bitbucket (future)
    if (this.providers.has('bitbucket')) {
      const prCount = this.prCache.get('bitbucket')?.length || 0;
      const label = prCount > 0 ? `Bitbucket (${prCount})` : 'Bitbucket';
      items.push(new PRTreeItem(
        label,
        'platform',
        vscode.TreeItemCollapsibleState.Collapsed,
        'bitbucket'
      ));
    }

    return items;
  }

  /**
   * Get project items for Azure DevOps
   */
  private getProjectItems(platformType: PlatformType): PRTreeItem[] {
    // Check if loading
    if (this.loadingStates.get(platformType)) {
      return [new PRTreeItem(
        'Loading pull requests...',
        'loading',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Check if error
    const error = this.errorStates.get(platformType);
    if (error) {
      return [new PRTreeItem(
        `Error: ${error}`,
        'error',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Get cached PRs
    const prs = this.prCache.get(platformType);

    if (!prs || prs.length === 0) {
      const provider = this.providers.get(platformType);
      const isAuthenticated = provider?.isAuthenticated();

      if (!isAuthenticated) {
        return [new PRTreeItem(
          'Not authenticated - click to configure',
          'empty',
          vscode.TreeItemCollapsibleState.None
        )];
      }

      return [new PRTreeItem(
        'No pull requests found',
        'empty',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Group PRs by project (owner field in RepositoryInfo)
    const projectGroups = new Map<string, PRSummary[]>();
    for (const pr of prs) {
      const projectId = pr.repository.owner;
      if (!projectGroups.has(projectId)) {
        projectGroups.set(projectId, []);
      }
      projectGroups.get(projectId)!.push(pr);
    }

    // Create project items
    const projectItems: PRTreeItem[] = [];
    for (const [projectId, projectPRs] of projectGroups) {
      const prCount = projectPRs.length;

      projectItems.push(new PRTreeItem(
        `${projectId} (${prCount})`,
        'project',
        vscode.TreeItemCollapsibleState.Collapsed,
        platformType,
        undefined,
        undefined,
        projectId
      ));
    }

    // Sort by project name
    return projectItems.sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Get organization items for GitHub
   */
  private getOrganizationItems(platformType: PlatformType): PRTreeItem[] {
    // Check if loading
    if (this.loadingStates.get(platformType)) {
      return [new PRTreeItem(
        'Loading pull requests...',
        'loading',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Check if error
    const error = this.errorStates.get(platformType);
    if (error) {
      return [new PRTreeItem(
        `Error: ${error}`,
        'error',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Get cached PRs
    const prs = this.prCache.get(platformType);

    if (!prs || prs.length === 0) {
      const provider = this.providers.get(platformType);
      const isAuthenticated = provider?.isAuthenticated();

      if (!isAuthenticated) {
        return [new PRTreeItem(
          'Not authenticated - click to configure',
          'empty',
          vscode.TreeItemCollapsibleState.None
        )];
      }

      return [new PRTreeItem(
        'No pull requests found',
        'empty',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Group PRs by organization (owner field in RepositoryInfo)
    const orgGroups = new Map<string, PRSummary[]>();
    for (const pr of prs) {
      const orgId = pr.repository.owner;
      if (!orgGroups.has(orgId)) {
        orgGroups.set(orgId, []);
      }
      orgGroups.get(orgId)!.push(pr);
    }

    // Create organization items
    const orgItems: PRTreeItem[] = [];
    for (const [orgId, orgPRs] of orgGroups) {
      const prCount = orgPRs.length;

      orgItems.push(new PRTreeItem(
        `${orgId} (${prCount})`,
        'project',
        vscode.TreeItemCollapsibleState.Collapsed,
        platformType,
        undefined,
        undefined,
        orgId
      ));
    }

    // Sort by organization name
    return orgItems.sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Get repository items for a specific project/organization
   */
  private getRepositoryItemsForProject(platformType: PlatformType, projectId: string): PRTreeItem[] {
    const prs = this.prCache.get(platformType);
    if (!prs) {
      return [];
    }

    // Filter PRs for this project/organization
    const projectPRs = prs.filter(pr => pr.repository.owner === projectId);

    // Group PRs by repository
    const repoGroups = new Map<string, PRSummary[]>();
    for (const pr of projectPRs) {
      const repoId = pr.repository.id;
      if (!repoGroups.has(repoId)) {
        repoGroups.set(repoId, []);
      }
      repoGroups.get(repoId)!.push(pr);
    }

    // Get all repositories in this project (including those without PRs if toggle is on)
    const repoItems: PRTreeItem[] = [];

    for (const [repoId, repoPRs] of repoGroups) {
      const firstPR = repoPRs[0];
      const repoName = firstPR.repository.name;
      const prCount = repoPRs.length;

      repoItems.push(new PRTreeItem(
        `${repoName} (${prCount})`,
        'repository',
        vscode.TreeItemCollapsibleState.Collapsed,
        platformType,
        undefined,
        repoId,
        projectId
      ));
    }

    // Sort by repository name
    return repoItems.sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Get repository items for a platform (grouped)
   */
  private getRepositoryItems(platformType: PlatformType): PRTreeItem[] {
    // Check if loading
    if (this.loadingStates.get(platformType)) {
      return [new PRTreeItem(
        'Loading pull requests...',
        'loading',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Check if error
    const error = this.errorStates.get(platformType);
    if (error) {
      return [new PRTreeItem(
        `Error: ${error}`,
        'error',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Get cached PRs
    const prs = this.prCache.get(platformType);

    if (!prs || prs.length === 0) {
      const provider = this.providers.get(platformType);
      const isAuthenticated = provider?.isAuthenticated;

      if (!isAuthenticated) {
        return [new PRTreeItem(
          'Not authenticated - click to configure',
          'empty',
          vscode.TreeItemCollapsibleState.None
        )];
      }

      return [new PRTreeItem(
        'No pull requests found',
        'empty',
        vscode.TreeItemCollapsibleState.None
      )];
    }

    // Group PRs by repository
    const repoGroups = new Map<string, PRSummary[]>();
    for (const pr of prs) {
      const repoId = pr.repository.id;
      if (!repoGroups.has(repoId)) {
        repoGroups.set(repoId, []);
      }
      repoGroups.get(repoId)!.push(pr);
    }

    // Create repository items
    const repoItems: PRTreeItem[] = [];
    for (const [repoId, repoPRs] of repoGroups) {
      const firstPR = repoPRs[0];
      const repoName = firstPR.repository.name;
      const prCount = repoPRs.length;

      repoItems.push(new PRTreeItem(
        `${repoName} (${prCount})`,
        'repository',
        vscode.TreeItemCollapsibleState.Collapsed,
        platformType,
        undefined,
        repoId
      ));
    }

    // Sort by repository name
    return repoItems.sort((a, b) => a.label.localeCompare(b.label));
  }

  /**
   * Get PR items for a specific repository
   */
  private getPRItemsForRepository(platformType: PlatformType, repositoryId: string): PRTreeItem[] {
    const prs = this.prCache.get(platformType);
    if (!prs) {
      return [];
    }

    // Filter PRs for this repository
    const repoPRs = prs.filter(pr => pr.repository.id === repositoryId);

    return repoPRs.map(pr => {
      const statusIcon = this.getStatusIcon(pr.status);
      return new PRTreeItem(
        `${statusIcon} #${pr.id}: ${pr.title}`,
        'pr',
        vscode.TreeItemCollapsibleState.None,
        platformType,
        pr
      );
    });
  }

  private getStatusIcon(status: string): string {
    switch (status) {
      case 'open':
        return '🟢';
      case 'merged':
        return '🟣';
      case 'closed':
        return '🔴';
      case 'abandoned':
        return '⚫';
      default:
        return '🔵';
    }
  }
}
