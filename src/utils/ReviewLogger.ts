import * as vscode from 'vscode';

// @group ReviewLogger : Shared session logger for AI review pipeline

export type LogLevel = 'info' | 'model' | 'request' | 'response' | 'warn' | 'error';

export type LogFn = (message: string, level?: LogLevel) => void;

// @group OutputChannel : VS Code output panel (lazy-init so it only appears when used)
let _outputChannel: vscode.OutputChannel | undefined;

function getOutputChannel(): vscode.OutputChannel {
  if (!_outputChannel) {
    _outputChannel = vscode.window.createOutputChannel('PR Hub');
  }
  return _outputChannel;
}

/**
 * Module-level review session logger.
 *
 * Every call writes to:
 *   1. The "PR Hub" VS Code Output Channel (View → Output → PR Hub)
 *   2. The active webview session callback (activity log in AIReviewPanel)
 *   3. console.log / console.warn
 *
 * Call `ReviewLogger.setSession(fn)` at the start of a review to route
 * entries to the webview. Call `setSession(null)` when the review ends.
 */
export const ReviewLogger = {
  _session: null as LogFn | null,

  // @group Session : Webview session callback
  setSession(fn: LogFn | null): void {
    this._session = fn;
  },

  // @group Log : Emit a log entry to all sinks
  log(message: string, level: LogLevel = 'info'): void {
    const timestamp = new Date().toTimeString().slice(0, 8);
    const prefix = `[${timestamp}] [${level.toUpperCase().padEnd(8)}]`;

    // 1. VS Code Output Channel
    getOutputChannel().appendLine(`${prefix} ${message}`);

    // 2. Webview session callback (if a review panel is open)
    this._session?.(message, level);

    // 3. Console
    if (level === 'error' || level === 'warn') {
      console.warn(`[PR Hub ${level.toUpperCase()}]`, message);
    } else {
      console.log(`[PR Hub ${level.toUpperCase()}]`, message);
    }
  },

  // @group OutputChannel : Bring the output channel to front for debugging
  show(): void {
    getOutputChannel().show(true /* preserve focus */);
  }
};
