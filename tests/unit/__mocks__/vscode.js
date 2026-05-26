"use strict";
// @group TestSetup : Minimal VS Code API stub for unit tests
// Only surfaces the APIs used by the modules under test. Add entries here as
// new vscode APIs are consumed by production code.
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConfigurationTarget = exports.ProgressLocation = exports.ViewColumn = exports.LanguageModelChatMessage = exports.CancellationTokenSource = exports.lm = exports.workspace = exports.window = void 0;
exports.window = {
    createOutputChannel: () => ({
        appendLine: () => { },
        show: () => { },
    }),
};
exports.workspace = {
    getConfiguration: () => ({
        get: (_key, defaultValue) => defaultValue,
    }),
};
exports.lm = {
    selectChatModels: async () => [],
};
class CancellationTokenSource {
    constructor() {
        this.token = { isCancellationRequested: false };
    }
    dispose() { }
}
exports.CancellationTokenSource = CancellationTokenSource;
exports.LanguageModelChatMessage = {
    User: (content) => ({ role: 'user', content }),
};
var ViewColumn;
(function (ViewColumn) {
    ViewColumn[ViewColumn["One"] = 1] = "One";
})(ViewColumn || (exports.ViewColumn = ViewColumn = {}));
var ProgressLocation;
(function (ProgressLocation) {
    ProgressLocation[ProgressLocation["Notification"] = 15] = "Notification";
})(ProgressLocation || (exports.ProgressLocation = ProgressLocation = {}));
var ConfigurationTarget;
(function (ConfigurationTarget) {
    ConfigurationTarget[ConfigurationTarget["Global"] = 1] = "Global";
})(ConfigurationTarget || (exports.ConfigurationTarget = ConfigurationTarget = {}));
//# sourceMappingURL=vscode.js.map