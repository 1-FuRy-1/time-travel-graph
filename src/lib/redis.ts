import { Redis } from "@upstash/redis";

export interface UpstashRedisClient {
  get<TData = unknown>(key: string): Promise<TData | null>;
  set<TData = unknown>(key: string, value: TData, opts?: { ex?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  eval<TArgs extends unknown[], TData = unknown>(
    script: string,
    keys: string[],
    args: TArgs
  ): Promise<TData>;
}

let cachedClient: UpstashRedisClient | null = null;
let cachedEnvSignature: string | null = null;
let testOverride: UpstashRedisClient | null | undefined = undefined;
let warnedInitFailure = false;

/**
 * Test hook:
 * - pass a mock client to force Redis behavior
 * - pass `null` to simulate Redis being unconfigured
 * - pass `undefined` to restore environment-based initialization
 */
export function setRedisClientForTests(client: UpstashRedisClient | null | undefined): void {
  testOverride = client;
}

/**
 * Returns true when Upstash Redis credentials are present (or a test client is injected).
 * Never logs or exposes URLs or tokens.
 */
export function isRedisConfigured(): boolean {
  if (testOverride !== undefined) {
    return testOverride !== null;
  }
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return Boolean(url && token);
}

/**
 * Lazily creates an Upstash Redis client when UPSTASH_REDIS_REST_URL and
 * UPSTASH_REDIS_REST_TOKEN are both configured. Returns null otherwise.
 * Never throws or logs secret values.
 */
export function getRedisClient(): UpstashRedisClient | null {
  if (testOverride !== undefined) {
    return testOverride;
  }

  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    cachedClient = null;
    cachedEnvSignature = null;
    return null;
  }

  // Only compare length + presence in-memory so we don't log or store extra copies
  const envSignature = `${url.length}:${token.length}`;
  if (cachedClient && cachedEnvSignature === envSignature) {
    return cachedClient;
  }

  try {
    cachedClient = new Redis({ url, token }) as unknown as UpstashRedisClient;
    cachedEnvSignature = envSignature;
    return cachedClient;
  } catch (error) {
    if (!warnedInitFailure) {
      warnedInitFailure = true;
      const errName = error instanceof Error ? error.name : "UnknownError";
      console.warn(`[redis] Failed to initialize Upstash client (${errName}).`);
    }
    return null;
  }
}

export function formatSafeErrorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}
