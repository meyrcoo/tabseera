// وين تنحفظ الغرف. نفس الأوامر بطريقتين: ذاكرة الجهاز (لما يكون سيرفر واحد) أو Redis (لما تكون السيرفرات كثيرة).
// كل حفظ يقول "كانت النسخة رقم كذا". لو أحد سبقه وغيّرها ينرفض، ويعيد من آخر نسخة.
const ROOM_TTL = 6 * 60 * 60; // ثواني، من آخر حركة
const ALIVE_TTL = 50;         // ثواني، والنبضة كل 20
const CHAT_KEEP = 60;
const MAX_ROOMS = 500;
const SPENT_DAYS = 30;        // عداد وقت السيرفر يحسب آخر 30 يوم
const today = () => Math.floor(Date.now() / 86400000);

class MemoryStore {
  constructor() { this.rooms = new Map(); this.chats = new Map(); this.alive = new Map(); this.subs = new Map(); this.days = new Map(); }

  sweep() {
    const now = Date.now();
    for (const [code, r] of this.rooms) if (r.until < now) { this.rooms.delete(code); this.chats.delete(code); }
    for (const [conn, until] of this.alive) if (until < now) this.alive.delete(conn);
  }

  async load(code) {
    this.sweep();
    const r = this.rooms.get(code);
    return r ? { v: r.v, json: r.json } : null;
  }

  async commit(code, before, json, msg) {
    const r = this.rooms.get(code);
    if ((r ? r.v : 0) !== before) return false;
    if (!r && this.rooms.size >= MAX_ROOMS) throw new Error('الغرف كلها مليانة، جرب بعد شوي');
    this.rooms.set(code, { v: before + 1, json, until: Date.now() + ROOM_TTL * 1000 });
    this.publish(code, msg);
    return true;
  }

  async publish(code, msg) { for (const fn of this.subs.get(code) || []) queueMicrotask(() => fn(msg)); }

  async subscribe(code, fn) {
    if (!this.subs.has(code)) this.subs.set(code, new Set());
    this.subs.get(code).add(fn);
    return async () => { const s = this.subs.get(code); if (s && s.delete(fn) && !s.size) this.subs.delete(code); };
  }

  async say(code, line, msg) {
    const list = this.chats.get(code) || [];
    this.chats.set(code, [...list, line].slice(-CHAT_KEEP));
    this.publish(code, msg);
  }

  async chat(code) { return this.chats.get(code) || []; }

  // نمسح الغرفة إذا ما تغيرت من آخر مرة شفناها
  async close(code, before, msg) {
    const r = this.rooms.get(code);
    if (!r || r.v !== before) return false;
    this.rooms.delete(code);
    this.chats.delete(code);
    this.publish(code, msg);
    return true;
  }

  async beat(code, mine, others) {
    this.sweep();
    for (const c of mine) this.alive.set(c, Date.now() + ALIVE_TTL * 1000);
    const r = this.rooms.get(code);
    return { v: r ? r.v : 0, dead: others.filter((c) => !this.alive.has(c)) };
  }

  // يزيد ثواني على اليوم، ويرجع مجموع آخر 30 يوم
  async spend(seconds, day = today()) {
    this.days.set(day, (this.days.get(day) || 0) + seconds);
    for (const d of this.days.keys()) if (d < day - SPENT_DAYS) this.days.delete(d);
    return [...this.days.values()].reduce((a, b) => a + b, 0);
  }
}

const COMMIT = `
local v = redis.call('HGET', KEYS[1], 'v') or '0'
if v ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'json', ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('PUBLISH', KEYS[1], ARGV[5])
return 1`;
const CLOSE = `
local v = redis.call('HGET', KEYS[1], 'v') or '0'
if v ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1], KEYS[2])
redis.call('PUBLISH', KEYS[1], ARGV[2])
return 1`;
const SAY = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], ARGV[2], -1)
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('PUBLISH', KEYS[2], ARGV[4])
return 1`;
const BEAT = `
local mine = tonumber(ARGV[1])
local v = redis.call('HGET', KEYS[1], 'v') or '0'
local on = ''
for i = 2, #KEYS do
  if i - 1 <= mine then redis.call('SET', KEYS[i], '1', 'EX', ARGV[2])
  elseif redis.call('EXISTS', KEYS[i]) == 1 then on = on .. '1'
  else on = on .. '0' end
end
return v .. ':' .. on`;
const SPEND = `
redis.call('HINCRBY', KEYS[1], ARGV[1], ARGV[2])
local all = redis.call('HGETALL', KEYS[1])
local sum = 0
for i = 1, #all, 2 do
  if tonumber(all[i]) < tonumber(ARGV[3]) then redis.call('HDEL', KEYS[1], all[i])
  else sum = sum + tonumber(all[i + 1]) end
end
return tostring(sum)`;

class RedisStore {
  // sub اتصال ثاني للاستماع بس
  constructor(db, sub) {
    this.db = db;
    this.sub = sub;
    this.subs = new Map();
    for (const c of [db, sub]) c.on('error', (e) => console.error('redis:', e.message));
    sub.on('message', (key, raw) => {
      const fns = this.subs.get(key);
      if (!fns) return;
      const msg = JSON.parse(raw);
      for (const fn of fns) fn(msg);
    });
  }

  static connect(url) {
    if (!url || !/^rediss?:\/\//i.test(url)) {
      throw new Error('REDIS_URL must be a redis:// or rediss:// connection URL');
    }

    const Redis = require('ioredis');
    const options = {
      // Upstash TCP connections can be reset briefly. Keep the command queued
      // while ioredis reconnects instead of failing after four attempts.
      maxRetriesPerRequest: null,
      enableOfflineQueue: true,
      connectTimeout: 15000,
      keepAlive: 10000,
      noDelay: true,
      retryStrategy(times) {
        return Math.min(250 * Math.max(1, times), 3000);
      },
      reconnectOnError(err) {
        return /READONLY|ECONNRESET|ETIMEDOUT|EPIPE/i.test(err.message);
      },
    };

    const make = (role) => {
      const client = new Redis(url, options);
      client.on('ready', () => console.info(`redis ${role}: ready`));
      client.on('reconnecting', (delay) => console.warn(`redis ${role}: reconnecting in ${delay}ms`));
      client.on('end', () => console.warn(`redis ${role}: connection ended`));
      return client;
    };

    return new RedisStore(make('commands'), make('pubsub'));
  }

  async load(code) {
    const [v, json] = await this.db.hmget(room(code), 'v', 'json');
    return json ? { v: Number(v), json } : null;
  }

  async commit(code, before, json, msg) {
    return (await this.db.eval(COMMIT, 2, room(code), talk(code), String(before), String(before + 1), json, ROOM_TTL, JSON.stringify(msg))) === 1;
  }

  async publish(code, msg) { await this.db.publish(room(code), JSON.stringify(msg)); }

  async subscribe(code, fn) {
    const key = room(code);
    if (!this.subs.has(key)) this.subs.set(key, new Set());
    this.subs.get(key).add(fn);
    await this.sub.subscribe(key);
    return async () => {
      const s = this.subs.get(key);
      if (s && s.delete(fn) && !s.size) { this.subs.delete(key); await this.sub.unsubscribe(key); if (this.subs.has(key)) await this.sub.subscribe(key); }
    };
  }

  async say(code, line, msg) { await this.db.eval(SAY, 2, talk(code), room(code), JSON.stringify(line), -CHAT_KEEP, ROOM_TTL, JSON.stringify(msg)); }

  async close(code, before, msg) { return (await this.db.eval(CLOSE, 2, room(code), talk(code), String(before), JSON.stringify(msg))) === 1; }

  async chat(code) { return (await this.db.lrange(talk(code), 0, -1)).map((x) => JSON.parse(x)); }

  async beat(code, mine, others) {
    const keys = [room(code), ...[...mine, ...others].map((c) => `tabseera:on:${c}`)];
    const [v, on] = (await this.db.eval(BEAT, keys.length, ...keys, mine.length, ALIVE_TTL)).split(':');
    return { v: Number(v), dead: others.filter((_, i) => on[i] !== '1') };
  }

  async spend(seconds, day = today()) { return Number(await this.db.eval(SPEND, 1, 'tabseera:spent', day, seconds, day - SPENT_DAYS)); }
}
const room = (code) => `tabseera:room:${code}`;
const talk = (code) => `tabseera:chat:${code}`;

module.exports = { MemoryStore, RedisStore };
