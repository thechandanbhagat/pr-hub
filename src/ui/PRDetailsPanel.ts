import * as vscode from 'vscode';
import { PRSummary, PRDetails, FileChange } from '../providers/base/types';
import { IPlatformProvider } from '../providers/base/IPlatformProvider';
import { PRCacheManager } from '../cache/PRCacheManager';

/**
 * Webview panel for displaying PR details
 */
export class PRDetailsPanel {
  private static currentPanel?: PRDetailsPanel;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private files: FileChange[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private provider: IPlatformProvider,
    private prSummary: PRSummary,
    private cacheManager: PRCacheManager
  ) {
    this.panel = panel;

    // Set initial content
    this.update();

    // Handle messages from webview
    this.panel.webview.onDidReceiveMessage(
      message => {
        switch (message.command) {
          case 'openFile':
            this.openFile(message.filePath);
            break;
          case 'refresh':
            this.update();
            break;
        }
      },
      null,
      this.disposables
    );

    // Clean up when panel is closed
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  /**
   * Create or show the PR details panel
   */
  public static async createOrShow(
    extensionUri: vscode.Uri,
    provider: IPlatformProvider,
    prSummary: PRSummary,
    cacheManager: PRCacheManager
  ): Promise<void> {
    // If panel already exists, reveal it
    if (PRDetailsPanel.currentPanel) {
      PRDetailsPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      PRDetailsPanel.currentPanel.prSummary = prSummary;
      PRDetailsPanel.currentPanel.provider = provider;
      PRDetailsPanel.currentPanel.cacheManager = cacheManager;
      await PRDetailsPanel.currentPanel.update();
      return;
    }

    // Create new panel
    const panel = vscode.window.createWebviewPanel(
      'prDetails',
      `PR #${prSummary.id}: ${prSummary.title}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    PRDetailsPanel.currentPanel = new PRDetailsPanel(panel, provider, prSummary, cacheManager);
  }

  /**
   * Update the webview content — show cache immediately, refresh in background
   */
  private async update(): Promise<void> {
    const prId = String(this.prSummary.id);
    const cached = await this.cacheManager.get(this.prSummary.platformType, prId);

    if (cached) {
      // Render cached data instantly so the panel is never blank
      this.files = cached.files;
      this.panel.webview.html = this.getDetailsHtml(cached.details, cached.files, cached.lastSyncedAt);
      // Silently refresh in background and update when done
      this.backgroundRefresh(prId);
    } else {
      // No cache — show loading, then fetch
      this.panel.webview.html = this.getLoadingHtml();
      await this.fetchAndRender(prId);
    }
  }

  // @group CacheSupport : Cache-aware fetch and background sync
  /** Fetch fresh data, save to cache, and render — used when no cache exists */
  private async fetchAndRender(prId: string): Promise<void> {
    try {
      const details = await this.provider.getPRDetails(prId);
      const files = await this.provider.getFileChanges(prId);
      this.files = files;
      await this.cacheManager.set(this.prSummary.platformType, prId, details, files);
      this.panel.webview.html = this.getDetailsHtml(details, files);
    } catch (error: any) {
      this.panel.webview.html = this.getErrorHtml(error.message || 'Failed to load PR details');
    }
  }

  /** Fetch fresh data in background; re-render and save cache when done */
  private backgroundRefresh(prId: string): void {
    (async () => {
      try {
        const details = await this.provider.getPRDetails(prId);
        const files = await this.provider.getFileChanges(prId);
        this.files = files;
        await this.cacheManager.set(this.prSummary.platformType, prId, details, files);
        // Re-render with fresh data (no cached-at banner)
        this.panel.webview.html = this.getDetailsHtml(details, files);
      } catch {
        // Silently ignore — the user is already seeing the cached snapshot
      }
    })();
  }

  /**
   * Get loading HTML
   */
  private getLoadingHtml(): string {
    return `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Loading...</title>
        <style>
          body {
            display: flex;
            justify-content: center;
            align-items: center;
            height: 100vh;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
          }
        </style>
      </head>
      <body>
        <div>Loading PR details...</div>
      </body>
      </html>
    `;
  }

  /**
   * Get error HTML
   */
  private getErrorHtml(error: string): string {
    return `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Error</title>
        <style>
          body {
            padding: 20px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
          }
          .error {
            color: var(--vscode-errorForeground);
            padding: 10px;
            border: 1px solid var(--vscode-errorForeground);
            border-radius: 4px;
          }
        </style>
      </head>
      <body>
        <div class="error">
          <strong>Error:</strong> ${this.escapeHtml(error)}
        </div>
      </body>
      </html>
    `;
  }

  /**
   * Get PR details HTML
   * @param cachedAt When set, shows a "cached data" banner that disappears after background refresh
   */
  private getDetailsHtml(details: PRDetails, files: FileChange[], cachedAt?: Date): string {
    const totalAdditions = files.reduce((sum, f) => sum + (f.additions || 0), 0);
    const totalDeletions = files.reduce((sum, f) => sum + (f.deletions || 0), 0);

    return `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>PR Details</title>
        <style>
          body {
            padding: 20px;
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
          }
          h1 {
            font-size: 1.5em;
            margin-bottom: 10px;
          }
          .metadata {
            display: flex;
            gap: 20px;
            margin-bottom: 20px;
            color: var(--vscode-descriptionForeground);
          }
          .badge {
            display: inline-block;
            padding: 2px 8px;
            border-radius: 12px;
            font-size: 0.85em;
            font-weight: bold;
          }
          .badge.open { background: #28a745; color: white; }
          .badge.merged { background: #6f42c1; color: white; }
          .badge.closed { background: #d73a49; color: white; }
          .section {
            margin-bottom: 20px;
          }
          .section h2 {
            font-size: 1.2em;
            margin-bottom: 10px;
            border-bottom: 1px solid var(--vscode-panel-border);
            padding-bottom: 5px;
          }
          .description {
            white-space: pre-wrap;
            padding: 10px;
            background: var(--vscode-textBlockQuote-background);
            border-left: 3px solid var(--vscode-textBlockQuote-border);
          }
          .file-list {
            list-style: none;
            padding: 0;
          }
          .file-item {
            padding: 8px 12px;
            margin-bottom: 4px;
            background: var(--vscode-list-inactiveSelectionBackground);
            border-radius: 4px;
            cursor: pointer;
            display: flex;
            justify-content: space-between;
            align-items: center;
          }
          .file-item:hover {
            background: var(--vscode-list-hoverBackground);
          }
          .file-path {
            font-family: var(--vscode-editor-font-family);
            font-size: 0.9em;
          }
          .file-stats {
            font-size: 0.85em;
            color: var(--vscode-descriptionForeground);
          }
          .additions { color: #28a745; }
          .deletions { color: #d73a49; }
          .change-type {
            display: inline-block;
            padding: 2px 6px;
            border-radius: 3px;
            font-size: 0.75em;
            margin-right: 8px;
          }
          .change-type.add { background: #28a745; color: white; }
          .change-type.edit { background: #0366d6; color: white; }
          .change-type.delete { background: #d73a49; color: white; }
          .change-type.rename { background: #6f42c1; color: white; }
          .stats-summary {
            padding: 10px;
            background: var(--vscode-textBlockQuote-background);
            border-radius: 4px;
            margin-bottom: 10px;
          }
          .details-grid {
            display: flex;
            flex-direction: column;
            gap: 8px;
          }
          .detail-row {
            padding: 4px 0;
            color: var(--vscode-foreground);
          }
          .detail-row strong {
            color: var(--vscode-descriptionForeground);
            margin-right: 8px;
          }
          .reviewer-list {
            list-style: none;
            padding: 0;
            display: flex;
            flex-direction: column;
            gap: 8px;
          }
          .reviewer-item {
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 8px 12px;
            background: var(--vscode-list-inactiveSelectionBackground);
            border-radius: 4px;
          }
          .reviewer-name {
            flex: 1;
            font-weight: 500;
          }
          .reviewer-status {
            display: inline-block;
            padding: 2px 8px;
            border-radius: 3px;
            font-size: 0.75em;
            font-weight: bold;
            text-transform: uppercase;
          }
          .reviewer-status.pending {
            background: #6a737d;
            color: white;
          }
          .reviewer-status.approved {
            background: #28a745;
            color: white;
          }
          .reviewer-status.rejected {
            background: #d73a49;
            color: white;
          }
          .reviewer-status.waiting {
            background: #0366d6;
            color: white;
          }
          .required-badge {
            display: inline-block;
            padding: 2px 6px;
            border-radius: 3px;
            font-size: 0.7em;
            background: #f9826c;
            color: white;
            font-weight: bold;
          }
          .labels {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
          }
          .label-badge {
            display: inline-block;
            padding: 4px 10px;
            border-radius: 12px;
            font-size: 0.85em;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            font-weight: 500;
          }
          .commit-list {
            list-style: none;
            padding: 0;
            display: flex;
            flex-direction: column;
            gap: 8px;
          }
          .commit-item {
            padding: 12px;
            background: var(--vscode-list-inactiveSelectionBackground);
            border-radius: 4px;
            border-left: 3px solid var(--vscode-textLink-foreground);
          }
          .commit-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 8px;
          }
          .commit-author {
            font-weight: 500;
            color: var(--vscode-textLink-foreground);
          }
          .commit-date {
            font-size: 0.85em;
            color: var(--vscode-descriptionForeground);
          }
          .commit-message {
            font-family: var(--vscode-editor-font-family);
            font-size: 0.9em;
            margin-bottom: 6px;
            white-space: pre-wrap;
          }
          .commit-id {
            font-family: var(--vscode-editor-font-family);
            font-size: 0.8em;
            color: var(--vscode-descriptionForeground);
            background: var(--vscode-textCodeBlock-background);
            padding: 2px 6px;
            border-radius: 3px;
            display: inline-block;
          }
          .action-buttons {
            display: flex;
            gap: 12px;
            flex-wrap: wrap;
          }
          .action-button {
            display: inline-block;
            padding: 8px 16px;
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            text-decoration: none;
            border-radius: 4px;
            font-weight: 500;
            transition: background 0.2s;
          }
          .action-button:hover {
            background: var(--vscode-button-hoverBackground);
          }
          .cache-banner {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 6px 12px;
            margin-bottom: 14px;
            background: var(--vscode-textBlockQuote-background);
            border-left: 3px solid var(--vscode-textLink-foreground);
            border-radius: 3px;
            font-size: 0.82em;
            color: var(--vscode-descriptionForeground);
          }
          .cache-spinner {
            display: inline-block;
            width: 9px;
            height: 9px;
            border: 2px solid var(--vscode-descriptionForeground);
            border-top-color: transparent;
            border-radius: 50%;
            animation: spin 0.7s linear infinite;
            flex-shrink: 0;
          }
          @keyframes spin { to { transform: rotate(360deg); } }
        </style>
      </head>
      <body>
        ${cachedAt ? `<div class="cache-banner"><span class="cache-spinner"></span><span>Showing data cached ${this.formatAge(cachedAt)} ago &mdash; refreshing in background&hellip;</span></div>` : ''}
        <h1>${this.escapeHtml(details.title)}</h1>

        <div class="metadata">
          <span class="badge ${details.status}">${details.status.toUpperCase()}</span>
          <span>By ${this.escapeHtml(details.author.displayName)}</span>
          <span>${this.escapeHtml(details.sourceBranch)} → ${this.escapeHtml(details.targetBranch)}</span>
          <span>${this.escapeHtml(details.repository.fullPath)}</span>
        </div>

        <div class="section">
          <h2>Description</h2>
          <div class="description">${this.escapeHtml(details.description || 'No description provided.')}</div>
        </div>

        <div class="section">
          <h2>Details</h2>
          <div class="details-grid">
            <div class="detail-row">
              <strong>Created:</strong> ${details.createdAt.toLocaleString()}
            </div>
            <div class="detail-row">
              <strong>Updated:</strong> ${details.updatedAt.toLocaleString()}
            </div>
            <div class="detail-row">
              <strong>ID:</strong> #${details.id}
            </div>
            ${details.isDraft ? '<div class="detail-row"><span class="badge" style="background: #6a737d;">DRAFT</span></div>' : ''}
          </div>
        </div>

        ${details.reviewers && details.reviewers.length > 0 ? `
        <div class="section">
          <h2>Reviewers (${details.reviewers.length})</h2>
          <ul class="reviewer-list">
            ${details.reviewers.map(reviewer => `
              <li class="reviewer-item">
                <span class="reviewer-name">${this.escapeHtml(reviewer.displayName)}</span>
                <span class="reviewer-status ${reviewer.status || 'pending'}">${(reviewer.status || 'pending').toUpperCase()}</span>
                ${reviewer.isRequired ? '<span class="required-badge">Required</span>' : ''}
              </li>
            `).join('')}
          </ul>
        </div>
        ` : ''}

        ${details.labels && details.labels.length > 0 ? `
        <div class="section">
          <h2>Labels</h2>
          <div class="labels">
            ${details.labels.map(label => `<span class="label-badge">${this.escapeHtml(label)}</span>`).join('')}
          </div>
        </div>
        ` : ''}

        ${details.commits && details.commits.length > 0 ? `
        <div class="section">
          <h2>Commits (${details.commits.length})</h2>
          <ul class="commit-list">
            ${details.commits.map(commit => `
              <li class="commit-item">
                <div class="commit-header">
                  <span class="commit-author">${this.escapeHtml(commit.author.displayName)}</span>
                  <span class="commit-date">${commit.timestamp.toLocaleString()}</span>
                </div>
                <div class="commit-message">${this.escapeHtml(commit.message)}</div>
                <div class="commit-id">${commit.id.substring(0, 7)}</div>
              </li>
            `).join('')}
          </ul>
        </div>
        ` : ''}

        <div class="section">
          <h2>Files Changed (${files.length})</h2>
          <div class="stats-summary">
            <span class="additions">+${totalAdditions}</span>
            <span class="deletions">-${totalDeletions}</span>
            <span> across ${files.length} files</span>
          </div>
          <ul class="file-list">
            ${files.map(file => `
              <li class="file-item" onclick="openFile('${this.escapeHtml(file.path)}')">
                <div>
                  <span class="change-type ${file.changeType}">${file.changeType.toUpperCase()}</span>
                  <span class="file-path">${this.escapeHtml(file.path)}</span>
                </div>
                <div class="file-stats">
                  <span class="additions">+${file.additions}</span>
                  <span class="deletions">-${file.deletions}</span>
                </div>
              </li>
            `).join('')}
          </ul>
        </div>

        <div class="section">
          <h2>Actions</h2>
          <div class="action-buttons">
            <a href="${details.url}" class="action-button" style="color: var(--vscode-textLink-foreground);">
              View on ${this.getPlatformName(details.platformType)}
            </a>
          </div>
        </div>

        <!-- Diff viewer section -->
        <div id="diff-viewer" style="display: none; margin-top: 30px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 15px;">
            <h2 id="diff-title" style="margin: 0;"></h2>
            <button onclick="closeDiff()" style="padding: 5px 10px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 3px; cursor: pointer;">Close Diff</button>
          </div>
          <div id="diff-content" style="display: flex; height: 500px; border: 1px solid var(--vscode-widget-border); border-radius: 3px; overflow: hidden;">
            <div style="flex: 1; display: flex; flex-direction: column; border-right: 1px solid var(--vscode-widget-border);">
              <div style="padding: 10px; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-widget-border); font-weight: bold; color: var(--vscode-descriptionForeground);">Original (Base)</div>
              <pre id="original-content" style="flex: 1; margin: 0; padding: 10px; overflow: auto; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-editor-font-family, monospace); font-size: 12px;"></pre>
            </div>
            <div style="flex: 1; display: flex; flex-direction: column;">
              <div style="padding: 10px; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-widget-border); font-weight: bold; color: var(--vscode-descriptionForeground);">Current (PR)</div>
              <pre id="current-content" style="flex: 1; margin: 0; padding: 10px; overflow: auto; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-editor-font-family, monospace); font-size: 12px;"></pre>
            </div>
          </div>
        </div>

        <script>
          const vscode = acquireVsCodeApi();

          function openFile(filePath) {
            vscode.postMessage({
              command: 'openFile',
              filePath: filePath
            });
          }

          function closeDiff() {
            document.getElementById('diff-viewer').style.display = 'none';
          }

          // Handle messages from the extension
          window.addEventListener('message', event => {
            const message = event.data;

            if (message.command === 'showLoading') {
              const diffViewer = document.getElementById('diff-viewer');
              diffViewer.style.display = 'block';
              document.getElementById('diff-title').textContent = 'Loading: ' + message.filePath + '...';
              document.getElementById('original-content').textContent = 'Loading...';
              document.getElementById('current-content').textContent = 'Loading...';
            }

            if (message.command === 'showDiff') {
              const diffViewer = document.getElementById('diff-viewer');
              diffViewer.style.display = 'block';

              // Escape HTML special characters
              function escapeHtml(text) {
                const map = {
                  '&': '&amp;',
                  '<': '&lt;',
                  '>': '&gt;',
                  '"': '&quot;',
                  "'": '&#039;'
                };
                return text.replace(/[&<>"']/g, m => map[m]);
              }

              // Set diff title
              const title = message.filePath + ' (+' + message.additions + ' -' + message.deletions + ') [' + message.changeType.toUpperCase() + ']';
              document.getElementById('diff-title').textContent = title;

              // Set content
              document.getElementById('original-content').textContent = message.originalContent;
              document.getElementById('current-content').textContent = message.currentContent;

              // Syntax highlight if needed (basic support)
              const ext = message.filePath.split('.').pop();
              if (['js', 'ts', 'tsx', 'jsx', 'json', 'html', 'css'].includes(ext)) {
                // Could add syntax highlighting library here
              }
            }
          });
        </script>
      </body>
      </html>
    `;
  }

  // @group Utilities : Helpers for formatting and display
  private formatAge(date: Date): string {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    return `${Math.floor(hours / 24)}d`;
  }

  private getPlatformName(platformType: string): string {
    switch (platformType) {
      case 'azure-devops': return 'Azure DevOps';
      case 'github': return 'GitHub';
      case 'gitlab': return 'GitLab';
      case 'bitbucket': return 'Bitbucket';
      default: return platformType;
    }
  }

  private escapeHtml(text: string | null | undefined): string {
    if (text === null || text === undefined) {
      return '';
    }
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  private async openFile(filePath: string): Promise<void> {
    try {
      // Find the file in our files array
      const fileChange = this.files.find(f => f.path === filePath);

      if (!fileChange) {
        vscode.window.showErrorMessage(`File not found: ${filePath}`);
        return;
      }

      // Send message to webview to show loading state
      this.panel.webview.postMessage({
        command: 'showLoading',
        filePath
      });

      // Fetch file content from the PR (remote)
      let currentContent = '';
      let originalContent = '';
      let fetchError: string | null = null;

      if (this.provider.getFileContent) {
        try {
          currentContent = await this.provider.getFileContent(this.prSummary.id, filePath);
        } catch (error: any) {
          console.warn('Could not fetch current file content:', error);
          fetchError = error.message || String(error);
          currentContent = `// Unable to fetch file content from remote\n// ${this.prSummary.platformType === 'azure-devops' ? 'Azure DevOps' : 'GitHub'} API limitation\n// Error: ${fetchError}`;
        }
      }

      if (this.provider.getFileContentOriginal) {
        try {
          originalContent = await this.provider.getFileContentOriginal(this.prSummary.id, filePath);
        } catch (error: any) {
          console.warn('Could not fetch original file content:', error);
          if (!fetchError) {
            fetchError = error.message || String(error);
          }
          originalContent = `// Unable to fetch original file from remote\n// ${this.prSummary.platformType === 'azure-devops' ? 'Azure DevOps' : 'GitHub'} API limitation`;
        }
      }

      // Send diff data to webview
      this.panel.webview.postMessage({
        command: 'showDiff',
        filePath,
        originalContent,
        currentContent,
        changeType: fileChange.changeType,
        additions: fileChange.additions,
        deletions: fileChange.deletions
      });
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to open file: ${error.message}`);
    }
  }

  public dispose(): void {
    PRDetailsPanel.currentPanel = undefined;

    this.panel.dispose();

    while (this.disposables.length) {
      const disposable = this.disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
