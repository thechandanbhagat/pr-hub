import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { AuthConfig, ValidationResult } from '../base/types';

/**
 * Manages Azure DevOps PAT authentication
 * Handles secure storage, validation, and token lifecycle
 */
export class AzureAuthManager {
  private secretStorage: vscode.SecretStorage;
  private globalState?: vscode.Memento;
  private readonly STORAGE_PREFIX = 'pr-reviewer.auth.azure-devops';
  private readonly ORG_STORAGE_KEY = 'pr-reviewer.azure.lastOrganization';

  constructor(secretStorage: vscode.SecretStorage, globalState?: vscode.Memento) {
    this.secretStorage = secretStorage;
    this.globalState = globalState;

    console.log('[AzureAuthManager] Initialized with globalState:', globalState ? 'YES' : 'NO');
  }

  /**
   * Store the last used organization
   */
  public async storeOrganization(organization: string): Promise<void> {
    console.log('[AzureAuthManager] Storing organization:', organization);

    // Always use globalState first (most reliable), then try secretStorage as fallback
    if (this.globalState) {
      try {
        await this.globalState.update(this.ORG_STORAGE_KEY, organization);
        console.log('[AzureAuthManager] ✅ Organization stored in globalState');

        // Also try secretStorage for redundancy
        try {
          await this.secretStorage.store(this.ORG_STORAGE_KEY, organization);
          console.log('[AzureAuthManager] ✅ Organization also backed up to secretStorage');
        } catch (e) {
          console.warn('[AzureAuthManager] Could not backup organization to secretStorage (not critical):', e);
        }
        return;
      } catch (error) {
        console.error('[AzureAuthManager] ❌ Failed to store organization in globalState:', error);
        throw new Error(`Failed to store organization: ${error}`);
      }
    } else {
      console.warn('[AzureAuthManager] ⚠️ globalState is not available');
      try {
        await this.secretStorage.store(this.ORG_STORAGE_KEY, organization);
        console.log('[AzureAuthManager] ✅ Organization stored in secretStorage');
      } catch (error) {
        console.error('[AzureAuthManager] ❌ Failed to store organization:', error);
        throw new Error(`Failed to store organization: ${error}`);
      }
    }
  }

  /**
   * Get the last used organization
   */
  public async getStoredOrganization(): Promise<string | undefined> {
    // Try globalState first (most reliable), then secretStorage
    if (this.globalState) {
      const result = this.globalState.get(this.ORG_STORAGE_KEY) as string | undefined;
      console.log('[AzureAuthManager] Retrieved organization from globalState:', result || 'NOT FOUND');

      if (result) {
        return result;
      }

      // Fallback to secretStorage
      try {
        const result2 = await this.secretStorage.get(this.ORG_STORAGE_KEY);
        console.log('[AzureAuthManager] Retrieved organization from secretStorage:', result2 || 'NOT FOUND');
        return result2;
      } catch (error) {
        console.warn('[AzureAuthManager] Failed to retrieve organization from secretStorage:', error);
      }
    } else {
      console.warn('[AzureAuthManager] ⚠️ globalState is not available');
      try {
        const result = await this.secretStorage.get(this.ORG_STORAGE_KEY);
        console.log('[AzureAuthManager] Retrieved organization from secretStorage:', result || 'NOT FOUND');
        return result;
      } catch (error) {
        console.warn('[AzureAuthManager] Failed to retrieve organization:', error);
      }
    }

    console.log('[AzureAuthManager] ❌ No organization found in any storage');
    return undefined;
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

    const tokenInfoStr = JSON.stringify(tokenInfo);

    console.log('[AzureAuthManager] Attempting to store token...');
    console.log('[AzureAuthManager] Organization:', organization);
    console.log('[AzureAuthManager] Storage key:', storageKey);

    // Always use globalState first (most reliable), then try secretStorage as fallback
    if (this.globalState) {
      try {
        console.log('[AzureAuthManager] Storing in globalState...');
        await this.globalState.update(storageKey, tokenInfoStr);
        console.log('[AzureAuthManager] ✅ Token stored successfully in globalState for:', organization);

        // Also try secretStorage for redundancy
        try {
          await this.secretStorage.store(storageKey, tokenInfoStr);
          console.log('[AzureAuthManager] ✅ Token also backed up to secretStorage');
        } catch (e) {
          console.warn('[AzureAuthManager] Could not backup to secretStorage (not critical):', e);
        }
        return;
      } catch (error) {
        console.error('[AzureAuthManager] ❌ Failed to store in globalState:', error);
        throw new Error(`Failed to store token in globalState: ${error}`);
      }
    } else {
      console.warn('[AzureAuthManager] ⚠️ globalState is not available, trying secretStorage only');
      try {
        await this.secretStorage.store(storageKey, tokenInfoStr);
        console.log('[AzureAuthManager] ✅ Token stored in secretStorage for:', organization);
      } catch (error) {
        console.error('[AzureAuthManager] ❌ Failed to store in secretStorage:', error);
        throw new Error(`Failed to store token: ${error}`);
      }
    }
  }

  /**
   * Retrieve a token for an organization
   */
  public async getToken(organization: string): Promise<string | undefined> {
    const storageKey = this.generateStorageKey(organization);
    let stored: string | undefined;

    console.log('[AzureAuthManager] Retrieving token for organization:', organization);
    console.log('[AzureAuthManager] Storage key:', storageKey);

    // Try globalState first (most reliable), then secretStorage
    if (this.globalState) {
      stored = this.globalState.get(storageKey) as string | undefined;
      console.log('[AzureAuthManager] Retrieved token from globalState:', stored ? 'YES (found)' : 'NO (not found)');

      if (!stored) {
        // Fallback to secretStorage
        try {
          stored = await this.secretStorage.get(storageKey);
          console.log('[AzureAuthManager] Retrieved token from secretStorage:', stored ? 'YES (found)' : 'NO (not found)');
        } catch (error) {
          console.warn('[AzureAuthManager] Failed to retrieve from secretStorage:', error);
        }
      }
    } else {
      console.warn('[AzureAuthManager] ⚠️ globalState is not available, trying secretStorage only');
      try {
        stored = await this.secretStorage.get(storageKey);
        console.log('[AzureAuthManager] Retrieved token from secretStorage:', stored ? 'YES (found)' : 'NO (not found)');
      } catch (error) {
        console.warn('[AzureAuthManager] Failed to retrieve from secretStorage:', error);
      }
    }

    if (!stored) {
      console.log('[AzureAuthManager] ❌ No token data found in any storage');
      return undefined;
    }

    try {
      const tokenInfo = JSON.parse(stored);
      console.log('[AzureAuthManager] ✅ Successfully parsed token info');
      return tokenInfo.token;
    } catch (error) {
      console.error('[AzureAuthManager] ❌ Failed to parse stored token:', error);
      return undefined;
    }
  }

  /**
   * Remove a token for an organization
   */
  public async removeToken(organization: string): Promise<void> {
    const storageKey = this.generateStorageKey(organization);

    console.log('[AzureAuthManager] Removing token for organization:', organization);

    // Always try to remove from both storages
    if (this.globalState) {
      try {
        await this.globalState.update(storageKey, undefined);
        console.log('[AzureAuthManager] ✅ Token removed from globalState');
      } catch (error) {
        console.warn('[AzureAuthManager] Failed to remove from globalState:', error);
      }
    }

    try {
      await this.secretStorage.delete(storageKey);
      console.log('[AzureAuthManager] ✅ Token removed from secretStorage');
    } catch (error) {
      console.warn('[AzureAuthManager] Failed to remove from secretStorage:', error);
    }

    console.log('[AzureAuthManager] Token removal complete for:', organization);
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
