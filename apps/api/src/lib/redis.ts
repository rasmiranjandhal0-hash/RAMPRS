import Redis from 'ioredis';
import { env } from '../config/env.js';

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

/**
 * Minimal Redis-compatible interface with automatic in-memory fallback
 * when REDIS_URL is unavailable in local development.
 */
export interface RamprsRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode?: 'EX', ttlSeconds?: number): Promise<'OK'>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

class InMemoryRedisFallback implements RamprsRedisClient {
  private store = new Map<string, MemoryEntry>();

  private getValid(key: string): MemoryEntry | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string): Promise<string | null> {
    return this.getValid(key)?.value ?? null;
  }

  async set(key: string, value: string, expiryMode?: 'EX', ttlSeconds?: number): Promise<'OK'> {
    const expiresAt =
      expiryMode === 'EX' && typeof ttlSeconds === 'number'
        ? Date.now() + ttlSeconds * 1000
        : null;
    this.store.set(key, { value, expiresAt });
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }

  async incr(key: string): Promise<number> {
    const current = this.getValid(key);
    const next = current ? Number(current.value) + 1 : 1;
    this.store.set(key, {
      value: String(next),
      expiresAt: current?.expiresAt ?? null,
    });
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const current = this.getValid(key);
    if (!current) return 0;
    current.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }
}

const memoryFallback = new InMemoryRedisFallback();
let redisAvailable = false;

const rawRedis = new Redis(env.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  retryStrategy: (times) => (times > 2 ? null : 500),
});

rawRedis.on('ready', () => {
  redisAvailable = true;
});

rawRedis.on('error', () => {
  redisAvailable = false;
});

// Attempt non-blocking connection on startup
rawRedis.connect().catch(() => {
  if (env.NODE_ENV === 'production') {
    console.warn('⚠️ Redis connection failed in production; falling back to in-memory store.');
  }
});

export const redis: RamprsRedisClient = {
  async get(key: string) {
    if (!redisAvailable) return memoryFallback.get(key);
    try {
      return await rawRedis.get(key);
    } catch {
      return memoryFallback.get(key);
    }
  },
  async set(key: string, value: string, expiryMode?: 'EX', ttlSeconds?: number) {
    if (!redisAvailable) return memoryFallback.set(key, value, expiryMode, ttlSeconds);
    try {
      if (expiryMode === 'EX' && typeof ttlSeconds === 'number') {
        return await rawRedis.set(key, value, 'EX', ttlSeconds);
      }
      return await rawRedis.set(key, value);
    } catch {
      return memoryFallback.set(key, value, expiryMode, ttlSeconds);
    }
  },
  async del(key: string) {
    if (!redisAvailable) return memoryFallback.del(key);
    try {
      return await rawRedis.del(key);
    } catch {
      return memoryFallback.del(key);
    }
  },
  async incr(key: string) {
    if (!redisAvailable) return memoryFallback.incr(key);
    try {
      return await rawRedis.incr(key);
    } catch {
      return memoryFallback.incr(key);
    }
  },
  async expire(key: string, seconds: number) {
    if (!redisAvailable) return memoryFallback.expire(key, seconds);
    try {
      return await rawRedis.expire(key, seconds);
    } catch {
      return memoryFallback.expire(key, seconds);
    }
  },
};
