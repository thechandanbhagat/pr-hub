import { exec } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';

const execAsync = promisify(exec);

// @group CliDetection : Silent CLI-based authentication detection utilities

/**
 * Run a shell command with a timeout, returning stdout or null on failure.
 */
async function runCommand(command: string, cwd?: string, timeoutMs = 7000): Promise<string | null> {
  try {
    const { stdout } = await execAsync(command, { timeout: timeoutMs, cwd });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Parse Azure DevOps organization URL from a git remote URL.
 *   https://dev.azure.com/{org}/{project}/_git/{repo}  → https://dev.azure.com/{org}
 *   https://{org}.visualstudio.com/{project}/_git/{repo} → https://{org}.visualstudio.com
 */
function parseAzureOrgFromRemote(remoteUrl: string): string | null {
  const devAzureMatch = remoteUrl.match(/https?:\/\/dev\.azure\.com\/([^\/]+)/);
  if (devAzureMatch) {
    return `https://dev.azure.com/${devAzureMatch[1]}`;
  }

  const vsMatch = remoteUrl.match(/https?:\/\/([^.]+)\.visualstudio\.com/);
  if (vsMatch) {
    return `https://${vsMatch[1]}.visualstudio.com`;
  }

  return null;
}

// @group GitHubCLI : GitHub CLI (gh) authentication detection

/**
 * Parse GitHub owner and repo from a git remote URL.
 *   https://github.com/{owner}/{repo}.git  → { owner, repo }
 *   git@github.com:{owner}/{repo}.git       → { owner, repo }
 */
function parseGitHubRepoFromRemote(remoteUrl: string): { owner: string; repo: string } | null {
  const httpsMatch = remoteUrl.match(/github\.com\/([^\/]+)\/([^\/\.]+)/);
  if (httpsMatch) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] };
  }

  const sshMatch = remoteUrl.match(/github\.com:([^\/]+)\/([^\/\.]+)/);
  if (sshMatch) {
    return { owner: sshMatch[1], repo: sshMatch[2] };
  }

  return null;
}

/**
 * Detect GitHub owner/repo from the workspace git remote.
 * Returns { owner, repo } or null if not a GitHub remote.
 */
export async function detectGitHubRepo(): Promise<{ owner: string; repo: string } | null> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return null;
  }

  const cwd = folders[0].uri.fsPath;
  const remoteUrl = await runCommand('git remote get-url origin', cwd);
  if (!remoteUrl) {
    return null;
  }

  const result = parseGitHubRepoFromRemote(remoteUrl);
  if (result) {
    console.log('[CliAuthDetector] GitHub repo from git remote:', result.owner + '/' + result.repo);
  }
  return result;
}

/**
 * Attempt to get a GitHub token from the `gh` CLI.
 * Returns { token } on success, null if gh is not installed or not authenticated.
 */
export async function detectGitHubCLI(): Promise<{ token: string } | null> {
  const token = await runCommand('gh auth token');
  if (!token) {
    return null;
  }

  console.log('[CliAuthDetector] GitHub CLI token detected');
  return { token };
}

// @group AzureCLI : Azure CLI (az) authentication detection

/**
 * Attempt to get an Azure DevOps bearer token from the `az` CLI.
 * Uses the Azure DevOps resource ID so the token is scoped correctly.
 * Returns { token } on success, null if az is not installed or not authenticated.
 */
export async function detectAzureCLI(): Promise<{ token: string } | null> {
  // Azure DevOps resource GUID
  const output = await runCommand(
    'az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --output json',
    undefined,
    10000
  );

  if (!output) {
    return null;
  }

  try {
    const parsed = JSON.parse(output);
    const token: string = parsed.accessToken;
    if (!token) {
      return null;
    }

    console.log('[CliAuthDetector] Azure CLI bearer token detected');
    return { token };
  } catch {
    return null;
  }
}

/**
 * Attempt to detect the Azure DevOps organization URL.
 * Priority:
 *   1. `az devops configure --list` (user's configured default)
 *   2. git remote origin of the current workspace
 * Returns the normalized org URL or null.
 */
export async function detectAzureDevOpsOrg(): Promise<string | null> {
  // 1. Check az devops configured defaults
  const configOutput = await runCommand('az devops configure --list');
  if (configOutput) {
    const orgMatch = configOutput.match(/organization\s*=\s*(https?:\/\/\S+)/i);
    if (orgMatch) {
      const org = orgMatch[1].replace(/\/$/, '');
      console.log('[CliAuthDetector] Azure org from az devops configure:', org);
      return org;
    }
  }

  // 2. Detect from git remote of the current workspace
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length > 0) {
    const cwd = folders[0].uri.fsPath;
    const remoteUrl = await runCommand('git remote get-url origin', cwd);
    if (remoteUrl) {
      const org = parseAzureOrgFromRemote(remoteUrl);
      if (org) {
        console.log('[CliAuthDetector] Azure org from git remote:', org);
        return org;
      }
    }
  }

  return null;
}
