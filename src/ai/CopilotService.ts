import * as vscode from 'vscode';
import { FileChange, PRDetails, ReviewIssue } from '../providers/base/types';
import { IAIProvider } from './AIProvider';
import { GitHubModelsProvider } from './GitHubModelsProvider';
import { OpenAIProvider } from './OpenAIProvider';
import { CopilotProvider } from './CopilotProvider';

/**
 * Service for AI-powered code reviews
 * Supports multiple AI providers: GitHub Models, OpenAI, Azure OpenAI, Copilot
 */
export class CopilotService {
  private static instance: CopilotService;
  private provider: IAIProvider | null = null;

  private constructor() {}

  public static getInstance(): CopilotService {
    if (!CopilotService.instance) {
      CopilotService.instance = new CopilotService();
    }
    return CopilotService.instance;
  }

  /**
   * Initialize the AI provider based on configuration
   */
  private async initializeProvider(): Promise<IAIProvider> {
    const config = vscode.workspace.getConfiguration('prReviewer.ai');
    const providerType = config.get<string>('provider', 'github-models');
    const model = config.get<string>('model', 'gpt-4o-mini');

    let provider: IAIProvider;

    switch (providerType) {
      case 'github-models':
        const githubToken = config.get<string>('githubToken', '');
        provider = new GitHubModelsProvider(githubToken, model);
        break;

      case 'openai':
        const openaiKey = config.get<string>('openaiApiKey', '');
        provider = new OpenAIProvider(openaiKey, model);
        break;

      case 'copilot':
        provider = new CopilotProvider();
        break;

      default:
        provider = new GitHubModelsProvider('', model);
    }

    this.provider = provider;
    return provider;
  }

  /**
   * Get the current AI provider
   */
  private async getProvider(): Promise<IAIProvider> {
    if (!this.provider) {
      return await this.initializeProvider();
    }
    return this.provider;
  }

  /**
   * Reset the provider to force reinitialization
   */
  public resetProvider(): void {
    this.provider = null;
  }

  /**
   * Check if AI is available
   */
  public async isCopilotAvailable(): Promise<boolean> {
    try {
      // Force reinitialize to get latest config
      this.provider = null;
      const provider = await this.getProvider();
      return await provider.isAvailable();
    } catch (error) {
      console.error('[CopilotService] Error checking availability:', error);
      return false;
    }
  }

  /**
   * Get the current provider name
   */
  public async getProviderName(): Promise<string> {
    const provider = await this.getProvider();
    return provider.getName();
  }

  /**
   * Review a single file using AI
   */
  public async reviewFile(file: FileChange, prContext: PRDetails): Promise<ReviewIssue[]> {
    const provider = await this.getProvider();
    const isAvailable = await provider.isAvailable();
    
    if (!isAvailable) {
      throw new Error(`${provider.getName()} is not available. Please configure it in settings.`);
    }

    try {
      return await provider.reviewFile(file, prContext);
    } catch (error) {
      console.error('[CopilotService] Error reviewing file:', error);
      throw error;
    }
  }

  /**
   * Review entire PR using AI
   */
  public async reviewPR(prDetails: PRDetails, files: FileChange[]): Promise<{
    issues: ReviewIssue[];
    summary: string;
  }> {
    const provider = await this.getProvider();
    const isAvailable = await provider.isAvailable();
    
    if (!isAvailable) {
      throw new Error(`${provider.getName()} is not available. Please configure it in settings.`);
    }

    try {
      return await provider.reviewPR(prDetails, files);
    } catch (error) {
      console.error('[CopilotService] Error reviewing PR:', error);
      throw error;
    }
  }

  /**
   * Get AI-powered suggestion for a code snippet
   */
  public async getSuggestion(code: string, context: string): Promise<string> {
    const provider = await this.getProvider();
    const isAvailable = await provider.isAvailable();
    
    if (!isAvailable) {
      throw new Error(`${provider.getName()} is not available.`);
    }

    const prompt = `Given this code context: ${context}\n\nCode:\n${code}\n\nProvide a brief suggestion for improvement:`;
    return await provider.query(prompt);
  }
}
