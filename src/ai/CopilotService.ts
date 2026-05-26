import * as vscode from 'vscode';
import { FileChange, PRDetails, ReviewIssue } from '../providers/base/types';
import { IAIProvider } from './AIProvider';
import { GitHubModelsProvider } from './GitHubModelsProvider';
import { OpenAIProvider } from './OpenAIProvider';
import { CopilotProvider } from './CopilotProvider';
import { ReviewLogger } from '../utils/ReviewLogger';

// @group Constants : Secret storage keys for encrypted API credentials
const SECRET_GITHUB_TOKEN = 'prReviewer.ai.githubToken';
const SECRET_OPENAI_KEY = 'prReviewer.ai.openaiKey';
const SECRET_AZURE_OPENAI_KEY = 'prReviewer.ai.azureOpenaiKey';

/**
 * Service for AI-powered code reviews.
 * Supports GitHub Models, OpenAI, Azure OpenAI, and GitHub Copilot Chat.
 * API keys are stored in VS Code SecretStorage (encrypted at rest).
 */
export class CopilotService {
  private static instance: CopilotService;
  private provider: IAIProvider | null = null;
  private secrets: vscode.SecretStorage | null = null;

  private constructor() {}

  // @group Singleton : Instance management
  public static getInstance(): CopilotService {
    if (!CopilotService.instance) {
      CopilotService.instance = new CopilotService();
    }
    return CopilotService.instance;
  }

  /**
   * Provide VS Code SecretStorage so API keys are read from the encrypted store.
   * Call this once during extension activation.
   */
  public setSecrets(secrets: vscode.SecretStorage): void {
    this.secrets = secrets;
    this.provider = null; // force re-init so new secrets are picked up
  }

  // @group SecretStorage : Encrypted credential helpers
  private async getSecret(key: string): Promise<string> {
    if (this.secrets) {
      return (await this.secrets.get(key)) ?? '';
    }
    return '';
  }

  public async saveSecret(key: string, value: string): Promise<void> {
    if (this.secrets) {
      await this.secrets.store(key, value);
      this.provider = null; // force re-init
    }
  }

  public async deleteSecret(key: string): Promise<void> {
    if (this.secrets) {
      await this.secrets.delete(key);
      this.provider = null;
    }
  }

  /** Retrieve a stored API key (returns empty string if not set). */
  public async getStoredKey(key: string): Promise<string> {
    return this.getSecret(key);
  }

  // @group ProviderInit : Build the configured AI provider
  private async initializeProvider(): Promise<IAIProvider> {
    const config = vscode.workspace.getConfiguration('prReviewer.ai');
    const providerType = config.get<string>('provider', 'github-models');
    const model = config.get<string>('model', 'gpt-4o-mini');

    let provider: IAIProvider;

    ReviewLogger.log(`Initializing provider: ${providerType} | model: ${model}`, 'info');

    switch (providerType) {
      case 'github-models': {
        // Prefer SecretStorage; fall back to plain setting for backwards compatibility
        const token =
          (await this.getSecret(SECRET_GITHUB_TOKEN)) ||
          config.get<string>('githubToken', '');
        ReviewLogger.log(`GitHub Models token: ${token ? `${token.slice(0, 8)}…` : 'NOT SET'}`, 'info');
        provider = new GitHubModelsProvider(token, model);
        break;
      }

      case 'openai': {
        const apiKey =
          (await this.getSecret(SECRET_OPENAI_KEY)) ||
          config.get<string>('openaiApiKey', '');
        ReviewLogger.log(`OpenAI key: ${apiKey ? `${apiKey.slice(0, 8)}…` : 'NOT SET'}`, 'info');
        provider = new OpenAIProvider(apiKey, model);
        break;
      }

      case 'azure-openai': {
        const azureKey =
          (await this.getSecret(SECRET_AZURE_OPENAI_KEY)) ||
          config.get<string>('azureOpenaiKey', '');
        const endpoint = config.get<string>('azureOpenaiEndpoint', '');
        ReviewLogger.log(`Azure OpenAI endpoint: ${endpoint || 'NOT SET'}`, 'info');
        provider = new OpenAIProvider(azureKey, model, endpoint || undefined);
        break;
      }

      case 'copilot':
        ReviewLogger.log('Using VS Code Language Model API (GitHub Copilot Chat)', 'info');
        provider = new CopilotProvider();
        break;

      default:
        ReviewLogger.log(`Unknown provider "${providerType}" — falling back to GitHub Models (no token)`, 'warn');
        provider = new GitHubModelsProvider('', model);
    }

    this.provider = provider;
    return provider;
  }

  // @group ProviderAccess : Lazy provider retrieval
  private async getProvider(): Promise<IAIProvider> {
    if (!this.provider) {
      return await this.initializeProvider();
    }
    return this.provider;
  }

  /** Reset the provider to force reinitialization (e.g. after settings change). */
  public resetProvider(): void {
    this.provider = null;
  }

  // @group PublicAPI : Public methods used by extension commands

  public async isCopilotAvailable(): Promise<boolean> {
    try {
      const provider = await this.getProvider();
      return await provider.isAvailable();
    } catch (error) {
      console.error('[CopilotService] Error checking availability:', error);
      return false;
    }
  }

  public async getProviderName(): Promise<string> {
    const provider = await this.getProvider();
    return provider.getName();
  }

  public async reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]> {
    const provider = await this.getProvider();
    return provider.reviewFile(file, prContext);
  }

  public async reviewPR(
    prDetails: PRDetails,
    files: FileChange[]
  ): Promise<{ issues: ReviewIssue[]; summary: string }> {
    const provider = await this.getProvider();
    return provider.reviewPR(prDetails, files);
  }

  /**
   * Stream an AI review for the given PR.
   * NOTE: isAvailable() is intentionally NOT called here — it was already
   * verified by isCopilotAvailable() before the panel opened.  Calling it a
   * second time invokes selectChatModels() again which can hang indefinitely
   * when the Copilot extension is in a degraded state.
   */
  /**
   * Get a full AI review as a markdown string (single request, no streaming).
   */
  public async getReviewMarkdown(prDetails: PRDetails, files: FileChange[]): Promise<string> {
    ReviewLogger.log(`Starting review — PR #${prDetails.id}: "${prDetails.title}"`, 'info');
    ReviewLogger.log(`Files: ${files.length}`, 'info');
    const provider = await this.getProvider();
    ReviewLogger.log(`Provider: ${provider.getName()}`, 'info');
    return provider.getReviewMarkdown(prDetails, files);
  }

  /** @deprecated Use getReviewMarkdown — kept for any external callers */
  public async reviewPRStream(
    prDetails: PRDetails,
    files: FileChange[],
    onChunk: (chunk: string) => void
  ): Promise<void> {
    const markdown = await this.getReviewMarkdown(prDetails, files);
    onChunk(markdown);
  }

  public async getSuggestion(code: string, context: string): Promise<string> {
    const provider = await this.getProvider();
    const prompt = `Given this code context: ${context}\n\nCode:\n${code}\n\nProvide a brief suggestion for improvement:`;
    return provider.query(prompt);
  }
}

// Re-export secret keys so AISettingsPanel can use them without duplicating the strings
export { SECRET_GITHUB_TOKEN, SECRET_OPENAI_KEY, SECRET_AZURE_OPENAI_KEY };
