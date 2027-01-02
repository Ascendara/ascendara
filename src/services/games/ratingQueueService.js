/**
 * Rating Queue Service
 * Fetches game ratings one at a time with controlled pacing to prevent API flooding
 * and ensure the UI remains responsive.
 */
import { API_URL } from "@/config/api";

class RatingQueueService {
  constructor() {
    this.queue = [];
    this.isProcessing = false;
    this.cache = new Map();
    this.subscribers = new Map(); // gameID -> Set of callbacks
    this.delayBetweenRequests = 150; // ms between each request
    this.cacheExpiry = 30 * 60 * 1000; // 30 minutes cache
    this.saveDebounceMs = 750; // debounce localStorage writes during bursts
    this.storageKey = "ascendara-ratings-cache";
    this._saveTimer = null;
    this._dirty = false;
    this._flushBound = () => this.flushStorage();
    this._attachLifecycleFlush();
    this.loadFromStorage();
  }

  _attachLifecycleFlush() {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pagehide", this._flushBound);
      window.addEventListener("beforeunload", this._flushBound);
    }
  }

  dispose() {
    if (this._saveTimer !== null) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener("pagehide", this._flushBound);
      window.removeEventListener("beforeunload", this._flushBound);
    }
  }

  /**
   * Load cached ratings from localStorage
   */
  loadFromStorage() {
    try {
      const stored = localStorage.getItem(this.storageKey);
      if (stored) {
        const data = JSON.parse(stored);
        const now = Date.now();
        // Only load non-expired entries
        Object.entries(data).forEach(([gameID, entry]) => {
          if (now - entry.timestamp < this.cacheExpiry) {
            this.cache.set(gameID, entry);
          }
        });
      }
    } catch (error) {
      console.warn("Error loading ratings cache from storage:", error);
    }
  }

  /**
   * Save cached ratings to localStorage immediately
   */
  saveToStorage() {
    if (this._saveTimer !== null) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._dirty = false;
    try {
      const data = {};
      const now = Date.now();
      this.cache.forEach((entry, gameID) => {
        // Only save non-expired entries with valid ratings
        if (now - entry.timestamp < this.cacheExpiry && entry.rating > 0) {
          data[gameID] = entry;
        }
      });
      localStorage.setItem(this.storageKey, JSON.stringify(data));
    } catch (error) {
      console.warn("Error saving ratings cache to storage:", error);
    }
  }

  /**
   * Schedule a debounced write to localStorage
   */
  scheduleSaveToStorage() {
    this._dirty = true;
    if (this._saveTimer !== null) {
      clearTimeout(this._saveTimer);
    }
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flushStorage();
    }, this.saveDebounceMs);
  }

  /**
   * Flush any pending debounced write to localStorage
   */
  flushStorage() {
    if (this._saveTimer !== null) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this._dirty) return;
    this.saveToStorage();
  }

  /**
   * Subscribe to rating updates for a specific game
   * @param {string} gameID - The game ID to get rating for
   * @param {function} callback - Callback function that receives the rating
   * @returns {function} Unsubscribe function
   */
  subscribe(gameID, callback) {
    if (!gameID) return () => {};

    // Check cache first
    const cached = this.cache.get(gameID);
    if (cached && Date.now() - cached.timestamp < this.cacheExpiry) {
      // Immediately call back with cached value
      setTimeout(() => callback(cached.rating), 0);
      return () => {};
    }

    // Add subscriber
    if (!this.subscribers.has(gameID)) {
      this.subscribers.set(gameID, new Set());
    }
    this.subscribers.get(gameID).add(callback);

    // Add to queue if not already queued
    if (!this.queue.includes(gameID) && !this.cache.has(gameID)) {
      this.queue.push(gameID);
      this.processQueue();
    }

    // Return unsubscribe function
    return () => {
      const subs = this.subscribers.get(gameID);
      if (subs) {
        subs.delete(callback);
        if (subs.size === 0) {
          this.subscribers.delete(gameID);
          // Remove from queue if no subscribers
          const idx = this.queue.indexOf(gameID);
          if (idx > -1) {
            this.queue.splice(idx, 1);
          }
        }
      }
    };
  }

  /**
   * Process the queue one item at a time
   */
  async processQueue() {
    if (this.isProcessing || this.queue.length === 0) return;

    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const gameID = this.queue.shift();

        // Skip if no subscribers (component unmounted)
        if (!this.subscribers.has(gameID)) continue;

        try {
          const response = await fetch(`${API_URL}/app/v2/gamerating/${gameID}`);

          if (response.ok) {
            const data = await response.json();
            const rating = data.rating > 0 ? data.rating : 0;

            // Cache the result
            this.cache.set(gameID, {
              rating,
              timestamp: Date.now(),
            });

            // Debounce localStorage persistence across rapid queue bursts
            if (rating > 0) {
              this.scheduleSaveToStorage();
            }

            // Notify all subscribers
            const subs = this.subscribers.get(gameID);
            if (subs) {
              subs.forEach(callback => callback(rating));
            }
          }
        } catch (error) {
          console.error(`Error fetching rating for ${gameID}:`, error);
          // Cache a 0 rating on error to prevent retrying immediately
          this.cache.set(gameID, {
            rating: 0,
            timestamp: Date.now(),
          });
        }

        // Wait before processing next item
        if (this.queue.length > 0) {
          await new Promise(resolve => setTimeout(resolve, this.delayBetweenRequests));
        }
      }
    } finally {
      this.isProcessing = false;
      this.flushStorage();
    }
  }

  /**
   * Get cached rating if available
   * @param {string} gameID
   * @returns {number|null}
   */
  getCachedRating(gameID) {
    const cached = this.cache.get(gameID);
    if (cached && Date.now() - cached.timestamp < this.cacheExpiry) {
      return cached.rating;
    }
    return null;
  }

  /**
   * Clear the cache
   */
  clearCache() {
    this.cache.clear();
    if (this._saveTimer !== null) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._dirty = false;
  }

  /**
   * Clear expired cache entries
   */
  cleanupCache() {
    const now = Date.now();
    for (const [gameID, data] of this.cache.entries()) {
      if (now - data.timestamp > this.cacheExpiry) {
        this.cache.delete(gameID);
      }
    }
  }
}

// Export singleton instance
const ratingQueueService = new RatingQueueService();
export { RatingQueueService };
export default ratingQueueService;
