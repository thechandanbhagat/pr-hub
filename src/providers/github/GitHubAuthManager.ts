import * as vscode from 'vscode';
import { AuthConfig, ValidationResult, AuthMethod } from '../base/types';

/**
 * Manages GitHub authentication (PAT and OAuth)
 */
export class GitHubAuthManager {
  private secretStorage: vscode.SecretStorage;
  private globalState?: vscode.Memento;
  private readonly STORAGE_KEY = 'pr-reviewer.auth.github';

  constructor(secretStorage: vscode.SecretStorage, globalState?: vscode.Memento) {
    this.secretStorage = secretStorage;
    this.globalState = globalState;

    console.log('[GitHubAuthManager] Initialized with globalState:', globalState ? 'YES' : 'NO');
  }

  /**
   * Store authentication credentials
   */
  public async storeAuth(config: AuthConfig): Promise<void> {
    const authInfo = {
      method: config.method,
      token: config.token,
      refreshToken: config.refreshToken,
      expiresAt: config.expiresAt?.toISOString(),
      createdAt: new Date().toISOString()
    };

    const authInfoStr = JSON.stringify(authInfo);

    console.log('[GitHubAuthManager] Attempting to store auth...');

    // Always use globalState first (most reliable), then try secretStorage as fallback
    if (this.globalState) {
      try {
        console.log('[GitHubAuthManager] Storing in globalState...');
        await this.globalState.update(this.STORAGE_KEY, authInfoStr);
        console.log('[GitHubAuthManager] ✅ Auth stored successfully in globalState');

        // Also try secretStorage for redundancy
        try {
          await this.secretStorage.store(this.STORAGE_KEY, authInfoStr);
          console.log('[GitHubAuthManager] ✅ Auth also backed up to secretStorage');
        } catch (e) {
          console.warn('[GitHubAuthManager] Could not backup to secretStorage (not critical):', e);
        }
        return;
      } catch (error) {
        console.error('[GitHubAuthManager] ❌ Failed to store in globalState:', error);
        throw new Error(`Failed to store auth in globalState: ${error}`);
      }
    } else {
      console.warn('[GitHubAuthManager] ⚠️ globalState is not available, trying secretStorage only');
      try {
        await this.secretStorage.store(this.STORAGE_KEY, authInfoStr);
        console.log('[GitHubAuthManager] ✅ Auth stored in secretStorage');
      } catch (error) {
        console.error('[GitHubAuthManager] ❌ Failed to store in secretStorage:', error);
        throw new Error(`Failed to store auth: ${error}`);
      }
    }
  }

  /**
   * Retrieve stored authentication
   */
  public async getAuth(): Promise<AuthConfig | undefined> {
    let stored: string | undefined;

    // Try globalState first (most reliable), then secretStorage
    if (this.globalState) {
      stored = this.globalState.get(this.STORAGE_KEY) as string | undefined;
      console.log('[GitHubAuthManager] Retrieved auth from globalState:', stored ? 'YES (found)' : 'NO (not found)');

      if (!stored) {
        // Fallback to secretStorage
        try {
          stored = await this.secretStorage.get(this.STORAGE_KEY);
          console.log('[GitHubAuthManager] Retrieved auth from secretStorage:', stored ? 'YES (found)' : 'NO (not found)');
        } catch (error) {
          console.warn('[GitHubAuthManager] Failed to retrieve from secretStorage:', error);
        }
      }
    } else {
      console.warn('[GitHubAuthManager] ⚠️ globalState is not available, trying secretStorage only');
      try {
        stored = await this.secretStorage.get(this.STORAGE_KEY);
        console.log('[GitHubAuthManager] Retrieved auth from secretStorage:', stored ? 'YES (found)' : 'NO (not found)');
      } catch (error) {
        console.warn('[GitHubAuthManager] Failed to retrieve from secretStorage:', error);
      }
    }

    if (!stored) {
      console.log('[GitHubAuthManager] ❌ No auth data found in any storage');
      return undefined;
    }

    try {
      const authInfo = JSON.parse(stored);
      console.log('[GitHubAuthManager] ✅ Successfully parsed auth info');
      return {
        method: authInfo.method,
        token: authInfo.token,
        refreshToken: authInfo.refreshToken,
        expiresAt: authInfo.expiresAt ? new Date(authInfo.expiresAt) : undefined
      };
    } catch (error) {
      console.error('[GitHubAuthManager] ❌ Failed to parse stored auth:', error);
      return undefined;
    }
  }

  /**
   * Remove stored authentication
   */
  public async removeAuth(): Promise<void> {
    console.log('[GitHubAuthManager] Removing auth...');

    // Always try to remove from both storages
    if (this.globalState) {
      try {
        await this.globalState.update(this.STORAGE_KEY, undefined);
        console.log('[GitHubAuthManager] ✅ Auth removed from globalState');
      } catch (error) {
        console.warn('[GitHubAuthManager] Failed to remove from globalState:', error);
      }
    }

    try {
      await this.secretStorage.delete(this.STORAGE_KEY);
      console.log('[GitHubAuthManager] ✅ Auth removed from secretStorage');
    } catch (error) {
      console.warn('[GitHubAuthManager] Failed to remove from secretStorage:', error);
    }

    console.log('[GitHubAuthManager] Auth removal complete');
  }

  /**
   * Validate PAT token format
   */
  public validatePATFormat(token: string): boolean {
    // GitHub PAT classic: ghp_... (40 chars after prefix)
    // GitHub PAT fine-grained: github_pat_... (longer)
    return /^(ghp_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{82})$/.test(token);
  }

  /**
   * Check if token is expired (for OAuth)
   */
  public isTokenExpired(expiresAt?: Date): boolean {
    if (!expiresAt) {
      return false; // PATs don't expire automatically
    }

    return new Date() >= expiresAt;
  }

  /**
   * Get authentication method
   */
  public async getAuthMethod(): Promise<AuthMethod | undefined> {
    const auth = await this.getAuth();
    return auth?.method;
  }
}
