import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { AuthConfig, ValidationResult } from '../base/types';

/**
 * Manages Azure DevOps PAT authentication
 * Handles secure storage, validation, and token lifecycle
 */
export class AzureAuthManager {
  private secretStorage: vscode.SecretStorage;
  private readonly STORAGE_PREFIX = 'pr-reviewer.auth.azure-devops';

  constructor(secretStorage: vscode.SecretStorage) {
    this.secretStorage = secretStorage;
  }

  /**
   * Store a PAT token for an organization
   */
  public async storeToken(organization: string, token: string): Promise<void> {
    const storageKey = this.generateStorageKey(organization);

    const tokenInfo = {
      token,
      organization,
      createdAt: new Date().toISOString(),
      validatedAt: new Date().toISOString()
    };

    await this.secretStorage.store(storageKey, JSON.stringify(tokenInfo));
    console.log('[AzureAuthManager] Token stored for:', organization);
  }

  /**
   * Retrieve a token for an organization
   */
  public async getToken(organization: string): Promise<string | undefined> {
    const storageKey = this.generateStorageKey(organization);
    const stored = await this.secretStorage.get(storageKey);

    if (!stored) {
      return undefined;
    }

    try {
      const tokenInfo = JSON.parse(stored);
      return tokenInfo.token;
    } catch (error) {
      console.error('[AzureAuthManager] Failed to parse stored token:', error);
      return undefined;
    }
  }

  /**
   * Remove a token for an organization
   */
  public async removeToken(organization: string): Promise<void> {
    const storageKey = this.generateStorageKey(organization);
    await this.secretStorage.delete(storageKey);
    console.log('[AzureAuthManager] Token removed for:', organization);
  }

  /**
   * Validate token format
   */
  public validateTokenFormat(token: string): boolean {
    // Azure DevOps PAT format: 52 characters, base64-like
    return /^[A-Za-z0-9]{52}$/.test(token);
  }

  /**
   * Generate storage key from organization URL
   */
  private generateStorageKey(organization: string): string {
    const hash = crypto
      .createHash('sha256')
      .update(organization)
      .digest('hex')
      .substring(0, 16);

    return `${this.STORAGE_PREFIX}.${hash}`;
  }

  /**
   * Normalize organization URL
   */
  public normalizeOrganizationUrl(url: string): string {
    // Ensure it starts with https://
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }

    // Ensure it's dev.azure.com format
    if (!url.includes('dev.azure.com') && !url.includes('visualstudio.com')) {
      // Assume it's just the org name
      const orgName = url.replace(/^https?:\/\//, '');
      url = `https://dev.azure.com/${orgName}`;
    }

    // Remove trailing slash
    return url.replace(/\/$/, '');
  }
}
