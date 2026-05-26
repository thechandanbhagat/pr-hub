import * as vscode from 'vscode';
import { CopilotService, SECRET_GITHUB_TOKEN, SECRET_OPENAI_KEY, SECRET_AZURE_OPENAI_KEY } from '../ai/CopilotService';

// @group Constants : Available models per provider (static defaults)
const PROVIDER_MODELS: Record<string, Array<{ id: string; label: string }>> = {
  'github-models': [
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini (Free — recommended)' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'phi-3.5-mini', label: 'Phi-3.5 Mini (Free, fast)' },
    { id: 'mistral-small', label: 'Mistral Small (Free)' },
    { id: 'meta-llama-3.1-8b-instruct', label: 'Llama 3.1 8B Instruct (Free)' },
    { id: 'meta-llama-3.1-70b-instruct', label: 'Llama 3.1 70B Instruct (Free)' },
  ],
  'openai': [
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini (cheapest)' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo' },
  ],
  'azure-openai': [
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-35-turbo', label: 'GPT-3.5 Turbo' },
  ],
  'copilot': [
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini (recommended)' },
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'claude-3.5-sonnet', label: 'Claude 3.5 Sonnet' },
    { id: 'o1-mini', label: 'o1 Mini' },
  ],
};

// @group Helpers : Timeout wrapper for Thenable (same pattern as CopilotProvider)
function withTimeout<T>(thenable: Thenable<T>, ms: number): Promise<T> {
  let handle: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new Error(`Timed out after ${ms / 1000}s`)), ms);
  });
  return Promise.race([Promise.resolve(thenable), timeout]).finally(() => clearTimeout(handle));
}

// @group AISettingsPanel : Webview panel for configuring AI provider and encrypted credentials
export class AISettingsPanel {
  private static currentPanel?: AISettingsPanel;
  private readonly panel: vscode.WebviewPanel;
  private readonly secrets: vscode.SecretStorage;
  private disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel, secrets: vscode.SecretStorage) {
    this.panel = panel;
    this.secrets = secrets;
    this.panel.webview.html = this.getHtml();
    this.panel.webview.onDidReceiveMessage(msg => this.handleMessage(msg), null, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  public static createOrShow(secrets: vscode.SecretStorage): AISettingsPanel {
    if (AISettingsPanel.currentPanel) {
      AISettingsPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      return AISettingsPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      'aiSettings',
      'PR Hub — AI Settings',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );

    AISettingsPanel.currentPanel = new AISettingsPanel(panel, secrets);
    return AISettingsPanel.currentPanel;
  }

  // @group MessageHandling : Handle webview → extension messages
  private async handleMessage(message: any): Promise<void> {
    switch (message.command) {
      case 'getSettings':
        await this.sendCurrentSettings();
        break;
      case 'saveSettings':
        await this.saveSettings(message.payload);
        break;
      case 'testConnection':
        await this.testConnection();
        break;
      case 'listCopilotModels':
        await this.listCopilotModels();
        break;
    }
  }

  // @group SettingsIO : Read current settings and secrets, push to webview
  private async sendCurrentSettings(): Promise<void> {
    const config = vscode.workspace.getConfiguration('prReviewer.ai');

    const provider = config.get<string>('provider', 'github-models');
    const model = config.get<string>('model', 'gpt-4o-mini');
    const copilotModel = config.get<string>('copilotModel', 'gpt-4o-mini');
    const azureEndpoint = config.get<string>('azureOpenaiEndpoint', '');

    const githubToken = (await this.secrets.get(SECRET_GITHUB_TOKEN)) ?? '';
    const openaiKey = (await this.secrets.get(SECRET_OPENAI_KEY)) ?? '';
    const azureKey = (await this.secrets.get(SECRET_AZURE_OPENAI_KEY)) ?? '';

    this.panel.webview.postMessage({
      command: 'settings',
      payload: {
        provider,
        model,
        copilotModel,
        azureEndpoint,
        providerModels: PROVIDER_MODELS,
        hasGithubToken: githubToken.length > 0,
        hasOpenaiKey: openaiKey.length > 0,
        hasAzureKey: azureKey.length > 0,
        githubTokenHint: githubToken ? `${githubToken.slice(0, 8)}…` : '',
        openaiKeyHint: openaiKey ? `${openaiKey.slice(0, 8)}…` : '',
        azureKeyHint: azureKey ? `${azureKey.slice(0, 8)}…` : '',
      }
    });
  }

  // @group CopilotModels : Query VS Code LM API for live Copilot model list
  private async listCopilotModels(): Promise<void> {
    this.panel.webview.postMessage({ command: 'copilotModelsLoading' });
    try {
      const ext = vscode.extensions.getExtension('GitHub.copilot-chat');
      if (!ext) {
        this.panel.webview.postMessage({
          command: 'copilotModels',
          error: 'GitHub Copilot Chat extension not found. Install it from the Extensions marketplace.'
        });
        return;
      }
      if (!ext.isActive) {
        await ext.activate();
      }

      const all = await withTimeout(
        vscode.lm.selectChatModels({ vendor: 'copilot' }),
        10_000
      );

      if (all.length === 0) {
        this.panel.webview.postMessage({
          command: 'copilotModels',
          error: 'No Copilot models returned. Make sure you are signed in to GitHub Copilot.'
        });
        return;
      }

      const models = all.map(m => ({
        id: (m as any).family ?? m.id,
        label: `${(m as any).family ?? m.id}  (id: ${m.id})`,
        fullId: m.id,
        maxTokens: (m as any).maxInputTokens ?? null,
      }));

      this.panel.webview.postMessage({ command: 'copilotModels', models });
    } catch (err: any) {
      this.panel.webview.postMessage({
        command: 'copilotModels',
        error: `Failed to list models: ${err.message}`
      });
    }
  }

  // @group SettingsIO : Persist provider/model to settings, API keys to SecretStorage
  private async saveSettings(payload: any): Promise<void> {
    const config = vscode.workspace.getConfiguration('prReviewer.ai');

    await config.update('provider', payload.provider, vscode.ConfigurationTarget.Global);
    await config.update('model', payload.model, vscode.ConfigurationTarget.Global);

    if (payload.provider === 'copilot') {
      await config.update('copilotModel', payload.model, vscode.ConfigurationTarget.Global);
    }

    if (payload.provider === 'azure-openai' && payload.azureEndpoint) {
      await config.update('azureOpenaiEndpoint', payload.azureEndpoint, vscode.ConfigurationTarget.Global);
    }

    if (payload.githubToken) {
      await this.secrets.store(SECRET_GITHUB_TOKEN, payload.githubToken);
    } else if (payload.clearGithubToken) {
      await this.secrets.delete(SECRET_GITHUB_TOKEN);
    }

    if (payload.openaiKey) {
      await this.secrets.store(SECRET_OPENAI_KEY, payload.openaiKey);
    } else if (payload.clearOpenaiKey) {
      await this.secrets.delete(SECRET_OPENAI_KEY);
    }

    if (payload.azureKey) {
      await this.secrets.store(SECRET_AZURE_OPENAI_KEY, payload.azureKey);
    } else if (payload.clearAzureKey) {
      await this.secrets.delete(SECRET_AZURE_OPENAI_KEY);
    }

    CopilotService.getInstance().resetProvider();

    this.panel.webview.postMessage({ command: 'saved' });
    vscode.window.showInformationMessage('AI settings saved. API keys stored encrypted.');
  }

  // @group TestConnection : Test the current AI provider configuration
  private async testConnection(): Promise<void> {
    this.panel.webview.postMessage({ command: 'testing' });
    try {
      CopilotService.getInstance().resetProvider();
      const isAvailable = await CopilotService.getInstance().isCopilotAvailable();
      const name = await CopilotService.getInstance().getProviderName();
      if (isAvailable) {
        this.panel.webview.postMessage({ command: 'testResult', ok: true, message: `✓ ${name} is ready.` });
      } else {
        this.panel.webview.postMessage({ command: 'testResult', ok: false, message: `${name} is not available. Check your credentials.` });
      }
    } catch (err: any) {
      this.panel.webview.postMessage({ command: 'testResult', ok: false, message: err.message });
    }
  }

  private dispose(): void {
    AISettingsPanel.currentPanel = undefined;
    this.panel.dispose();
    for (const d of this.disposables) { d.dispose(); }
    this.disposables = [];
  }

  // @group WebviewHTML : Settings form HTML
  private getHtml(): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <title>AI Settings</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 24px 32px;
      max-width: 700px;
      margin: 0 auto;
      line-height: 1.6;
    }
    h1 { font-size: 1.4em; margin: 0 0 4px; }
    .subtitle { color: var(--vscode-descriptionForeground); font-size: 0.88em; margin-bottom: 28px; }
    .section { margin-bottom: 24px; }
    .section-title {
      font-size: 0.78em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em;
      color: var(--vscode-descriptionForeground); margin-bottom: 10px; padding-bottom: 4px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    label { display: block; font-size: 0.9em; margin-bottom: 4px; font-weight: 500; }
    .hint { font-size: 0.8em; color: var(--vscode-descriptionForeground); margin-bottom: 10px; }
    select, input[type="text"], input[type="password"] {
      width: 100%; padding: 7px 10px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px; font-family: inherit; font-size: 0.9em; outline: none; margin-bottom: 14px;
    }
    select:focus, input:focus { border-color: var(--vscode-focusBorder); }
    .field-row { display: flex; gap: 8px; align-items: flex-start; }
    .field-row input { flex: 1; margin-bottom: 0; }
    .clear-btn {
      padding: 7px 12px; background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground); border: none; border-radius: 4px;
      cursor: pointer; font-size: 0.82em; white-space: nowrap; height: 34px;
    }
    .clear-btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .key-status { font-size: 0.8em; margin-bottom: 14px; padding: 4px 8px; border-radius: 3px; }
    .key-set { background: var(--vscode-diffEditor-insertedLineBackground); color: var(--vscode-terminal-ansiGreen); }
    .key-missing { background: var(--vscode-diffEditor-removedLineBackground); color: var(--vscode-errorForeground); }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 8px; }
    button.primary {
      padding: 8px 18px; background: var(--vscode-button-background);
      color: var(--vscode-button-foreground); border: none; border-radius: 4px;
      cursor: pointer; font-size: 0.9em;
    }
    button.primary:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary {
      padding: 8px 18px; background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground); border: none; border-radius: 4px;
      cursor: pointer; font-size: 0.9em;
    }
    button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .status-msg {
      margin-top: 12px; padding: 8px 12px; border-radius: 4px;
      font-size: 0.88em; display: none;
    }
    .status-msg.ok  { background: var(--vscode-diffEditor-insertedLineBackground); color: var(--vscode-terminal-ansiGreen); display: block; }
    .status-msg.err { background: var(--vscode-diffEditor-removedLineBackground); color: var(--vscode-errorForeground); display: block; }
    .status-msg.info { background: var(--vscode-textBlockQuote-background); color: var(--vscode-foreground); display: block; }
    .hidden { display: none !important; }
    .free-badge {
      display: inline-block; font-size: 0.72em; background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground); padding: 1px 6px; border-radius: 10px;
      margin-left: 6px; vertical-align: middle;
    }
    .warning-box {
      background: var(--vscode-inputValidation-warningBackground);
      border: 1px solid var(--vscode-inputValidation-warningBorder);
      color: var(--vscode-inputValidation-warningForeground);
      padding: 8px 12px; border-radius: 4px; font-size: 0.84em; margin-bottom: 14px;
    }
    /* Copilot model table */
    #copilot-models-wrap { margin-top: 8px; }
    #copilot-models-error { color: var(--vscode-errorForeground); font-size: 0.84em; margin-top: 6px; }
    .model-table { width: 100%; border-collapse: collapse; font-size: 0.82em; margin-top: 8px; }
    .model-table th {
      text-align: left; padding: 4px 8px; font-weight: 600;
      border-bottom: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
    }
    .model-table td { padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
    .model-table tr:hover td { background: var(--vscode-list-hoverBackground); }
    .use-btn {
      padding: 2px 8px; font-size: 0.78em;
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; border-radius: 3px; cursor: pointer;
    }
    .use-btn:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <h1>AI Provider Settings</h1>
  <p class="subtitle">Choose your AI provider and model. API keys are stored <strong>encrypted</strong> in VS Code's secret storage — never in plain text.</p>

  <div id="loading" class="hint">Loading settings…</div>
  <div id="form-root" class="hidden">

    <!-- Provider selection -->
    <div class="section">
      <div class="section-title">Provider</div>
      <label for="provider">AI Provider</label>
      <select id="provider" onchange="onProviderChange()">
        <option value="github-models">GitHub Models (Free with GitHub account)</option>
        <option value="copilot">GitHub Copilot Chat (requires Copilot subscription)</option>
        <option value="openai">OpenAI</option>
        <option value="azure-openai">Azure OpenAI</option>
      </select>

      <label for="model">Model</label>
      <select id="model"></select>
      <div id="model-hint" class="hint"></div>
    </div>

    <!-- GitHub Models credentials -->
    <div id="section-github-models" class="section hidden">
      <div class="section-title">GitHub Models Credentials <span class="free-badge">FREE</span></div>
      <div class="hint">Requires a GitHub Personal Access Token (classic). Free tier via GitHub Models marketplace.</div>
      <div id="github-token-status" class="key-status key-missing">No token stored</div>
      <label for="github-token">Personal Access Token</label>
      <div class="field-row">
        <input type="password" id="github-token" placeholder="ghp_… (leave blank to keep existing)">
        <button class="clear-btn" onclick="clearKey('github')">Clear</button>
      </div>
    </div>

    <!-- OpenAI credentials -->
    <div id="section-openai" class="section hidden">
      <div class="section-title">OpenAI Credentials</div>
      <div id="openai-key-status" class="key-status key-missing">No API key stored</div>
      <label for="openai-key">API Key</label>
      <div class="field-row">
        <input type="password" id="openai-key" placeholder="sk-… (leave blank to keep existing)">
        <button class="clear-btn" onclick="clearKey('openai')">Clear</button>
      </div>
    </div>

    <!-- Azure OpenAI credentials -->
    <div id="section-azure-openai" class="section hidden">
      <div class="section-title">Azure OpenAI Credentials</div>
      <div id="azure-key-status" class="key-status key-missing">No API key stored</div>
      <label for="azure-endpoint">Endpoint URL</label>
      <input type="text" id="azure-endpoint" placeholder="https://your-resource.openai.azure.com/">
      <label for="azure-key">API Key</label>
      <div class="field-row">
        <input type="password" id="azure-key" placeholder="Leave blank to keep existing">
        <button class="clear-btn" onclick="clearKey('azure')">Clear</button>
      </div>
    </div>

    <!-- Copilot section -->
    <div id="section-copilot" class="section hidden">
      <div class="section-title">GitHub Copilot Chat</div>
      <div class="hint">No API key needed — uses your Copilot subscription via VS Code's Language Model API.</div>
      <div class="warning-box">
        ⚠️ <strong>Important:</strong> Without explicit model selection, VS Code may pick an expensive model (e.g. Claude Opus).
        Select a model above — default is <strong>GPT-4o Mini</strong> (included in all Copilot plans at no extra cost).
      </div>

      <div id="copilot-models-wrap">
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:8px;">
          <strong style="font-size:0.88em;">Available Models from VS Code</strong>
          <button class="secondary" style="padding:4px 12px; font-size:0.82em;" onclick="detectCopilotModels()">
            Detect Live Models
          </button>
          <span id="copilot-models-spinner" class="hidden" style="font-size:0.8em; color:var(--vscode-descriptionForeground);">Querying Copilot…</span>
        </div>
        <div id="copilot-models-error" class="hidden"></div>
        <div id="copilot-models-table" class="hidden">
          <table class="model-table">
            <thead><tr><th>Family / ID</th><th>Full Model ID</th><th>Max Tokens</th><th></th></tr></thead>
            <tbody id="copilot-models-body"></tbody>
          </table>
        </div>
        <div id="copilot-models-empty" class="hint hidden">Click "Detect Live Models" to query which Copilot models VS Code can currently access.</div>
      </div>
    </div>

    <div class="actions">
      <button class="primary" onclick="save()">Save Settings</button>
      <button class="secondary" onclick="testConnection()">Test Connection</button>
    </div>

    <div id="status-msg" class="status-msg"></div>
  </div>

  <script>
  (function() {
    'use strict';
    var vscode = acquireVsCodeApi();
    var clearFlags = { github: false, openai: false, azure: false };
    var providerModels = {};
    var pendingTest = false;

    // Request settings on load
    vscode.postMessage({ command: 'getSettings' });

    // Show empty hint for copilot models by default
    document.getElementById('copilot-models-empty').classList.remove('hidden');

    window.addEventListener('message', function(event) {
      var msg = event.data;
      if (msg.command === 'settings') {
        applySettings(msg.payload);
      } else if (msg.command === 'saved') {
        showStatus('Settings saved successfully.', 'ok');
        if (pendingTest) {
          pendingTest = false;
          vscode.postMessage({ command: 'testConnection' });
        }
      } else if (msg.command === 'testing') {
        showStatus('Testing connection…', 'info');
      } else if (msg.command === 'testResult') {
        showStatus(msg.message, msg.ok ? 'ok' : 'err');
      } else if (msg.command === 'copilotModelsLoading') {
        document.getElementById('copilot-models-spinner').classList.remove('hidden');
        document.getElementById('copilot-models-error').classList.add('hidden');
        document.getElementById('copilot-models-table').classList.add('hidden');
        document.getElementById('copilot-models-empty').classList.add('hidden');
      } else if (msg.command === 'copilotModels') {
        document.getElementById('copilot-models-spinner').classList.add('hidden');
        if (msg.error) {
          var errEl = document.getElementById('copilot-models-error');
          errEl.textContent = msg.error;
          errEl.classList.remove('hidden');
        } else {
          renderCopilotModels(msg.models);
        }
      }
    });

    function applySettings(s) {
      providerModels = s.providerModels;
      document.getElementById('provider').value = s.provider;
      onProviderChange(s.provider === 'copilot' ? s.copilotModel : s.model);

      if (s.azureEndpoint) {
        document.getElementById('azure-endpoint').value = s.azureEndpoint;
      }

      updateKeyStatus('github-token-status', s.hasGithubToken, s.githubTokenHint);
      updateKeyStatus('openai-key-status', s.hasOpenaiKey, s.openaiKeyHint);
      updateKeyStatus('azure-key-status', s.hasAzureKey, s.azureKeyHint);

      document.getElementById('loading').classList.add('hidden');
      document.getElementById('form-root').classList.remove('hidden');
    }

    function updateKeyStatus(elemId, isSet, hint) {
      var el = document.getElementById(elemId);
      if (isSet) {
        el.className = 'key-status key-set';
        el.textContent = '\u2713 Stored encrypted: ' + hint;
      } else {
        el.className = 'key-status key-missing';
        el.textContent = 'No key stored';
      }
    }

    window.onProviderChange = function(selectedModel) {
      var provider = document.getElementById('provider').value;
      var models = providerModels[provider] || [];

      var modelSelect = document.getElementById('model');
      modelSelect.innerHTML = '';
      models.forEach(function(m) {
        var opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        if (selectedModel && m.id === selectedModel) { opt.selected = true; }
        modelSelect.appendChild(opt);
      });

      var sections = ['github-models', 'openai', 'azure-openai', 'copilot'];
      sections.forEach(function(s) {
        var el = document.getElementById('section-' + s);
        if (el) { el.classList.toggle('hidden', s !== provider); }
      });

      var hints = {
        'github-models': 'Free tier available — gpt-4o-mini is the best cost-free option.',
        'copilot': 'gpt-4o-mini is included in Copilot plans. Use "Detect Live Models" to see what VS Code can actually access.',
        'openai': 'gpt-4o-mini is the most cost-effective option for code review.',
        'azure-openai': 'Ensure the model is deployed in your Azure OpenAI resource.'
      };
      document.getElementById('model-hint').textContent = hints[provider] || '';
    };

    window.detectCopilotModels = function() {
      vscode.postMessage({ command: 'listCopilotModels' });
    };

    function renderCopilotModels(models) {
      var tbody = document.getElementById('copilot-models-body');
      tbody.innerHTML = '';
      models.forEach(function(m) {
        var tr = document.createElement('tr');
        var tokens = m.maxTokens ? m.maxTokens.toLocaleString() + ' tokens' : '—';
        tr.innerHTML =
          '<td><strong>' + esc(m.id) + '</strong></td>' +
          '<td style="font-family:monospace;font-size:0.9em;">' + esc(m.fullId) + '</td>' +
          '<td>' + tokens + '</td>' +
          '<td><button class="use-btn" onclick="useModel(\'' + esc(m.id) + '\')">Use</button></td>';
        tbody.appendChild(tr);
      });
      document.getElementById('copilot-models-table').classList.remove('hidden');
      document.getElementById('copilot-models-empty').classList.add('hidden');

      // Also update the model dropdown with live data
      var modelSelect = document.getElementById('model');
      var currentVal = modelSelect.value;
      modelSelect.innerHTML = '';
      models.forEach(function(m) {
        var opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.id + (m.maxTokens ? '  (' + m.maxTokens.toLocaleString() + ' tok)' : '');
        if (m.id === currentVal) { opt.selected = true; }
        modelSelect.appendChild(opt);
      });
    }

    window.useModel = function(modelId) {
      var modelSelect = document.getElementById('model');
      for (var i = 0; i < modelSelect.options.length; i++) {
        if (modelSelect.options[i].value === modelId) {
          modelSelect.selectedIndex = i;
          return;
        }
      }
      // If not in dropdown yet, add it
      var opt = document.createElement('option');
      opt.value = modelId;
      opt.textContent = modelId;
      opt.selected = true;
      modelSelect.appendChild(opt);
    };

    window.clearKey = function(type) {
      clearFlags[type] = true;
      var statusMap = { github: 'github-token-status', openai: 'openai-key-status', azure: 'azure-key-status' };
      var el = document.getElementById(statusMap[type]);
      el.className = 'key-status key-missing';
      el.textContent = 'Will be cleared on save';
    };

    window.save = function() {
      var provider = document.getElementById('provider').value;
      var model = document.getElementById('model').value;
      var githubToken = document.getElementById('github-token').value.trim();
      var openaiKey = document.getElementById('openai-key').value.trim();
      var azureKey = document.getElementById('azure-key').value.trim();
      var azureEndpoint = document.getElementById('azure-endpoint').value.trim();

      vscode.postMessage({
        command: 'saveSettings',
        payload: {
          provider: provider,
          model: model,
          azureEndpoint: azureEndpoint,
          githubToken: githubToken || null,
          openaiKey: openaiKey || null,
          azureKey: azureKey || null,
          clearGithubToken: clearFlags.github && !githubToken,
          clearOpenaiKey: clearFlags.openai && !openaiKey,
          clearAzureKey: clearFlags.azure && !azureKey,
        }
      });

      clearFlags = { github: false, openai: false, azure: false };
    };

    window.testConnection = function() {
      pendingTest = true;
      window.save(); // testConnection fires after 'saved' is received
    };

    function showStatus(msg, type) {
      var el = document.getElementById('status-msg');
      el.textContent = msg;
      el.className = 'status-msg ' + type;
    }

    function esc(s) {
      return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }
  }());
  </script>
</body>
</html>`;
  }
}
