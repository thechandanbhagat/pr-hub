import * as vscode from 'vscode';
import { AzureDevOpsProvider } from './providers/azure';
import { GitHubProvider } from './providers/github';
import { LocalPRDatabase } from './cache/LocalPRDatabase';
import { PRCacheManager } from './cache/PRCacheManager';
import { SyncScheduler } from './cache/SyncScheduler';
import { IPlatformProvider } from './providers/base';
import { CacheConfig } from './providers/base/types';

/**
 * Extension activation
 */
export async function activate(context: vscode.ExtensionContext) {
  console.log('PR Reviewer extension is activating...');

  // Initialize storage
  const storagePath = context.globalStorageUri.fsPath;

  // Initialize cache database
  const database = new LocalPRDatabase(storagePath);
  await database.initialize();

  // Get cache configuration
  const config = vscode.workspace.getConfiguration('prReviewer');
  const cacheConfig: CacheConfig = {
    enabled: config.get('cache.enabled', true),
    strategy: config.get('cache.strategy', 'hybrid'),
    autoSyncInterval: config.get('cache.autoSyncInterval', 15),
    maxCacheSize: config.get('cache.maxSize', 500),
    cacheRetention: config.get('cache.retention', 30),
    showCacheIndicators: config.get('cache.showCacheIndicators', true)
  };

  // Initialize cache manager
  const cacheManager = new PRCacheManager(database, cacheConfig);

  // Initialize providers
  const providers = new Map<string, IPlatformProvider>();

  const azureProvider = new AzureDevOpsProvider(context.secrets);
  const githubProvider = new GitHubProvider(context.secrets);

  providers.set('azure-devops', azureProvider);
  providers.set('github', githubProvider);

  // Initialize sync scheduler
  const syncScheduler = new SyncScheduler(cacheManager, providers, cacheConfig);

  // Start sync scheduler if configured
  if (cacheConfig.enabled && (cacheConfig.strategy === 'auto-sync' || cacheConfig.strategy === 'hybrid')) {
    syncScheduler.start();
  }

  // Register commands
  registerCommands(context, providers, cacheManager, syncScheduler);

  // Cleanup on deactivation
  context.subscriptions.push({
    dispose: () => {
      syncScheduler.dispose();
      cacheManager.dispose();
      database.dispose();
      providers.forEach(provider => provider.dispose());
    }
  });

  console.log('PR Reviewer extension activated successfully!');
}

/**
 * Register all commands
 */
function registerCommands(
  context: vscode.ExtensionContext,
  providers: Map<string, IPlatformProvider>,
  cacheManager: PRCacheManager,
  syncScheduler: SyncScheduler
) {
  // Configure Platform
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.configurePlatform', async () => {
      const platform = await vscode.window.showQuickPick(
        [
          { label: 'Azure DevOps', value: 'azure-devops' },
          { label: 'GitHub', value: 'github' }
        ],
        { placeHolder: 'Select platform to configure' }
      );

      if (!platform) return;

      await configurePlatform(platform.value, providers);
    })
  );

  // Test Connection
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.testConnection', async () => {
      const platform = await selectPlatform(providers);
      if (!platform) return;

      const provider = providers.get(platform);
      if (!provider) return;

      try {
        const isConnected = await provider.testConnection();
        if (isConnected) {
          const user = await provider.getCurrentUser();
          vscode.window.showInformationMessage(
            `✅ Connected to ${provider.displayName} as ${user.displayName}`
          );
        } else {
          vscode.window.showErrorMessage(`❌ Failed to connect to ${provider.displayName}`);
        }
      } catch (error: any) {
        vscode.window.showErrorMessage(`Error: ${error.message}`);
      }
    })
  );

  // List PRs
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.listPRs', async () => {
      const platform = await selectPlatform(providers);
      if (!platform) return;

      const provider = providers.get(platform);
      if (!provider) return;

      if (!provider.isAuthenticated()) {
        vscode.window.showWarningMessage('Please authenticate first');
        return;
      }

      try {
        vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Fetching PRs from ${provider.displayName}...`,
            cancellable: false
          },
          async () => {
            const prs = await provider.listPRs({ limit: 10 });

            if (prs.length === 0) {
              vscode.window.showInformationMessage('No pull requests found');
              return;
            }

            const selected = await vscode.window.showQuickPick(
              prs.map(pr => ({
                label: `#${pr.id}: ${pr.title}`,
                description: `by ${pr.author.displayName}`,
                detail: `Status: ${pr.status} | Updated: ${pr.updatedAt.toLocaleString()}`,
                pr
              })),
              { placeHolder: 'Select a PR to view details' }
            );

            if (selected) {
              await showPRDetails(selected.pr.platformType, selected.pr.id, providers);
            }
          }
        );
      } catch (error: any) {
        vscode.window.showErrorMessage(`Error: ${error.message}`);
      }
    })
  );

  // Clear Cache
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.clearCache', async () => {
      const confirm = await vscode.window.showWarningMessage(
        'Are you sure you want to clear all cached PR data?',
        'Yes',
        'No'
      );

      if (confirm === 'Yes') {
        await cacheManager.clearAll();
        vscode.window.showInformationMessage('Cache cleared successfully');
      }
    })
  );

  // Show Cache Stats
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.showCacheStats', async () => {
      const stats = await cacheManager.getStats();

      const message = [
        `📊 Cache Statistics:`,
        ``,
        `Total PRs: ${stats.totalPRs}`,
        `Watched PRs: ${stats.watchedPRs}`,
        `Fresh: ${stats.freshPRs} | Stale: ${stats.stalePRs} | Outdated: ${stats.outdatedPRs}`,
        `Memory Cache: ${stats.memoryCacheSize} items`,
        ``,
        `By Platform:`,
        ...Object.entries(stats.byPlatform).map(([platform, count]) => `  ${platform}: ${count}`)
      ].join('\n');

      vscode.window.showInformationMessage(message);
    })
  );
}

/**
 * Configure a platform
 */
async function configurePlatform(platform: string, providers: Map<string, IPlatformProvider>) {
  const provider = providers.get(platform);
  if (!provider) return;

  if (platform === 'azure-devops') {
    const organization = await vscode.window.showInputBox({
      prompt: 'Enter Azure DevOps organization URL',
      placeHolder: 'https://dev.azure.com/myorg or myorg',
      validateInput: (value) => {
        return value.trim() ? null : 'Organization URL is required';
      }
    });

    if (!organization) return;

    const token = await vscode.window.showInputBox({
      prompt: 'Enter Personal Access Token (PAT)',
      password: true,
      validateInput: (value) => {
        return value.length === 52 ? null : 'PAT should be 52 characters';
      }
    });

    if (!token) return;

    try {
      await provider.authenticate({
        method: 'pat',
        token,
        organization
      } as any);

      vscode.window.showInformationMessage(`✅ Successfully authenticated with ${provider.displayName}`);
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to authenticate: ${error.message}`);
    }
  } else if (platform === 'github') {
    const token = await vscode.window.showInputBox({
      prompt: 'Enter GitHub Personal Access Token',
      password: true,
      placeHolder: 'ghp_...',
      validateInput: (value) => {
        return value.startsWith('ghp_') || value.startsWith('github_pat_')
          ? null
          : 'Invalid GitHub PAT format';
      }
    });

    if (!token) return;

    try {
      await provider.authenticate({
        method: 'pat',
        token
      });

      vscode.window.showInformationMessage(`✅ Successfully authenticated with ${provider.displayName}`);
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to authenticate: ${error.message}`);
    }
  }
}

/**
 * Select a platform
 */
async function selectPlatform(providers: Map<string, IPlatformProvider>): Promise<string | undefined> {
  const items = Array.from(providers.entries()).map(([key, provider]) => ({
    label: provider.displayName,
    description: provider.isAuthenticated() ? '✅ Authenticated' : '⚠️ Not authenticated',
    value: key
  }));

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select platform'
  });

  return selected?.value;
}

/**
 * Show PR details
 */
async function showPRDetails(platformType: string, prId: string, providers: Map<string, IPlatformProvider>) {
  const provider = providers.get(platformType);
  if (!provider) return;

  try {
    const pr = await provider.getPRDetails(prId);
    const files = await provider.getFileChanges(prId);

    const details = [
      `# ${pr.title}`,
      ``,
      `**Status**: ${pr.status}`,
      `**Author**: ${pr.author.displayName}`,
      `**Source**: ${pr.sourceBranch} → ${pr.targetBranch}`,
      `**Created**: ${pr.createdAt.toLocaleString()}`,
      `**Updated**: ${pr.updatedAt.toLocaleString()}`,
      ``,
      `## Description`,
      pr.description || 'No description',
      ``,
      `## Files Changed (${files.length})`,
      ...files.slice(0, 10).map(f => `- ${f.path} (+${f.additions} -${f.deletions})`),
      files.length > 10 ? `... and ${files.length - 10} more` : ''
    ].join('\n');

    const panel = vscode.window.createWebviewPanel(
      'prDetails',
      `PR #${prId}`,
      vscode.ViewColumn.One,
      {}
    );

    panel.webview.html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="UTF-8">
          <style>
            body { padding: 20px; font-family: var(--vscode-font-family); }
            h1 { color: var(--vscode-editor-foreground); }
            pre { background: var(--vscode-editor-background); padding: 10px; }
          </style>
        </head>
        <body>
          <pre>${details}</pre>
        </body>
      </html>
    `;
  } catch (error: any) {
    vscode.window.showErrorMessage(`Error: ${error.message}`);
  }
}

/**
 * Extension deactivation
 */
export function deactivate() {
  console.log('PR Reviewer extension deactivated');
}
