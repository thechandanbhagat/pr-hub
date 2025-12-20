import { BaseAIProvider } from './AIProvider';
import axios from 'axios';

/**
 * GitHub Models AI Provider
 * Uses GitHub's free Models API - requires GitHub authentication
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
      throw new Error('GitHub token not configured. Please set prReviewer.ai.githubToken in settings.');
    }

    try {
      const response = await axios.post(
        `${this.endpoint}/chat/completions`,
        {
          messages: [
            {
              role: 'system',
              content: 'You are an expert code reviewer. Analyze code changes and provide constructive feedback.'
            },
            {
              role: 'user',
              content: prompt
            }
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

      return response.data.choices[0]?.message?.content || 'No response';
    } catch (error: any) {
      console.error('[GitHubModelsProvider] Error:', error.response?.data || error.message);
      throw new Error(`GitHub Models API error: ${error.response?.data?.error?.message || error.message}`);
    }
  }
}
