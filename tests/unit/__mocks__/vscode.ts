// @group TestSetup : Minimal VS Code API stub for unit tests
// Only surfaces the APIs used by the modules under test. Add entries here as
// new vscode APIs are consumed by production code.

export const window = {
  createOutputChannel: () => ({
    appendLine: () => {},
    show:       () => {},
  }),
};

export const workspace = {
  getConfiguration: () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
  }),
};

export const lm = {
  selectChatModels: async () => [],
};

export class CancellationTokenSource {
  token = { isCancellationRequested: false };
  dispose() {}
}

export const LanguageModelChatMessage = {
  User: (content: string) => ({ role: 'user', content }),
};

export enum ViewColumn { One = 1 }
export enum ProgressLocation { Notification = 15 }
export enum ConfigurationTarget { Global = 1 }
