import * as vscode from 'vscode';
import { ReviewLogger, LogLevel } from '../utils/ReviewLogger';

// @group AIReviewPanel : AI review webview panel

interface LogEntry { ts: string; level: string; text: string; }

/**
 * Webview panel that displays a completed AI review.
 *
 * Design: NO postMessage / ready-handshake.
 * Logs are accumulated in the extension process.
 * When the review finishes, the full HTML (logs + rendered content) is written
 * to webview.html in one shot — guaranteed to render regardless of timing.
 * Live progress is visible in: VS Code progress notification + Output → PR Hub.
 *
 * Content is embedded via a JSON data island (<script type="application/json">)
 * to avoid all template-literal escaping hazards.
 */
export class AIReviewPanel {
  private static currentPanel?: AIReviewPanel;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private logEntries: LogEntry[] = [];

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    this.panel.webview.html = this.buildHtml('loading', '', []);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  // @group Lifecycle
  public static createOrShow(_extensionUri: vscode.Uri, title: string): AIReviewPanel {
    if (AIReviewPanel.currentPanel) {
      AIReviewPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      AIReviewPanel.currentPanel.panel.title = title;
      AIReviewPanel.currentPanel.reset();
      return AIReviewPanel.currentPanel;
    }
    const panel = vscode.window.createWebviewPanel(
      'aiReview', title, vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    AIReviewPanel.currentPanel = new AIReviewPanel(panel);
    return AIReviewPanel.currentPanel;
  }

  private reset(): void {
    this.logEntries = [];
    this.panel.webview.html = this.buildHtml('loading', '', []);
  }

  // @group Logger : Accumulate log entries in the extension process
  public startLogging(): void {
    this.logEntries = [];
    ReviewLogger.setSession((message: string, level: LogLevel = 'info') => {
      this.logEntries.push({ ts: new Date().toTimeString().slice(0, 8), level, text: message });
    });
  }

  public stopLogging(): void { ReviewLogger.setSession(null); }

  // @group Content : Rebuild HTML with all data embedded — no postMessage needed
  public show(markdown: string): void {
    this.stopLogging();
    this.panel.webview.html = this.buildHtml('done', markdown, this.logEntries);
  }

  public error(message: string): void {
    this.stopLogging();
    this.panel.webview.html = this.buildHtml('error', message, this.logEntries);
  }

  private dispose(): void {
    this.stopLogging();
    AIReviewPanel.currentPanel = undefined;
    this.panel.dispose();
    for (const d of this.disposables) { d.dispose(); }
    this.disposables = [];
  }

  // @group WebviewHTML : Generate complete self-contained page
  private buildHtml(state: 'loading' | 'done' | 'error', content: string, logs: LogEntry[]): string {
    // Escape </script so the data island cannot prematurely close the <script> tag,
    // which would break JSON.parse and permanently freeze the spinner.
    const dataIsland = JSON.stringify({ state, content, logs })
      .replace(/<\/script/gi, '<\\/script');

    // Server-render the initial visible state so the correct UI shows even before
    // JS runs (or if JS fails due to a parse error in the content).
    const spinnerHtml = state === 'loading' ? '<span class="spinner"></span>' : '';
    const statusText  = state === 'loading'
      ? 'Waiting for AI response\u2026'
      : state === 'done'
        ? 'Review complete'
        : 'Review failed';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <title>AI Review</title>
  <script type="application/json" id="review-data">${dataIsland}</script>
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 20px 28px;
      max-width: 900px;
      margin: 0 auto;
      line-height: 1.65;
    }
    #status {
      display: flex; align-items: center; gap: 8px;
      color: var(--vscode-descriptionForeground);
      font-size: 0.82em; margin-bottom: 14px; padding-top: 4px;
    }
    .spinner {
      width: 10px; height: 10px; flex-shrink: 0;
      border: 2px solid var(--vscode-descriptionForeground);
      border-top-color: transparent; border-radius: 50%;
      animation: spin 0.7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    #log-wrap { margin-bottom: 16px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; overflow: hidden; }
    #log-hdr {
      display: flex; justify-content: space-between; align-items: center;
      padding: 5px 10px; cursor: pointer; user-select: none;
      background: var(--vscode-sideBarSectionHeader-background, var(--vscode-editor-background));
      border-bottom: 1px solid var(--vscode-panel-border);
      font-size: 0.79em; font-weight: 600;
    }
    #log-hdr:hover { background: var(--vscode-list-hoverBackground); }
    #log-arrow { transition: transform 0.15s; }
    #log-hdr.collapsed #log-arrow { transform: rotate(-90deg); }
    #log-body {
      max-height: 200px; overflow-y: auto;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.77em; line-height: 1.5;
      background: var(--vscode-terminal-background, var(--vscode-editor-background));
    }
    #log-body.hidden { display: none; }
    .le { display: flex; gap: 6px; padding: 2px 10px; }
    .le:hover { background: var(--vscode-list-hoverBackground); }
    .le-ts { color: var(--vscode-descriptionForeground); flex-shrink: 0; min-width: 58px; }
    .le-b {
      flex-shrink: 0; font-size: 0.72em; font-weight: 700;
      padding: 0 4px; border-radius: 3px; min-width: 60px; text-align: center;
      text-transform: uppercase; line-height: 1.7;
    }
    .b-info     { color: #7ec8f9; border: 1px solid #1e4a72; }
    .b-model    { color: #8dc87e; border: 1px solid #2d4a1e; }
    .b-request  { color: #e0a060; border: 1px solid #4a3a1e; }
    .b-response { color: #b07ef9; border: 1px solid #2e1e4a; }
    .b-warn     { color: #d4c000; border: 1px solid #4a3e00; }
    .b-error    { color: #f97c7c; border: 1px solid #4a1e1e; }
    .le-msg { color: var(--vscode-foreground); flex: 1; word-break: break-word; }

    #content { padding-top: 4px; }
    h1 { font-size: 1.35em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 0.3em; margin: 0.5em 0 0.4em; }
    h2 { font-size: 1.12em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 0.2em; margin: 1.4em 0 0.3em; }
    h3 { font-size: 1em; color: var(--vscode-textLink-foreground); margin: 1.1em 0 0.25em; }
    h4 { font-size: 0.95em; margin: 0.9em 0 0.2em; }
    p  { margin: 0.4em 0; }
    ul, ol { padding-left: 1.5em; margin: 0.4em 0; }
    li { margin: 0.25em 0; }
    blockquote { border-left: 3px solid var(--vscode-textBlockQuote-border); padding: 2px 12px; margin: 0.5em 0; }
    code {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.87em; background: var(--vscode-textCodeBlock-background);
      padding: 0.1em 0.4em; border-radius: 3px;
    }
    pre {
      background: var(--vscode-textCodeBlock-background);
      padding: 10px 14px; border-radius: 5px; overflow-x: auto;
      margin: 0.7em 0; border: 1px solid var(--vscode-panel-border);
    }
    pre code { background: none; padding: 0; font-size: 0.9em; }
    hr { border: none; border-top: 1px solid var(--vscode-panel-border); margin: 1em 0; }
    strong { font-weight: 600; }
    .err-box {
      color: var(--vscode-errorForeground);
      background: var(--vscode-inputValidation-errorBackground);
      border: 1px solid var(--vscode-inputValidation-errorBorder);
      padding: 12px 16px; border-radius: 4px; white-space: pre-wrap; margin-top: 8px;
    }
  </style>
</head>
<body>
  <div id="status">${spinnerHtml}<span id="status-txt">${statusText}</span></div>
  <div id="log-wrap" style="display:none">
    <div id="log-hdr"><span id="log-title">Activity Log</span><span id="log-arrow">&#x25BE;</span></div>
    <div id="log-body"></div>
  </div>
  <div id="content"></div>

<script>
(function () {
  'use strict';

  // ── Read embedded data island ──────────────────────────────────────────────
  var dataEl = document.getElementById('review-data');
  var data = dataEl ? JSON.parse(dataEl.textContent || '{}') : {};
  var state   = data.state   || 'loading';
  var content = data.content || '';
  var logs    = data.logs    || [];

  // ── Activity Log ───────────────────────────────────────────────────────────
  var logWrap = document.getElementById('log-wrap');
  var logBody = document.getElementById('log-body');
  var logHdr  = document.getElementById('log-hdr');
  var collapsed = false;

  if (logs.length > 0) {
    document.getElementById('log-title').textContent = 'Activity Log (' + logs.length + ' entries)';
    logs.forEach(function(e) {
      var row = document.createElement('div'); row.className = 'le';
      var ts  = document.createElement('span'); ts.className = 'le-ts'; ts.textContent = e.ts;
      var b   = document.createElement('span'); b.className  = 'le-b b-' + (e.level || 'info'); b.textContent = e.level || 'info';
      var msg = document.createElement('span'); msg.className = 'le-msg'; msg.textContent = e.text;
      row.appendChild(ts); row.appendChild(b); row.appendChild(msg);
      logBody.appendChild(row);
    });
    logWrap.style.display = '';
    // Scroll to bottom
    logBody.scrollTop = logBody.scrollHeight;
  }

  logHdr && logHdr.addEventListener('click', function() {
    collapsed = !collapsed;
    logBody.classList.toggle('hidden', collapsed);
    logHdr.classList.toggle('collapsed', collapsed);
  });

  // ── Status bar ─────────────────────────────────────────────────────────────
  // The status bar is already server-rendered to the correct state in the static
  // HTML, so no updates are strictly needed here. We still update for robustness
  // in case JS runs against stale static HTML from a cached webview frame.
  var statusEl  = document.getElementById('status');
  var statusTxt = document.getElementById('status-txt');
  var spinner   = statusEl ? statusEl.querySelector('.spinner') : null;

  if (state === 'loading') {
    if (statusTxt) { statusTxt.textContent = 'Waiting for AI response\u2026'; }
  } else if (state === 'done') {
    if (spinner)   { spinner.style.display = 'none'; }
    if (statusTxt) { statusTxt.textContent = 'Review complete'; }
  } else {
    if (spinner)   { spinner.style.display = 'none'; }
    if (statusTxt) { statusTxt.textContent = 'Review failed'; }
  }

  // ── Content ────────────────────────────────────────────────────────────────
  var contentEl = document.getElementById('content');

  if (state === 'error') {
    var box = document.createElement('div'); box.className = 'err-box';
    box.textContent = '\u26a0\ufe0f ' + content;
    contentEl.appendChild(box);
    return;
  }

  if (state !== 'done' || !content.trim()) { return; }

  // ── Markdown renderer ──────────────────────────────────────────────────────
  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function inl(s) {
    // Escape the raw string first so any HTML in the AI response is neutralised
    // before we insert our own safe tags. Captured groups below are already safe.
    s = esc(s);
    return s
      .replace(/\x60([^\x60\n]+)\x60/g, function(_,c){ return '<code>'+c+'</code>'; })
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>');
  }
  function md(text) {
    if (!text || !text.trim()) { return ''; }
    var blocks = [];
    var safe = text.replace(/\x60\x60\x60([\w-]*)[ \t]*\n([\s\S]*?)\x60\x60\x60/g, function(_, lang, code) {
      var i = blocks.length;
      blocks.push('<pre><code>' + esc(code.replace(/\n$/,'')) + '</code></pre>');
      return '\x00B' + i + '\x00';
    });
    var lines = safe.split('\n'), out = [], inUl = false, inOl = false;
    function closeList() {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    }
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (/^\x00B\d+\x00$/.test(t))   { closeList(); out.push(t); }
      else if (t.slice(0,5)==='#### ') { closeList(); out.push('<h4>'+inl(t.slice(5))+'</h4>'); }
      else if (t.slice(0,4)==='### ')  { closeList(); out.push('<h3>'+inl(t.slice(4))+'</h3>'); }
      else if (t.slice(0,3)==='## ')   { closeList(); out.push('<h2>'+inl(t.slice(3))+'</h2>'); }
      else if (t.slice(0,2)==='# ')    { closeList(); out.push('<h1>'+inl(t.slice(2))+'</h1>'); }
      else if (/^-{3,}$/.test(t))      { closeList(); out.push('<hr>'); }
      else if (t.slice(0,2)==='> ')    { closeList(); out.push('<blockquote><p>'+inl(t.slice(2))+'</p></blockquote>'); }
      else if (/^[-*] /.test(t)) {
        if (inOl){out.push('</ol>');inOl=false;} if(!inUl){out.push('<ul>');inUl=true;}
        out.push('<li>'+inl(t.slice(2))+'</li>');
      } else if (/^\d+\. /.test(t)) {
        if (inUl){out.push('</ul>');inUl=false;} if(!inOl){out.push('<ol>');inOl=true;}
        out.push('<li>'+inl(t.replace(/^\d+\. /,''))+'</li>');
      } else if (t === '') {
        closeList(); if (out.length && out[out.length-1] !== '<br>') { out.push('<br>'); }
      } else {
        closeList(); out.push('<p>'+inl(t)+'</p>');
      }
    }
    closeList();
    var html = out.join('');
    for (var j = 0; j < blocks.length; j++) { html = html.split('\x00B'+j+'\x00').join(blocks[j]); }
    return html;
  }

  contentEl.innerHTML = md(content) || '<p style="color:var(--vscode-descriptionForeground)">No content received.</p>';

}());
</script>
</body>
</html>`;
  }
}
