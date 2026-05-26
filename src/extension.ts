import * as vscode from 'vscode';
import { AzureDevOpsProvider } from './providers/azure';
import { GitHubProvider } from './providers/github';
import { LocalPRDatabase } from './cache/LocalPRDatabase';
import { PRCacheManager } from './cache/PRCacheManager';
import { SyncScheduler } from './cache/SyncScheduler';
import { IPlatformProvider } from './providers/base';
import { CacheConfig, PRSummary } from './providers/base/types';
import { MultiPlatformTreeProvider, PRTreeItem } from './ui/MultiPlatformTreeProvider';
import { PRDetailsPanel } from './ui/PRDetailsPanel';
import { AIReviewPanel } from './ui/AIReviewPanel';
import { AISettingsPanel } from './ui/AISettingsPanel';
import { CopilotService, SECRET_GITHUB_TOKEN, SECRET_OPENAI_KEY } from './ai/CopilotService';
import { detectGitHubCLI, detectGitHubRepo, detectAzureCLI, detectAzureDevOpsOrg } from './utils/CliAuthDetector';
import { ReviewLogger } from './utils/ReviewLogger';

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

    // Give CopilotService access to SecretStorage so API keys are encrypted
    CopilotService.getInstance().setSecrets(context.secrets);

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

    // If authentication was restored, refresh the tree to load data
    if (restored) {
      console.log('[Extension] Restored authentication detected, refreshing tree...');
      const TREE_SETTLE_DELAY_MS = 1000;
      setTimeout(() => { treeProvider.refreshAll(); }, TREE_SETTLE_DELAY_MS);
    }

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
      await copilotService.saveSecret(SECRET_GITHUB_TOKEN, token);
      copilotService.resetProvider();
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
      await copilotService.saveSecret(SECRET_OPENAI_KEY, apiKey);
      copilotService.resetProvider();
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
  // AI Settings panel
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.openAISettings', () => {
      AISettingsPanel.createOrShow(context.secrets);
    })
  );

  // Refresh Tree View
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.refresh', () => {
      treeProvider.refreshAll();
    })
  );

  // Refresh a single platform instance
  context.subscriptions.push(
    vscode.commands.registerCommand('prReviewer.refreshPlatform', (item: PRTreeItem) => {
      if (item?.platformType) {
        treeProvider.refreshPlatform(item.platformType);
      }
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

      // For GitHub, set the repository context so getPRDetails knows which owner/repo to use
      if (prSummary.platformType === 'github' && prSummary.repository) {
        (provider as GitHubProvider).setDefaultRepository(prSummary.repository);
      }

      await PRDetailsPanel.createOrShow(context.extensionUri, provider, prSummary, cacheManager);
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

      // Open the review panel immediately (shows activity log while waiting)
      const provider = providers.get(targetPR!.platformType);
      if (!provider) return;

      if (targetPR!.platformType === 'azure-devops' && targetPR!.repository) {
        (provider as any).setDefaultRepository(targetPR!.repository);
      }
      if (targetPR!.platformType === 'github' && targetPR!.repository) {
        (provider as GitHubProvider).setDefaultRepository(targetPR!.repository);
      }

      const reviewPanel = AIReviewPanel.createOrShow(
        context.extensionUri,
        `AI Review: PR #${targetPR!.id}`
      );
      reviewPanel.startLogging();
      ReviewLogger.show(); // reveal Output → PR Hub so the user can see debug logs

      // Fetch details + run review; VS Code progress notification shows while waiting
      vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `AI Review: PR #${targetPR!.id}…`, cancellable: false },
        async () => {
          try {
            ReviewLogger.log('Fetching PR details…', 'info');
            const details = await provider.getPRDetails(targetPR!.id);
            ReviewLogger.log(`PR: "${details.title}"`, 'info');

            ReviewLogger.log('Fetching file changes…', 'info');
            const files = await provider.getFileChanges(targetPR!.id);
            ReviewLogger.log(`Files: ${files.length}`, 'info');

            const markdown = await copilotService.getReviewMarkdown(details, files);
            reviewPanel.show(markdown);
          } catch (err: any) {
            const msg = err.message || 'Unknown error';
            reviewPanel.error(msg);
            vscode.window.showErrorMessage(
              `AI Review failed: ${msg}`,
              'Open AI Settings'
            ).then(choice => {
              if (choice === 'Open AI Settings') {
                vscode.commands.executeCommand('prReviewer.openAISettings');
              }
            });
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
    // Try az CLI silently first
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Detecting Azure DevOps CLI...' },
      async () => {
        const [cli, org] = await Promise.all([detectAzureCLI(), detectAzureDevOpsOrg()]);
        if (cli && org) {
          try {
            await provider.authenticate({ method: 'cli', token: cli.token, organization: org } as any);
            vscode.window.showInformationMessage(`✅ Connected to Azure DevOps via az CLI (${org})`);
            await treeProvider.refreshPlatform('azure-devops');
            return;
          } catch (err) {
            console.warn('[configurePlatform] az CLI auth failed, falling back to manual:', err);
          }
        }

        // Fall back to manual input
        const organization = await vscode.window.showInputBox({
          prompt: 'Enter Azure DevOps organization URL',
          placeHolder: 'https://dev.azure.com/myorg or myorg',
          ignoreFocusOut: true,
          validateInput: (value) => (value.trim() ? null : 'Organization URL is required')
        });

        if (!organization) {
          vscode.window.showWarningMessage('Configuration cancelled');
          return;
        }

        const token = await vscode.window.showInputBox({
          prompt: 'Enter Personal Access Token (PAT)',
          password: true,
          ignoreFocusOut: true,
          validateInput: (value) => (!value || value.trim().length === 0 ? 'Token is required' : null)
        });

        if (!token) {
          vscode.window.showWarningMessage('Configuration cancelled');
          return;
        }

        try {
          await provider.authenticate({ method: 'pat', token, organization } as any);
          vscode.window.showInformationMessage(`✅ Successfully authenticated with ${provider.displayName}`);
          await treeProvider.refreshPlatform('azure-devops');
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to authenticate: ${error.message}`);
        }
      }
    );
  } else if (platform === 'github') {
    const githubProvider = provider as GitHubProvider;

    // Helper: silently detect repo from git remote and apply defaults (best-effort)
    const applyGitHubDefaults = async () => {
      const repoInfo = await detectGitHubRepo();
      if (repoInfo) {
        githubProvider.setDefaults(repoInfo.owner, repoInfo.repo);
      }
      // If no GitHub remote detected, multi-repo search will handle listing PRs
    };

    // Try gh CLI silently first
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Detecting GitHub CLI...' },
      async () => {
        const cli = await detectGitHubCLI();
        if (cli) {
          try {
            await githubProvider.authenticate({ method: 'cli', token: cli.token });
            await applyGitHubDefaults();
            vscode.window.showInformationMessage('✅ Connected to GitHub via gh CLI');
            treeProvider.refreshPlatform('github');
            return;
          } catch (err) {
            console.warn('[configurePlatform] gh CLI auth failed, falling back to manual:', err);
          }
        }

        // Fall back to manual PAT input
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
          await githubProvider.authenticate({ method: 'pat', token });
          await applyGitHubDefaults();
          vscode.window.showInformationMessage(`✅ Successfully authenticated with ${githubProvider.displayName}`);
          treeProvider.refreshPlatform('github');
        } catch (error: any) {
          vscode.window.showErrorMessage(`Failed to authenticate: ${error.message}`);
        }
      }
    );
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

    const escHtml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    panel.webview.html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="UTF-8">
          <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
          <style>
            body { padding: 20px; font-family: var(--vscode-font-family); }
            h1 { color: var(--vscode-editor-foreground); }
            pre { background: var(--vscode-editor-background); padding: 10px; white-space: pre-wrap; }
          </style>
        </head>
        <body>
          <pre>${escHtml(details)}</pre>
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

        // For GitHub, auto-detect and apply repo defaults from git remote
        if (key === 'github') {
          const repoInfo = await detectGitHubRepo();
          if (repoInfo) {
            (provider as GitHubProvider).setDefaults(repoInfo.owner, repoInfo.repo);
            console.log(`[Extension] GitHub defaults set: ${repoInfo.owner}/${repoInfo.repo}`);
          }
        }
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
