import { DurableObject } from 'cloudflare:workers';

const WINDOW_MS = 60_000;
const MAX_FAILED_ATTEMPTS = 5;

export interface RateCheckResult {
  blocked: boolean;
  remaining: number;
  retryAfterSec: number;
}

/**
 * Sliding-window per-IP rate limiter Durable Object.
 * Allows at most 5 failed join attempts within a 60-second window.
 */
export class RateLimiterDO extends DurableObject {
  private async getAttempts(now: number): Promise<number[]> {
    const stored = (await this.ctx.storage.get<number[]>('attempts')) ?? [];
    const active = stored.filter((ts) => now - ts < WINDOW_MS);
    if (active.length !== stored.length) {
      await this.ctx.storage.put('attempts', active);
    }
    return active;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();
    const attempts = await this.getAttempts(now);

    if (url.pathname === '/check') {
      const blocked = attempts.length >= MAX_FAILED_ATTEMPTS;
      const oldest = attempts[0] ?? now;
      const retryAfterSec = blocked ? Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)) : 0;
      const result: RateCheckResult = {
        blocked,
        remaining: Math.max(0, MAX_FAILED_ATTEMPTS - attempts.length),
        retryAfterSec,
      };
      return Response.json(result);
    }

    if (url.pathname === '/fail' && request.method === 'POST') {
      const next = [...attempts, now];
      await this.ctx.storage.put('attempts', next);
      await this.ctx.storage.setAlarm(now + WINDOW_MS + 1000);
      const blocked = next.length > MAX_FAILED_ATTEMPTS;
      const oldest = next[0] ?? now;
      const retryAfterSec = blocked || next.length >= MAX_FAILED_ATTEMPTS
        ? Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000))
        : 0;
      const result: RateCheckResult = {
        blocked,
        remaining: Math.max(0, MAX_FAILED_ATTEMPTS - next.length),
        retryAfterSec,
      };
      return Response.json(result);
    }

    if (url.pathname === '/consume' && request.method === 'POST') {
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 20)));
      if (attempts.length >= limit) {
        const oldest = attempts[0] ?? now;
        const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
        return Response.json({
          blocked: true,
          remaining: 0,
          retryAfterSec,
        } satisfies RateCheckResult);
      }
      const next = [...attempts, now];
      await this.ctx.storage.put('attempts', next);
      await this.ctx.storage.setAlarm(now + WINDOW_MS + 1000);
      return Response.json({
        blocked: false,
        remaining: Math.max(0, limit - next.length),
        retryAfterSec: 0,
      } satisfies RateCheckResult);
    }

    // Lightweight daily global cap (UTC YYYY-MM-DD key, single storage integer write)
    if (url.pathname === '/daily' && request.method === 'POST') {
      const limit = Math.max(1, Math.min(50_000, Number(url.searchParams.get('limit') ?? 2000)));
      const dayKey = new Date(now).toISOString().slice(0, 10);
      const stored = (await this.ctx.storage.get<{ day: string; count: number }>('daily')) ?? {
        day: dayKey,
        count: 0,
      };
      const count = stored.day === dayKey ? stored.count : 0;
      if (count >= limit) {
        const tomorrow = Date.UTC(
          new Date(now).getUTCFullYear(),
          new Date(now).getUTCMonth(),
          new Date(now).getUTCDate() + 1
        );
        return Response.json({
          blocked: true,
          remaining: 0,
          retryAfterSec: Math.max(1, Math.ceil((tomorrow - now) / 1000)),
        } satisfies RateCheckResult);
      }
      await this.ctx.storage.put('daily', { day: dayKey, count: count + 1 });
      return Response.json({
        blocked: false,
        remaining: Math.max(0, limit - (count + 1)),
        retryAfterSec: 0,
      } satisfies RateCheckResult);
    }

    return new Response('Not found', { status: 404 });
  }

  async alarm(): Promise<void> {
    await this.getAttempts(Date.now());
  }
}
