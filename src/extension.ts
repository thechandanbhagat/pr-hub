import * as vscode from 'vscode';
import { AzureDevOpsProvider } from './providers/azure';
import { GitHubProvider } from './providers/github';
import { LocalPRDatabase } from './cache/LocalPRDatabase';
import { PRCacheManager } from './cache/PRCacheManager';
import { SyncScheduler } from './cache/SyncScheduler';
import { IPlatformProvider } from './providers/base';
import { CacheConfig, PRSummary } from './providers/base/types';
import { MultiPlatformTreeProvider } from './ui/MultiPlatformTreeProvider';
import { PRDetailsPanel } from './ui/PRDetailsPanel';
import { CopilotService } from './ai/CopilotService';

/**
 * Extension activation
 */
export async function activate(context: vscode.ExtensionContext) {
  console.log('PR Reviewer extension is activating...');

  try {
    // Initialize storage
    const storagePath = context.globalStorageUri.fsPath;
    console.log('[Extension] Storage path:', storagePath);

    // Initialize cache database
    console.log('[Extension] Initializing database...');
    const database = new LocalPRDatabase(storagePath);
    await database.initialize();
    console.log('[Extension] Database initialized');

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
    console.log('[Extension] Initializing cache manager...');
    const cacheManager = new PRCacheManager(database, cacheConfig);

    // Initialize providers
    console.log('[Extension] Initializing providers...');
    const providers = new Map<string, IPlatformProvider>();

    const azureProvider = new AzureDevOpsProvider(context.secrets, context.globalState);
    const githubProvider = new GitHubProvider(context.secrets, context.globalState);

    providers.set('azure-devops', azureProvider);
    providers.set('github', githubProvider);
    console.log('[Extension] Providers initialized');

    // Restore saved authentication
    console.log('[Extension] Attempting to restore saved authentication...');
    const restored = await restoreSavedAuth(providers);

    // If authentication was restored, refresh the tree to load data
    if (restored) {
      console.log('[Extension] Restored authentication detected, refreshing tree...');
      setTimeout(() => {
        treeProvider.refreshAll();
      }, 1000); // Wait 1 second before refreshing to let UI settle
    }

    // Initialize sync scheduler
    console.log('[Extension] Initializing sync scheduler...');
    const syncScheduler = new SyncScheduler(cacheManager, providers, cacheConfig);

    // Start sync scheduler if configured
    if (cacheConfig.enabled && (cacheConfig.strategy === 'auto-sync' || cacheConfig.strategy === 'hybrid')) {
      syncScheduler.start();
      console.log('[Extension] Sync scheduler started');
    }

    // Initialize tree view
    console.log('[Extension] Initializing tree view...');
    const treeProvider = new MultiPlatformTreeProvider(providers);
    const treeView = vscode.window.createTreeView('prReviewerView', {
      treeDataProvider: treeProvider,
      showCollapseAll: true
    });

    context.subscriptions.push(treeView);
    console.log('[Extension] Tree view initialized');

    // Register commands
    console.log('[Extension] Registering commands...');
    registerCommands(context, providers, cacheManager, syncScheduler, treeProvider);
    console.log('[Extension] Commands registered');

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
  } catch (error) {
    console.error('[Extension] Activation failed:', error);
    vscode.window.showErrorMessage(`PR Reviewer failed to activate: ${error}`);
    throw error;
  }
}

/**
 * Handle AI configuration when not available
 */
async function handleAIConfigurationNeeded(copilotService: CopilotService): Promise<void> {
  const providerName = await copilotService.getProviderName();
  const config = vscode.workspace.getConfiguration('prReviewer.ai');

  const choice = await vscode.window.showWarningMessage(
    `AI Review is not configured. Current provider: ${providerName}`,
    'Configure',
    'Use GitHub Models (Free)',
    'Use OpenAI',
    'Use GitHub Copilot Chat'
  );

  if (choice === 'Configure') {
    vscode.commands.executeCommand('workbench.action.openSettings', 'prReviewer.ai');
  } else if (choice === 'Use GitHub Models (Free)') {
    const token = await vscode.window.showInputBox({
      prompt: 'Enter your GitHub Personal Access Token (classic with read:packages scope)',
      password: true,
      placeHolder: 'ghp_...'
    });
    if (token) {
      await config.update('provider', 'github-models', vscode.ConfigurationTarget.Global);
      await config.update('githubToken', token, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage('GitHub Models configured! Try AI Review again.');
    }
  } else if (choice === 'Use OpenAI') {
    const apiKey = await vscode.window.showInputBox({
      prompt: 'Enter your OpenAI API Key',
      password: true,
      placeHolder: 'sk-...'
    });
    if (apiKey) {
      await config.update('provider', 'openai', vscode.ConfigurationTarget.Global);
      await config.update('openaiApiKey', apiKey, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage('OpenAI configured! Try AI Review again.');
    }
  } else if (choice === 'Use GitHub Copilot Chat') {
    // Check if GitHub Copilot Chat extension is installed
    const copilotChatExt = vscode.extensions.getExtension('GitHub.copilot-chat');
    if (!copilotChatExt) {
      const install = await vscode.window.showErrorMessage(
        'GitHub Copilot Chat extension is not installed in this workspace.',
        'Install Copilot Chat',
        'Cancel'
      );
      if (install === 'Install Copilot Chat') {
        await vscode.env.openExternal(vscode.Uri.parse('vscode:extension/GitHub.copilot-chat'));
      }
      return;
    }

    // Activate if needed
    if (!copilotChatExt.isActive) {
      try {
        await copilotChatExt.activate();
      } catch (err) {
        vscode.window.showErrorMessage('Failed to activate GitHub Copilot Chat. Try enabling it for this workspace.');
        return;
      }
    }

    // Configure to use Copilot Chat
    await config.update('provider', 'copilot', vscode.ConfigurationTarget.Global);

    // Check if Language Model API is available
    try {
      const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
      if (models.length === 0) {
        vscode.window.showWarningMessage(
          'GitHub Copilot Chat is installed but not available. Make sure you:\n1. Are signed in to GitHub Copilot Chat\n2. Have enabled Copilot Chat for this workspace\n3. Have an active Copilot subscription',
          'Open Settings'
        ).then(choice => {
          if (choice === 'Open Settings') {
            vscode.commands.executeCommand('workbench.action.openSettings', '@ext:GitHub.copilot-chat');
          }
        });
        return;
      }
      vscode.window.showInformationMessage('✓ GitHub Copilot Chat is configured and ready!');
    } catch (err) {
      vscode.window.showErrorMessage(`GitHub Copilot Chat error: ${err}`);
    }
  }
}

/**
 * Register all commands
 */
function registerCommands(
  context: vscode.ExtensionContext,
  providers: Map<string, IPlatformProvider>,
  cacheManager: PRCacheManager,
  syncScheduler: SyncScheduler,
  treeProvider: MultiPlatformTreeProvider
) {
  // Refresh Tree View
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.refresh', () => {
      treeProvider.refreshAll();
    })
  );

  // Toggle showing empty repositories
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.toggleEmptyRepos', () => {
      treeProvider.toggleShowEmptyRepos();
      const isShowing = treeProvider.isShowingEmptyRepos();
      vscode.window.showInformationMessage(
        isShowing
          ? 'Now showing repositories without PRs'
          : 'Now hiding repositories without PRs'
      );
    })
  );

  // Open PR Details (from tree view)
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.openPRDetails', async (item: any) => {
      // Extract PRSummary - could be passed directly (double-click) or as tree item (context menu)
      const prSummary: PRSummary = item?.prSummary || item;

      if (!prSummary || !prSummary.platformType) {
        vscode.window.showErrorMessage('Invalid PR item');
        return;
      }

      const provider = providers.get(prSummary.platformType);
      if (!provider) {
        vscode.window.showErrorMessage('Provider not found');
        return;
      }

      // For Azure DevOps, set the repository context from the PR summary
      if (prSummary.platformType === 'azure-devops' && prSummary.repository) {
        (provider as any).setDefaultRepository(prSummary.repository);
      }

      await PRDetailsPanel.createOrShow(context.extensionUri, provider, prSummary);
    })
  );

  // Refresh PR (reload PR list for current platform)
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.refreshPR', async () => {
      await treeProvider.refreshAll();
      vscode.window.showInformationMessage('Pull requests refreshed');
    })
  );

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

      await configurePlatform(platform.value, providers, treeProvider);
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

  // AI-Powered PR Review
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.reviewWithCopilot', async (item?: any) => {
      const copilotService = CopilotService.getInstance();

      // Check if AI is available
      const isAvailable = await copilotService.isCopilotAvailable();
      if (!isAvailable) {
        await handleAIConfigurationNeeded(copilotService);
        return;
      }

      // Extract PRSummary - could be passed directly or as tree item
      const prSummary: PRSummary | undefined = item?.prSummary || item;

      // Get PR to review
      let targetPR = prSummary;
      if (!targetPR) {
        // Prompt user to select a PR
        const platform = await selectPlatform(providers);
        if (!platform) return;

        const provider = providers.get(platform);
        if (!provider || !provider.isAuthenticated()) {
          vscode.window.showWarningMessage('Please authenticate first');
          return;
        }

        const prs = await provider.listPRs({ limit: 20 });
        if (prs.length === 0) {
          vscode.window.showInformationMessage('No pull requests found');
          return;
        }

        const selected = await vscode.window.showQuickPick(
          prs.map(pr => ({
            label: `#${pr.id}: ${pr.title}`,
            description: `by ${pr.author.displayName}`,
            pr
          })),
          { placeHolder: 'Select a PR to review with AI' }
        );

        if (!selected) return;
        targetPR = selected.pr;
      }

      // Perform AI review
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `AI Reviewing PR #${targetPR.id}...`,
          cancellable: false
        },
        async (progress) => {
          try {
            const provider = providers.get(targetPR!.platformType);
            if (!provider) return;

            // Set repository context for Azure DevOps
            if (targetPR!.platformType === 'azure-devops' && targetPR!.repository) {
              (provider as any).setDefaultRepository(targetPR!.repository);
            }

            progress.report({ increment: 20, message: 'Fetching PR details...' });
            const details = await provider.getPRDetails(targetPR!.id);

            progress.report({ increment: 20, message: 'Fetching file changes...' });
            const files = await provider.getFileChanges(targetPR!.id);

            progress.report({ increment: 20, message: 'Running AI analysis...' });
            const review = await copilotService.reviewPR(details, files);

            progress.report({ increment: 40, message: 'Review complete!' });

            // Show results
            const issueCount = review.issues.length;
            const errorCount = review.issues.filter(i => i.severity === 'error').length;
            const warningCount = review.issues.filter(i => i.severity === 'warning').length;

            const result = await vscode.window.showInformationMessage(
              `AI Review Complete: ${issueCount} issues found (${errorCount} errors, ${warningCount} warnings)`,
              'View Details',
              'Post Comments'
            );

            if (result === 'View Details') {
              // Show review in output channel
              const output = vscode.window.createOutputChannel('PR Review - AI');
              output.clear();
              output.appendLine(`AI Review for PR #${targetPR!.id}: ${details.title}`);
              output.appendLine('='.repeat(80));
              output.appendLine('');
              output.appendLine('SUMMARY:');
              output.appendLine(review.summary);
              output.appendLine('');
              output.appendLine('ISSUES:');
              review.issues.forEach(issue => {
                output.appendLine(`[${issue.severity.toUpperCase()}] Line ${issue.line}: ${issue.message}`);
              });
              output.show();
            } else if (result === 'Post Comments') {
              // TODO: Implement posting comments to PR
              vscode.window.showInformationMessage('Comment posting will be implemented soon!');
            }
          } catch (error: any) {
            const errorMsg = error.message || 'Unknown error';

            // Check if it's a Copilot-related error
            if (errorMsg.includes('Copilot') || errorMsg.includes('No models available')) {
              const choice = await vscode.window.showErrorMessage(
                `AI Review failed: ${errorMsg}\n\nWould you like to try a different AI provider?`,
                'Try GitHub Models (Free)',
                'Configure Settings',
                'Cancel'
              );

              if (choice === 'Try GitHub Models (Free)') {
                const config = vscode.workspace.getConfiguration('prReviewer.ai');
                const token = await vscode.window.showInputBox({
                  prompt: 'Enter your GitHub Personal Access Token (classic with read:packages scope)',
                  password: true,
                  placeHolder: 'ghp_...'
                });
                if (token) {
                  await config.update('provider', 'github-models', vscode.ConfigurationTarget.Global);
                  await config.update('githubToken', token, vscode.ConfigurationTarget.Global);
                  vscode.window.showInformationMessage('GitHub Models configured! Please try AI Review again.');
                }
              } else if (choice === 'Configure Settings') {
                vscode.commands.executeCommand('workbench.action.openSettings', 'prReviewer.ai');
              }
            } else {
              vscode.window.showErrorMessage(`AI Review failed: ${errorMsg}`);
            }
          }
        }
      );
    })
  );
}

/**
 * Configure a platform
 */
async function configurePlatform(
  platform: string,
  providers: Map<string, IPlatformProvider>,
  treeProvider: MultiPlatformTreeProvider
) {
  const provider = providers.get(platform);
  if (!provider) return;

  if (platform === 'azure-devops') {
    const organization = await vscode.window.showInputBox({
      prompt: 'Enter Azure DevOps organization URL',
      placeHolder: 'https://dev.azure.com/myorg or myorg',
      ignoreFocusOut: true,
      validateInput: (value) => {
        return value.trim() ? null : 'Organization URL is required';
      }
    });

    if (!organization) {
      vscode.window.showWarningMessage('Configuration cancelled');
      return;
    }

    const token = await vscode.window.showInputBox({
      prompt: 'Enter Personal Access Token (PAT)',
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => {
        if (!value || value.trim().length === 0) return 'Token is required';
        return null;
      }
    });

    if (!token) {
      vscode.window.showWarningMessage('Configuration cancelled');
      return;
    }

    try {
      await provider.authenticate({
        method: 'pat',
        token,
        organization
      } as any);

      vscode.window.showInformationMessage(`✅ Successfully authenticated with ${provider.displayName}`);

      // Refresh tree view - will load all repositories
      await treeProvider.refreshPlatform('azure-devops');
    } catch (error: any) {
      vscode.window.showErrorMessage(`Failed to authenticate: ${error.message}`);
    }
  } else if (platform === 'github') {
    const token = await vscode.window.showInputBox({
      prompt: 'Enter GitHub Personal Access Token (starts with ghp_ or github_pat_)',
      password: true,
      placeHolder: 'ghp_...',
      ignoreFocusOut: true,
      validateInput: (value) => {
        if (!value) return 'Token is required';
        if (!value.startsWith('ghp_') && !value.startsWith('github_pat_')) {
          return 'Invalid GitHub PAT format. Should start with ghp_ or github_pat_';
        }
        return null;
      }
    });

    if (!token) {
      vscode.window.showWarningMessage('Configuration cancelled');
      return;
    }

    try {
      await provider.authenticate({
        method: 'pat',
        token
      });

      vscode.window.showInformationMessage(`✅ Successfully authenticated with ${provider.displayName}`);

      // Refresh tree view after authentication
      treeProvider.refreshPlatform('github');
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
 * Restore saved authentication for all providers
 */
async function restoreSavedAuth(providers: Map<string, IPlatformProvider>): Promise<boolean> {
  console.log('[Extension] Restoring saved authentication...');

  let anyRestored = false;

  for (const [key, provider] of providers) {
    try {
      // Try to restore auth - providers will check their secret storage
      const restored = await (provider as any).restoreAuth?.();
      if (restored) {
        console.log(`[Extension] Restored authentication for ${key}`);
        anyRestored = true;
      }
    } catch (error) {
      console.log(`[Extension] No saved auth for ${key}`);
    }
  }

  return anyRestored;
}

/**
 * Extension deactivation
 */
export function deactivate() {
  console.log('PR Reviewer extension deactivated');
}
