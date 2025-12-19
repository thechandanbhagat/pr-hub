import { CachedPR } from '../providers/base/types';

/**
 * Cache policy utilities
 * Determines when to refresh, invalidate, or keep cached data
 */
export class CachePolicy {
  /**
   * Check if a PR should be refreshed based on its status
   */
  public static shouldRefresh(cached: CachedPR): boolean {
    // Always refresh if sync status is 'error'
    if (cached.syncStatus === 'error') {
      return true;
    }

    // Refresh outdated PRs
    if (cached.syncStatus === 'outdated') {
      return true;
    }

    // Refresh watching PRs that are stale
    if (cached.watchStatus === 'watching' && cached.syncStatus === 'stale') {
      return true;
    }

    // Don't refresh merged/closed/abandoned PRs frequently
    if (cached.details.status !== 'open') {
      const hoursSinceSync = (Date.now() - cached.lastSyncedAt.getTime()) / (1000 * 60 * 60);
      return hoursSinceSync > 24; // Only refresh closed PRs once a day
    }

    return false;
  }

  /**
   * Check if a PR should be invalidated (removed from cache)
   */
  public static shouldInvalidate(cached: CachedPR, retentionDays: number): boolean {
    const daysSinceCached = (Date.now() - cached.cachedAt.getTime()) / (1000 * 60 * 60 * 24);

    // Invalidate if older than retention period
    if (daysSinceCached > retentionDays) {
      return true;
    }

    // Invalidate merged/closed PRs after retention/2 days
    if (cached.details.status !== 'open' && daysSinceCached > retentionDays / 2) {
      return true;
    }

    return false;
  }

  /**
   * Get refresh priority (higher = more urgent)
   */
  public static getRefreshPriority(cached: CachedPR): number {
    let priority = 0;

    // Watched PRs get higher priority
    if (cached.watchStatus === 'watching') {
      priority += 100;
    }

    // Open PRs get higher priority
    if (cached.details.status === 'open') {
      priority += 50;
    }

    // Older syncs get higher priority
    const hoursSinceSync = (Date.now() - cached.lastSyncedAt.getTime()) / (1000 * 60 * 60);
    priority += Math.min(hoursSinceSync, 100);

    // Error state gets highest priority
    if (cached.syncStatus === 'error') {
      priority += 1000;
    }

    return priority;
  }

  /**
   * Determine if background sync should be triggered
   */
  public static shouldBackgroundSync(cached: CachedPR, strategy: 'manual' | 'auto-sync' | 'hybrid'): boolean {
    if (strategy === 'manual') {
      return false;
    }

    if (strategy === 'auto-sync') {
      return true;
    }

    // Hybrid: only sync watched PRs
    return cached.watchStatus === 'watching';
  }

  /**
   * Get recommended cache TTL based on PR status
   */
  public static getRecommendedTTL(cached: CachedPR): number {
    // Open PRs: 15 minutes
    if (cached.details.status === 'open') {
      return 15 * 60 * 1000;
    }

    // Recently merged: 1 hour
    if (cached.details.status === 'merged') {
      const hoursSinceUpdate = (Date.now() - cached.details.updatedAt.getTime()) / (1000 * 60 * 60);
      if (hoursSinceUpdate < 24) {
        return 60 * 60 * 1000;
      }
    }

    // Everything else: 24 hours
    return 24 * 60 * 60 * 1000;
  }
}
