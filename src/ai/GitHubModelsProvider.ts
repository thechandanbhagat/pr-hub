import { BaseAIProvider } from './AIProvider';
import { ReviewLogger } from '../utils/ReviewLogger';
import axios from 'axios';

// @group GitHubModelsProvider : GitHub Models free API provider

/**
 * GitHub Models AI Provider
 * Uses GitHub's free Models API - requires a GitHub Personal Access Token.
 * https://github.com/marketplace/models
 */
export class GitHubModelsProvider extends BaseAIProvider {
  private token: string;
  private model: string;
  private readonly endpoint = 'https://models.inference.ai.azure.com';

  constructor(token: string, model: string = 'gpt-4o-mini') {
    super();
    this.token = token;
    this.model = model;
  }

  getName(): string {
    return 'GitHub Models';
  }

  async isAvailable(): Promise<boolean> {
    return !!this.token;
  }

  async query(prompt: string): Promise<string> {
    if (!this.token) {
      const msg = 'GitHub token not configured. Open AI Settings and add your GitHub Personal Access Token.';
      ReviewLogger.log(msg, 'error');
      throw new Error(msg);
    }

    ReviewLogger.log(`Sending request → GitHub Models (${this.model}) at ${this.endpoint}`, 'request');

    try {
      const response = await axios.post(
        `${this.endpoint}/chat/completions`,
        {
          messages: [
            { role: 'system', content: 'You are an expert code reviewer. Analyze code changes and provide constructive feedback.' },
            { role: 'user', content: prompt }
          ],
          model: this.model,
          temperature: 0.3,
          max_tokens: 2000
        },
        {
          headers: {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json'
          }
        }
      );

      const content = response.data.choices[0]?.message?.content || '';
      ReviewLogger.log(`Response received (${content.length} chars)`, 'response');
      return content || 'No response';
    } catch (error: any) {
      const detail = error.response?.data?.error?.message || error.message;
      const msg = `GitHub Models API error: ${detail}`;
      ReviewLogger.log(msg, 'error');
      throw new Error(msg);
    }
  }
}
