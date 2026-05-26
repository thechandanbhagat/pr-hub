import * as vscode from 'vscode';
import { BaseAIProvider } from './AIProvider';
import { ReviewLogger } from '../utils/ReviewLogger';

// @group CopilotProvider : VS Code Language Model API provider (GitHub Copilot Chat)

const SELECT_MODELS_TIMEOUT_MS = 8_000;  // selectChatModels can hang; abort after 8 s
const SEND_REQUEST_TIMEOUT_MS  = 60_000; // model inference timeout

/**
 * Race a Thenable against a wall-clock timeout.
 * VS Code APIs return Thenable (not Promise) so we wrap via Promise.resolve().
 */
function withTimeout<T>(thenable: Thenable<T>, ms: number, label: string): Promise<T> {
  let handle: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    handle = setTimeout(
      () => reject(new Error(`Timed out after ${ms / 1000}s: ${label}`)),
      ms
    );
  });
  return Promise.race([Promise.resolve(thenable), timeout]).finally(() => clearTimeout(handle));
}

// @group ModelSelection : Cost-rank helpers using metadata vended by the Copilot extension

/** Maps modelPickerPriceCategory → numeric rank (lower = cheaper). */
const PRICE_CATEGORY_RANK: Record<string, number> = {
  low: 0, medium: 1, high: 2, very_high: 3
};

/** Fallback rank from modelPickerCategory when price category is absent. */
const PICKER_CATEGORY_RANK: Record<string, number> = {
  lightweight: 0, versatile: 1, powerful: 2
};

/**
 * Sort models cheapest-first using cost metadata set by the Copilot extension.
 * Falls back to a neutral rank (1) for any model missing both properties so
 * unknown models are not penalised.
 */
export function sortByCost(models: vscode.LanguageModelChat[]): vscode.LanguageModelChat[] {
  return [...models].sort((a, b) => costRank(a) - costRank(b));
}

export function costRank(m: vscode.LanguageModelChat): number {
  const priceCategory = (m as any).modelPickerPriceCategory as string | undefined;
  if (priceCategory && priceCategory in PRICE_CATEGORY_RANK) {
    return PRICE_CATEGORY_RANK[priceCategory];
  }
  const pickerCategory = (m as any).modelPickerCategory as string | undefined;
  if (pickerCategory && pickerCategory in PICKER_CATEGORY_RANK) {
    return PICKER_CATEGORY_RANK[pickerCategory];
  }
  return 1; // unknown — treat as medium
}

/**
 * VS Code Copilot Chat AI Provider.
 * Uses VS Code's Language Model API (requires GitHub Copilot Chat extension).
 *
 * Every call to vscode.lm.selectChatModels() and model.sendRequest() is wrapped
 * in a timeout because both can hang indefinitely when the Copilot extension
 * is in a degraded / re-authenticating state.
 */
export class CopilotProvider extends BaseAIProvider {
  getName(): string { return 'GitHub Copilot Chat'; }

  // @group Availability : Quick check — does NOT hang (own timeout applied)
  async isAvailable(): Promise<boolean> {
    try {
      const ext = vscode.extensions.getExtension('GitHub.copilot-chat');
      if (!ext) {
        ReviewLogger.log('GitHub Copilot Chat extension not found', 'warn');
        return false;
      }
      if (!ext.isActive) {
        ReviewLogger.log('Activating GitHub Copilot Chat extension…', 'info');
        await ext.activate();
      }
      const models = await withTimeout(
        vscode.lm.selectChatModels({ vendor: 'copilot' }),
        SELECT_MODELS_TIMEOUT_MS,
        'selectChatModels (availability check)'
      );
      ReviewLogger.log(`Copilot models available: ${models.length}`, 'info');
      return models.length > 0;
    } catch (err: any) {
      ReviewLogger.log(`isAvailable error: ${err.message}`, 'warn');
      return false;
    }
  }

  // @group Query : Non-streaming query
  async query(prompt: string): Promise<string> {
    const model = await this.selectModel();
    ReviewLogger.log(`Sending request to ${model.id}…`, 'request');

    const cts = new vscode.CancellationTokenSource();
    try {
      const response = await withTimeout(
        model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, cts.token),
        SEND_REQUEST_TIMEOUT_MS,
        `sendRequest to ${model.id}`
      );

      let result = '';
      let firstChunk = true;
      for await (const chunk of response.text) {
        if (firstChunk) { ReviewLogger.log('First token received', 'response'); firstChunk = false; }
        result += chunk;
      }
      ReviewLogger.log(`Response complete (${result.length} chars)`, 'response');
      return result;
    } finally {
      cts.dispose();
    }
  }

  // @group Query : Streaming query
  async queryStream(prompt: string, onChunk: (chunk: string) => void): Promise<void> {
    const model = await this.selectModel();
    ReviewLogger.log(`Sending streaming request to ${model.id}…`, 'request');

    const cts = new vscode.CancellationTokenSource();
    try {
      const response = await withTimeout(
        model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, cts.token),
        SEND_REQUEST_TIMEOUT_MS,
        `sendRequest to ${model.id}`
      );

      let chars = 0;
      let firstChunk = true;
      for await (const chunk of response.text) {
        if (firstChunk) { ReviewLogger.log('First token received — streaming…', 'response'); firstChunk = false; }
        chars += chunk.length;
        onChunk(chunk);
      }
      ReviewLogger.log(`Stream complete (${chars} chars)`, 'response');
    } finally {
      cts.dispose();
    }
  }

  // @group ModelSelection : Pick cheapest available Copilot model
  private async selectModel(): Promise<vscode.LanguageModelChat> {
    const config = vscode.workspace.getConfiguration('prReviewer.ai');
    const preferred = config.get<string>('copilotModel', 'gpt-4o-mini');

    ReviewLogger.log(`Selecting model — preferred: "${preferred}"`, 'model');

    // 1. Try preferred family with timeout
    ReviewLogger.log('Calling selectChatModels (this can take a few seconds)…', 'model');
    let models = await withTimeout(
      vscode.lm.selectChatModels({ vendor: 'copilot', family: preferred }),
      SELECT_MODELS_TIMEOUT_MS,
      `selectChatModels family="${preferred}"`
    );

    // 2. Fall back to gpt-4o-mini
    if (models.length === 0 && preferred !== 'gpt-4o-mini') {
      ReviewLogger.log(`Family "${preferred}" not found — trying gpt-4o-mini`, 'warn');
      models = await withTimeout(
        vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4o-mini' }),
        SELECT_MODELS_TIMEOUT_MS,
        'selectChatModels family="gpt-4o-mini"'
      );
    }

    // 3. Last resort: fetch all models and pick the cheapest by cost metadata.
    //
    // The Copilot extension sets modelPickerPriceCategory ("low"|"medium"|"high"|"very_high")
    // and modelPickerCategory ("lightweight"|"versatile"|"powerful") on the objects it vends
    // via vscode.lm — the same way it sets `family` and `maxInputTokens` (both undocumented
    // but stable in practice). Using these means new models are ranked automatically without
    // any list to maintain.
    if (models.length === 0) {
      ReviewLogger.log('Scanning all available Copilot models…', 'warn');
      const all = await withTimeout(
        vscode.lm.selectChatModels({ vendor: 'copilot' }),
        SELECT_MODELS_TIMEOUT_MS,
        'selectChatModels (all)'
      );
      ReviewLogger.log(
        `Available: ${all.map(m => (m as any).family ?? m.id).join(', ') || 'none'}`,
        'model'
      );

      // Prefer non-powerful models; if all are powerful, allow any.
      const affordable = all.filter(m => (m as any).modelPickerCategory !== 'powerful');
      models = sortByCost(affordable.length > 0 ? affordable : all);
    }

    if (models.length === 0) {
      const msg = 'No Copilot models available. Is GitHub Copilot Chat installed and signed in?';
      ReviewLogger.log(msg, 'error');
      throw new Error(msg);
    }

    const model =
      models.find(m => (m as any).family === preferred) ??
      models.find(m => (m as any).family === 'gpt-4o-mini') ??
      models[0];

    ReviewLogger.log(`Using model: ${model.id}  (family: ${(model as any).family ?? 'unknown'})`, 'model');
    return model;
  }
}
