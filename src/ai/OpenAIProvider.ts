import { BaseAIProvider } from './AIProvider';
import axios from 'axios';

/**
 * OpenAI AI Provider
 * Uses OpenAI's API - requires API key
 */
export class OpenAIProvider extends BaseAIProvider {
  private apiKey: string;
  private model: string;
  private readonly endpoint = 'https://api.openai.com/v1';

  constructor(apiKey: string, model: string = 'gpt-4o-mini') {
    super();
    this.apiKey = apiKey;
    this.model = model;
  }

  getName(): string {
    return 'OpenAI';
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey;
  }

  async query(prompt: string): Promise<string> {
    if (!this.apiKey) {
      throw new Error('OpenAI API key not configured. Please set prReviewer.ai.openaiApiKey in settings.');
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
            'Authorization': `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json'
          }
        }
      );

      return response.data.choices[0]?.message?.content || 'No response';
    } catch (error: any) {
      console.error('[OpenAIProvider] Error:', error.response?.data || error.message);
      throw new Error(`OpenAI API error: ${error.response?.data?.error?.message || error.message}`);
    }
  }
}
