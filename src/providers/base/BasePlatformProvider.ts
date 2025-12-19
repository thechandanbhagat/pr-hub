import { IPlatformProvider } from './IPlatformProvider';
import {
  PlatformType,
  AuthConfig,
  ValidationResult,
  PRSummary,
  PRDetails,
  FileChange,
  Comment,
  InlineComment,
  PlatformCapabilities,
  ListPROptions,
  RepositoryInfo
} from './types';

/**
 * Base abstract class that provides common functionality for all platform providers
 * Specific providers (Azure DevOps, GitHub, etc.) extend this class
 */
export abstract class BasePlatformProvider implements IPlatformProvider {
  protected authConfig?: AuthConfig;
  protected _isAuthenticated: boolean = false;

  constructor(
    public readonly platformType: PlatformType,
    public readonly displayName: string,
    public readonly iconName: string
  ) {}

  /**
   * Authentication
   */
  abstract authenticate(config: AuthConfig): Promise<void>;
  abstract validateAuth(): Promise<ValidationResult>;
  abstract getCurrentUser(): Promise<{ id: string; displayName: string; email?: string }>;

  public isAuthenticated(): boolean {
    return this._isAuthenticated;
  }

  /**
   * PR Operations
   */
  abstract listPRs(options?: ListPROptions): Promise<PRSummary[]>;
  abstract getPRDetails(prId: string | number): Promise<PRDetails>;
  abstract getFileChanges(prId: string | number): Promise<FileChange[]>;
  abstract listRepositories(): Promise<RepositoryInfo[]>;

  /**
   * Comment Operations (Optional)
   */
  async postComment?(prId: string | number, comment: Comment): Promise<void> {
    throw new Error(`${this.displayName} does not support comment posting yet`);
  }

  async postInlineComment?(prId: string | number, comment: InlineComment): Promise<void> {
    throw new Error(`${this.displayName} does not support inline comment posting yet`);
  }

  async updatePRStatus?(
    prId: string | number,
    status: 'approved' | 'rejected' | 'merged'
  ): Promise<void> {
    throw new Error(`${this.displayName} does not support PR status updates yet`);
  }

  /**
   * Capabilities
   */
  abstract getCapabilities(): PlatformCapabilities;

  /**
   * Utility Methods
   */
  abstract testConnection(): Promise<boolean>;
  abstract getPRUrl(prId: string | number): string;
  abstract parsePRUrl(url: string): string | undefined;

  /**
   * Common utility for error handling
   */
  protected handleError(operation: string, error: any): never {
    const message = error?.message || 'Unknown error';
    throw new Error(`${this.displayName} ${operation} failed: ${message}`);
  }

  /**
   * Common utility for logging
   */
  protected log(message: string, data?: any): void {
    console.log(`[${this.displayName}] ${message}`, data || '');
  }

  /**
   * Common utility for date parsing
   */
  protected parseDate(dateString: string | Date | undefined): Date {
    if (!dateString) {
      return new Date();
    }
    return dateString instanceof Date ? dateString : new Date(dateString);
  }

  /**
   * Common utility for normalizing PR IDs
   */
  protected normalizePRId(prId: string | number): string {
    return typeof prId === 'number' ? prId.toString() : prId;
  }

  /**
   * Cleanup
   */
  public dispose(): void {
    this._isAuthenticated = false;
    this.authConfig = undefined;
  }
}
