import * as vscode from 'vscode';
import { AuthConfig, ValidationResult, AuthMethod } from '../base/types';

/**
 * Manages GitHub authentication (PAT and OAuth)
 */
export class GitHubAuthManager {
  private secretStorage: vscode.SecretStorage;
  private readonly STORAGE_KEY = 'pr-reviewer.auth.github';

  constructor(secretStorage: vscode.SecretStorage) {
    this.secretStorage = secretStorage;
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

    await this.secretStorage.store(this.STORAGE_KEY, JSON.stringify(authInfo));
    console.log('[GitHubAuthManager] Auth stored');
  }

  /**
   * Retrieve stored authentication
   */
  public async getAuth(): Promise<AuthConfig | undefined> {
    const stored = await this.secretStorage.get(this.STORAGE_KEY);

    if (!stored) {
      return undefined;
    }

    try {
      const authInfo = JSON.parse(stored);
      return {
        method: authInfo.method,
        token: authInfo.token,
        refreshToken: authInfo.refreshToken,
        expiresAt: authInfo.expiresAt ? new Date(authInfo.expiresAt) : undefined
      };
    } catch (error) {
      console.error('[GitHubAuthManager] Failed to parse stored auth:', error);
      return undefined;
    }
  }

  /**
   * Remove stored authentication
   */
  public async removeAuth(): Promise<void> {
    await this.secretStorage.delete(this.STORAGE_KEY);
    console.log('[GitHubAuthManager] Auth removed');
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
