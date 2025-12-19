import { LocalPRDatabase } from './LocalPRDatabase';
import {
  CachedPR,
  PlatformType,
  PRDetails,
  FileChange,
  SyncStatus,
  WatchStatus,
  CacheConfig
} from '../providers/base/types';

/**
 * Multi-tier cache manager for PR data
 * Manages memory cache, persistent cache (SQLite), and sync strategies
 */
export class PRCacheManager {
  private memoryCache: Map<string, CachedPR>;
  private database: LocalPRDatabase;
  private config: CacheConfig;

  // Cache TTL thresholds
  private readonly FRESH_TTL = 5 * 60 * 1000; // 5 minutes
  private readonly STALE_THRESHOLD = 15 * 60 * 1000; // 15 minutes
  private readonly OUTDATED_THRESHOLD = 60 * 60 * 1000; // 1 hour

  constructor(database: LocalPRDatabase, config: CacheConfig) {
    this.database = database;
    this.config = config;
    this.memoryCache = new Map();
  }

  /**
   * Get a PR from cache (memory or persistent)
   * If not in cache or outdated, returns null
   */
  public async get(platformType: PlatformType, prId: string): Promise<CachedPR | null> {
    if (!this.config.enabled) {
      return null;
    }

    const cacheKey = this.getCacheKey(platformType, prId);

    // 1. Check memory cache
    const cached = this.memoryCache.get(cacheKey);
    if (cached && this.isFresh(cached)) {
      return cached;
    }

    // 2. Check persistent cache
    const persisted = await this.database.getPR(platformType, prId);
    if (persisted) {
      // Update sync status
      persisted.syncStatus = this.determineSyncStatus(persisted);

      // Load to memory cache
      this.memoryCache.set(cacheKey, persisted);

      // Return if not outdated
      if (!this.isOutdated(persisted)) {
        return persisted;
      }
    }

    return null;
  }

  /**
   * Cache a PR (both memory and persistent)
   */
  public async set(
    platformType: PlatformType,
    prId: string,
    details: PRDetails,
    files: FileChange[]
  ): Promise<void> {
    if (!this.config.enabled) {
      return;
    }

    const now = new Date();
    const cacheKey = this.getCacheKey(platformType, prId);

    // Get existing watch status if it exists
    const existing = await this.database.getPR(platformType, prId);
    const watchStatus = existing?.watchStatus || 'unwatched';

    const cachedPR: CachedPR = {
      platformType,
      prId,
      details,
      files,
      cachedAt: now,
      lastSyncedAt: now,
      lastModifiedAt: details.updatedAt,
      syncStatus: 'fresh',
      watchStatus
    };

    // Save to memory
    this.memoryCache.set(cacheKey, cachedPR);

    // Save to persistent storage
    await this.database.cachePR(cachedPR);
  }

  /**
   * Get all cached PRs for a platform
   */
  public async getAllByPlatform(platformType: PlatformType): Promise<CachedPR[]> {
    if (!this.config.enabled) {
      return [];
    }

    const prs = await this.database.getPRsByPlatform(platformType);

    // Update sync status for each
    prs.forEach(pr => {
      pr.syncStatus = this.determineSyncStatus(pr);
    });

    return prs;
  }

  /**
   * Get all watched PRs
   */
  public async getWatchedPRs(): Promise<CachedPR[]> {
    if (!this.config.enabled) {
      return [];
    }

    return await this.database.getWatchedPRs();
  }

  /**
   * Mark a PR as watched (for auto-sync)
   */
  public async watchPR(platformType: PlatformType, prId: string): Promise<void> {
    await this.database.updateWatchStatus(platformType, prId, 'watching');

    // Update memory cache if present
    const cacheKey = this.getCacheKey(platformType, prId);
    const cached = this.memoryCache.get(cacheKey);
    if (cached) {
      cached.watchStatus = 'watching';
    }
  }

  /**
   * Mark a PR as unwatched
   */
  public async unwatchPR(platformType: PlatformType, prId: string): Promise<void> {
    await this.database.updateWatchStatus(platformType, prId, 'unwatched');

    // Update memory cache if present
    const cacheKey = this.getCacheKey(platformType, prId);
    const cached = this.memoryCache.get(cacheKey);
    if (cached) {
      cached.watchStatus = 'unwatched';
    }
  }

  /**
   * Update sync status for a PR
   */
  public async updateSyncStatus(
    platformType: PlatformType,
    prId: string,
    status: SyncStatus
  ): Promise<void> {
    await this.database.updateSyncStatus(platformType, prId, status);

    // Update memory cache if present
    const cacheKey = this.getCacheKey(platformType, prId);
    const cached = this.memoryCache.get(cacheKey);
    if (cached) {
      cached.syncStatus = status;
      cached.lastSyncedAt = new Date();
    }
  }

  /**
   * Delete a PR from cache
   */
  public async delete(platformType: PlatformType, prId: string): Promise<void> {
    const cacheKey = this.getCacheKey(platformType, prId);

    // Remove from memory
    this.memoryCache.delete(cacheKey);

    // Remove from database
    await this.database.deletePR(platformType, prId);
  }

  /**
   * Clear all cache
   */
  public async clearAll(): Promise<void> {
    this.memoryCache.clear();

    // Clear database (we'll need to get all platforms)
    const platforms: PlatformType[] = ['azure-devops', 'github', 'gitlab', 'bitbucket'];
    for (const platform of platforms) {
      await this.database.deletePRsByPlatform(platform);
    }
  }

  /**
   * Clear cache for a specific platform
   */
  public async clearPlatform(platformType: PlatformType): Promise<void> {
    // Remove from memory
    for (const [key, value] of this.memoryCache.entries()) {
      if (value.platformType === platformType) {
        this.memoryCache.delete(key);
      }
    }

    // Remove from database
    await this.database.deletePRsByPlatform(platformType);
  }

  /**
   * Clean up old cache entries
   */
  public async cleanup(): Promise<number> {
    const deleted = await this.database.cleanupOldCache(this.config.cacheRetention);

    // Clear memory cache of deleted entries
    this.memoryCache.clear();

    return deleted;
  }

  /**
   * Get cache statistics
   */
  public async getStats(): Promise<{
    totalPRs: number;
    watchedPRs: number;
    freshPRs: number;
    stalePRs: number;
    outdatedPRs: number;
    memoryCacheSize: number;
    byPlatform: Record<PlatformType, number>;
  }> {
    const dbStats = await this.database.getCacheStats();

    return {
      ...dbStats,
      memoryCacheSize: this.memoryCache.size
    };
  }

  /**
   * Update configuration
   */
  public updateConfig(config: CacheConfig): void {
    this.config = config;

    if (!config.enabled) {
      this.memoryCache.clear();
    }
  }

  /**
   * Check if cached PR is fresh (< 5 min)
   */
  public isFresh(cached: CachedPR): boolean {
    const age = Date.now() - cached.cachedAt.getTime();
    return age < this.FRESH_TTL;
  }

  /**
   * Check if cached PR is stale (> 15 min but < 1 hour)
   */
  public isStale(cached: CachedPR): boolean {
    const age = Date.now() - cached.lastSyncedAt.getTime();
    return age > this.STALE_THRESHOLD && age <= this.OUTDATED_THRESHOLD;
  }

  /**
   * Check if cached PR is outdated (> 1 hour)
   */
  public isOutdated(cached: CachedPR): boolean {
    const age = Date.now() - cached.lastSyncedAt.getTime();
    return age > this.OUTDATED_THRESHOLD;
  }

  /**
   * Determine sync status based on age
   */
  private determineSyncStatus(cached: CachedPR): SyncStatus {
    if (this.isFresh(cached)) {
      return 'fresh';
    } else if (this.isStale(cached)) {
      return 'stale';
    } else {
      return 'outdated';
    }
  }

  /**
   * Generate cache key
   */
  private getCacheKey(platformType: PlatformType, prId: string): string {
    return `${platformType}:${prId}`;
  }

  /**
   * Dispose and cleanup
   */
  public dispose(): void {
    this.memoryCache.clear();
  }
}
