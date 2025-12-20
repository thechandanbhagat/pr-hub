import * as vscode from 'vscode';
import { BaseAIProvider } from './AIProvider';

/**
 * VS Code Copilot Chat AI Provider
 * Uses VS Code's built-in Language Model API
 * Requires GitHub Copilot Chat extension
 */
export class CopilotProvider extends BaseAIProvider {
  getName(): string {
    return 'GitHub Copilot Chat';
  }

  async isAvailable(): Promise<boolean> {
    try {
      const copilotChatExtension = vscode.extensions.getExtension('GitHub.copilot-chat');
      if (!copilotChatExtension) {
        return false;
      }

      if (!copilotChatExtension.isActive) {
        await copilotChatExtension.activate();
      }

      // Check if language model API is available
      const models = await vscode.lm.selectChatModels({
        vendor: 'copilot'
      });

      return models.length > 0;
    } catch (error) {
      console.error('[CopilotProvider] Error checking availability:', error);
      return false;
    }
  }

  async query(prompt: string): Promise<string> {
    try {
      // Try to get any available Copilot model without specifying family
      let models = await vscode.lm.selectChatModels({
        vendor: 'copilot'
      });

      if (models.length === 0) {
        throw new Error('No Copilot models available. Please ensure GitHub Copilot Chat is installed, activated, and you have an active subscription.');
      }

      const model = models[0];
      const messages = [
        vscode.LanguageModelChatMessage.User(prompt)
      ];

      console.log(`[CopilotProvider] Using model: ${model.id}`);

      const response = await model.sendRequest(
        messages,
        {},
        new vscode.CancellationTokenSource().token
      );

      let result = '';
      for await (const chunk of response.text) {
        result += chunk;
      }

      return result;
    } catch (error: any) {
      console.error('[CopilotProvider] Error:', error);
      throw new Error(`Copilot API error: ${error.message}`);
    }
  }
}
