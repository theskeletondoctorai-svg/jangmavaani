// Minimal stand-ins for the Cloudflare runtime. Keep routing, SQLite, protocols and DO logic real.
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'cloudflare:workers') {
      const source = 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }';
      return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
    }
    if (name.startsWith('.') && existsSync(new URL(name + '.ts', context.parentURL))) name += '.ts';
    return next(name, context);
  },
});
export const { default: worker, RateLimiterDO, RoomSessionDO, RoomRegistryDO } = await import('../worker/index.ts');
export const { RoomRtcEngine } = await import('../src/net/rtc.ts');
hooks.deregister();

export function localWorker(t) {
  const env = {};
  const sessions = [];
  const registries = [];
  function namespace(Type) {
    const instances = new Map();
    return {
      idFromName: name => name,
      get(name) {
        if (instances.has(name)) return instances.get(name);
        const values = new Map();
        const sockets = [];
        let ready;
        const storage = {
          get: key => structuredClone(values.get(key)),
          put: (key, val) => values.set(key, structuredClone(val)),
          delete: keys => [keys].flat().forEach(key => values.delete(key)),
          setAlarm: when => { storage.alarm = when; },
          deleteAlarm: () => { storage.alarm = null; },
        };
        if (Type === RoomRegistryDO) {
          const db = new DatabaseSync(':memory:');
          t.after(() => db.close());
          storage.sql = {
            exec(query, ...params) {
              if (!params.length && query.includes('CREATE TABLE')) return db.exec(query);
              const rows = db.prepare(query).all(...params);
              return { one: () => rows[0], toArray: () => rows };
            },
          };
        }
        const instance = new Type({
          storage, getWebSockets: () => sockets,
          acceptWebSocket(ws) { ws.session = instance; sockets.push(ws); },
          blockConcurrencyWhile(fn) { ready = fn(); },
        }, env);
        if (Type === RoomRegistryDO) registries.push({ instance, storage });
        if (Type === RoomSessionDO) sessions.push({ instance, sockets, storage });
        const stub = { async fetch(url, init) {
          await ready;
          return instance.fetch(new Request(url, init));
        } };
        instances.set(name, stub);
        return stub;
      },
    };
  }
  env.RATE_LIMITER = namespace(RateLimiterDO);
  env.ROOM_REGISTRY = namespace(RoomRegistryDO);
  env.ROOM_SESSION = namespace(RoomSessionDO);
  const request = (path, init) => worker.fetch(new Request(new URL(path, 'https://studio.example'), init), env);
  return { env, request, sessions, registries };
}

export function replaceGlobal(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

export function useSockets(t) {
  replaceGlobal(t, 'WebSocketPair', class {
    constructor() {
      const client = { messages: [] };
      const server = {
        readyState: 1,
        serializeAttachment(meta) { this.meta = structuredClone(meta); },
        deserializeAttachment() { return structuredClone(this.meta); },
        close() { this.readyState = 3; },
        send(data) { client.messages.push(JSON.parse(data)); client.onmessage?.(data); },
      };
      client.server = server;
      return [client, server];
    }
  });
  // Node's HTTP Response constructor does not support status 101.
  replaceGlobal(t, 'Response', class extends Response {
    constructor(body, init) {
      if (init?.status === 101) return init;
      super(body, init);
    }
  });
}
