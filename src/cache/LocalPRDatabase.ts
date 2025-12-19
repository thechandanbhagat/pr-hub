import * as fs from 'fs/promises';
import * as path from 'path';
import { CachedPR, PlatformType, SyncStatus, WatchStatus } from '../providers/base/types';

/**
 * JSON-based database for storing PR cache
 * Provides persistent storage across VS Code sessions
 * (Simplified version without SQLite - easier to test and debug)
 */
export class LocalPRDatabase {
  private readonly dbPath: string;
  private data: DatabaseSchema = {
    prs: {},
    reviews: []
  };

  constructor(storagePath: string) {
    this.dbPath = path.join(storagePath, 'pr-cache.json');
  }

  /**
   * Initialize the database
   */
  public async initialize(): Promise<void> {
    try {
      // Ensure directory exists
      await fs.mkdir(path.dirname(this.dbPath), { recursive: true });

      // Load existing data if available
      try {
        const content = await fs.readFile(this.dbPath, 'utf-8');
        this.data = JSON.parse(content);
        console.log('[LocalPRDatabase] Database loaded from:', this.dbPath);
      } catch (error) {
        // File doesn't exist, create empty database
        console.log('[LocalPRDatabase] Creating new database at:', this.dbPath);
        await this.save();
      }
    } catch (error) {
      console.error('[LocalPRDatabase] Failed to initialize database:', error);
      throw error;
    }
  }

  /**
   * Get a cached PR by platform and PR ID
   */
  public async getPR(platformType: PlatformType, prId: string): Promise<CachedPR | null> {
    const cacheId = this.getCacheId(platformType, prId);
    const stored = this.data.prs[cacheId];

    if (!stored) return null;

    return this.deserializeCachedPR(stored);
  }

  /**
   * Get all cached PRs for a platform
   */
  public async getPRsByPlatform(platformType: PlatformType): Promise<CachedPR[]> {
    const prs: CachedPR[] = [];

    for (const [key, value] of Object.entries(this.data.prs)) {
      if (key.startsWith(`${platformType}:`)) {
        prs.push(this.deserializeCachedPR(value));
      }
    }

    // Sort by last synced (most recent first)
    return prs.sort((a, b) => b.lastSyncedAt.getTime() - a.lastSyncedAt.getTime());
  }

  /**
   * Get all watched PRs
   */
  public async getWatchedPRs(): Promise<CachedPR[]> {
    const prs: CachedPR[] = [];

    for (const value of Object.values(this.data.prs)) {
      if (value.watchStatus === 'watching') {
        prs.push(this.deserializeCachedPR(value));
      }
    }

    return prs.sort((a, b) => b.lastSyncedAt.getTime() - a.lastSyncedAt.getTime());
  }

  /**
   * Get PRs that need syncing (stale or outdated)
   */
  public async getPRsNeedingSync(olderThanMinutes: number): Promise<CachedPR[]> {
    const thresholdTime = Date.now() - (olderThanMinutes * 60 * 1000);
    const prs: CachedPR[] = [];

    for (const value of Object.values(this.data.prs)) {
      const pr = this.deserializeCachedPR(value);
      if (pr.lastSyncedAt.getTime() < thresholdTime && pr.syncStatus !== 'error') {
        prs.push(pr);
      }
    }

    return prs.sort((a, b) => a.lastSyncedAt.getTime() - b.lastSyncedAt.getTime());
  }

  /**
   * Cache or update a PR
   */
  public async cachePR(cachedPR: CachedPR): Promise<void> {
    const cacheId = this.getCacheId(cachedPR.platformType, cachedPR.prId);
    this.data.prs[cacheId] = this.serializeCachedPR(cachedPR);
    await this.save();
  }

  /**
   * Update watch status for a PR
   */
  public async updateWatchStatus(platformType: PlatformType, prId: string, status: WatchStatus): Promise<void> {
    const cacheId = this.getCacheId(platformType, prId);
    const pr = this.data.prs[cacheId];

    if (pr) {
      pr.watchStatus = status;
      await this.save();
    }
  }

  /**
   * Update sync status for a PR
   */
  public async updateSyncStatus(platformType: PlatformType, prId: string, status: SyncStatus): Promise<void> {
    const cacheId = this.getCacheId(platformType, prId);
    const pr = this.data.prs[cacheId];

    if (pr) {
      pr.syncStatus = status;
      pr.lastSyncedAt = new Date().toISOString();
      await this.save();
    }
  }

  /**
   * Delete a cached PR
   */
  public async deletePR(platformType: PlatformType, prId: string): Promise<void> {
    const cacheId = this.getCacheId(platformType, prId);
    delete this.data.prs[cacheId];
    await this.save();
  }

  /**
   * Delete all cached PRs for a platform
   */
  public async deletePRsByPlatform(platformType: PlatformType): Promise<void> {
    for (const key of Object.keys(this.data.prs)) {
      if (key.startsWith(`${platformType}:`)) {
        delete this.data.prs[key];
      }
    }
    await this.save();
  }

  /**
   * Clean up old cached PRs
   */
  public async cleanupOldCache(retentionDays: number): Promise<number> {
    const thresholdTime = Date.now() - (retentionDays * 24 * 60 * 60 * 1000);
    let deletedCount = 0;

    for (const [key, value] of Object.entries(this.data.prs)) {
      const cachedAt = new Date(value.cachedAt).getTime();
      if (cachedAt < thresholdTime) {
        delete this.data.prs[key];
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      await this.save();
    }

    return deletedCount;
  }

  /**
   * Get cache statistics
   */
  public async getCacheStats(): Promise<{
    totalPRs: number;
    watchedPRs: number;
    freshPRs: number;
    stalePRs: number;
    outdatedPRs: number;
    byPlatform: Record<PlatformType, number>;
  }> {
    const stats = {
      totalPRs: 0,
      watchedPRs: 0,
      freshPRs: 0,
      stalePRs: 0,
      outdatedPRs: 0,
      byPlatform: {} as Record<PlatformType, number>
    };

    for (const value of Object.values(this.data.prs)) {
      stats.totalPRs++;

      if (value.watchStatus === 'watching') {
        stats.watchedPRs++;
      }

      switch (value.syncStatus) {
        case 'fresh':
          stats.freshPRs++;
          break;
        case 'stale':
          stats.stalePRs++;
          break;
        case 'outdated':
          stats.outdatedPRs++;
          break;
      }

      // Count by platform
      stats.byPlatform[value.platformType] = (stats.byPlatform[value.platformType] || 0) + 1;
    }

    return stats;
  }

  /**
   * Save database to disk
   */
  private async save(): Promise<void> {
    try {
      await fs.writeFile(this.dbPath, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (error) {
      console.error('[LocalPRDatabase] Failed to save database:', error);
    }
  }

  /**
   * Close the database
   */
  public dispose(): void {
    // Save one final time
    this.save().catch(err => {
      console.error('[LocalPRDatabase] Failed to save on dispose:', err);
    });
  }

  /**
   * Helper: Generate cache ID from platform and PR ID
   */
  private getCacheId(platformType: PlatformType, prId: string): string {
    return `${platformType}:${prId}`;
  }

  /**
   * Helper: Serialize CachedPR to StoredPR
   */
  private serializeCachedPR(pr: CachedPR): StoredPR {
    return {
      platformType: pr.platformType,
      prId: pr.prId,
      details: pr.details,
      files: pr.files,
      cachedAt: pr.cachedAt.toISOString(),
      lastSyncedAt: pr.lastSyncedAt.toISOString(),
      lastModifiedAt: pr.lastModifiedAt?.toISOString(),
      syncStatus: pr.syncStatus,
      watchStatus: pr.watchStatus
    };
  }

  /**
   * Helper: Deserialize StoredPR to CachedPR
   */
  private deserializeCachedPR(stored: StoredPR): CachedPR {
    return {
      platformType: stored.platformType,
      prId: stored.prId,
      details: stored.details,
      files: stored.files,
      cachedAt: new Date(stored.cachedAt),
      lastSyncedAt: new Date(stored.lastSyncedAt),
      lastModifiedAt: stored.lastModifiedAt ? new Date(stored.lastModifiedAt) : undefined,
      syncStatus: stored.syncStatus,
      watchStatus: stored.watchStatus
    };
  }
}

/**
 * Database schema
 */
interface DatabaseSchema {
  prs: Record<string, StoredPR>;
  reviews: any[];
}

/**
 * Stored PR format (serialized dates)
 */
interface StoredPR {
  platformType: PlatformType;
  prId: string;
  details: any;
  files: any[];
  cachedAt: string;
  lastSyncedAt: string;
  lastModifiedAt?: string;
  syncStatus: SyncStatus;
  watchStatus: WatchStatus;
}
