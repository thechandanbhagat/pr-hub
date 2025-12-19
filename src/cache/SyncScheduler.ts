import { PRCacheManager } from './PRCacheManager';
import { CacheConfig, CachedPR } from '../providers/base/types';
import { IPlatformProvider } from '../providers/base/IPlatformProvider';

/**
 * Manages automatic synchronization of watched PRs
 * Runs on a configurable interval to keep cache fresh
 */
export class SyncScheduler {
  private interval?: NodeJS.Timeout;
  private cacheManager: PRCacheManager;
  private providers: Map<string, IPlatformProvider>;
  private config: CacheConfig;
  private isRunning: boolean = false;

  constructor(
    cacheManager: PRCacheManager,
    providers: Map<string, IPlatformProvider>,
    config: CacheConfig
  ) {
    this.cacheManager = cacheManager;
    this.providers = providers;
    this.config = config;
  }

  /**
   * Start the sync scheduler
   */
  public start(): void {
    if (this.isRunning) {
      console.log('[SyncScheduler] Already running');
      return;
    }

    if (this.config.strategy !== 'auto-sync' && this.config.strategy !== 'hybrid') {
      console.log('[SyncScheduler] Sync strategy is manual, not starting scheduler');
      return;
    }

    // Clear existing interval if any
    this.stop();

    const intervalMs = this.config.autoSyncInterval * 60 * 1000;

    console.log(`[SyncScheduler] Starting with ${this.config.autoSyncInterval} minute interval`);

    // Run initial sync
    this.syncWatchedPRs().catch(err => {
      console.error('[SyncScheduler] Initial sync failed:', err);
    });

    // Schedule periodic sync
    this.interval = setInterval(() => {
      this.syncWatchedPRs().catch(err => {
        console.error('[SyncScheduler] Periodic sync failed:', err);
      });
    }, intervalMs);

    this.isRunning = true;
  }

  /**
   * Stop the sync scheduler
   */
  public stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    this.isRunning = false;
    console.log('[SyncScheduler] Stopped');
  }

  /**
   * Sync all watched PRs
   */
  private async syncWatchedPRs(): Promise<void> {
    console.log('[SyncScheduler] Starting sync of watched PRs');

    try {
      // Get all watched PRs
      const watched = await this.cacheManager.getWatchedPRs();

      if (watched.length === 0) {
        console.log('[SyncScheduler] No watched PRs to sync');
        return;
      }

      console.log(`[SyncScheduler] Found ${watched.length} watched PRs`);

      // Only sync "open" PRs to avoid wasting API calls on closed ones
      const openPRs = watched.filter(pr => pr.details.status === 'open');

      console.log(`[SyncScheduler] ${openPRs.length} are open and will be synced`);

      // Sync in batches to avoid overwhelming APIs
      const batchSize = 5;
      for (let i = 0; i < openPRs.length; i += batchSize) {
        const batch = openPRs.slice(i, i + batchSize);

        // Sync batch concurrently
        await Promise.all(
          batch.map(pr => this.syncSinglePR(pr).catch(err => {
            console.error(`[SyncScheduler] Failed to sync ${pr.platformType}:${pr.prId}:`, err);
          }))
        );

        // Wait between batches to respect rate limits
        if (i + batchSize < openPRs.length) {
          await this.sleep(1000); // 1 second pause
        }
      }

      console.log('[SyncScheduler] Sync completed');
    } catch (error) {
      console.error('[SyncScheduler] Sync failed:', error);
      throw error;
    }
  }

  /**
   * Sync a single PR in the background
   */
  public async syncSinglePR(pr: CachedPR): Promise<void> {
    const provider = this.providers.get(pr.platformType);

    if (!provider) {
      console.warn(`[SyncScheduler] No provider found for ${pr.platformType}`);
      return;
    }

    if (!provider.isAuthenticated()) {
      console.warn(`[SyncScheduler] Provider ${pr.platformType} not authenticated`);
      return;
    }

    try {
      console.log(`[SyncScheduler] Syncing ${pr.platformType}:${pr.prId}`);

      // Fetch fresh data
      const [details, files] = await Promise.all([
        provider.getPRDetails(pr.prId),
        provider.getFileChanges(pr.prId)
      ]);

      // Update cache
      await this.cacheManager.set(pr.platformType, pr.prId, details, files);

      console.log(`[SyncScheduler] Successfully synced ${pr.platformType}:${pr.prId}`);
    } catch (error) {
      console.error(`[SyncScheduler] Failed to sync ${pr.platformType}:${pr.prId}:`, error);

      // Mark as error in cache
      await this.cacheManager.updateSyncStatus(pr.platformType, pr.prId, 'error');
    }
  }

  /**
   * Manually trigger sync for a specific PR
   */
  public async syncPR(platformType: string, prId: string): Promise<void> {
    const pr = await this.cacheManager.get(platformType as any, prId);

    if (!pr) {
      throw new Error(`PR ${platformType}:${prId} not found in cache`);
    }

    await this.syncSinglePR(pr);
  }

  /**
   * Update configuration and restart if needed
   */
  public updateConfig(config: CacheConfig): void {
    this.config = config;

    if (this.isRunning) {
      this.stop();
      this.start();
    }
  }

  /**
   * Check if scheduler is running
   */
  public get running(): boolean {
    return this.isRunning;
  }

  /**
   * Utility: Sleep for specified milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Dispose and cleanup
   */
  public dispose(): void {
    this.stop();
  }
}
