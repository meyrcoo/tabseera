// وين تنحفظ الغرف. نفس الأوامر بطريقتين: ذاكرة الجهاز (لما يكون سيرفر واحد) أو Redis (لما تكون السيرفرات كثيرة).
// كل حفظ يقول "كانت النسخة رقم كذا". لو أحد سبقه وغيّرها ينرفض، ويعيد من آخر نسخة.
const ROOM_TTL = 6 * 60 * 60; // ثواني، من آخر حركة
const ALIVE_TTL = 50;         // ثواني، والنبضة كل 20
const CHAT_KEEP = 60;
const MAX_ROOMS = 500;
const SPENT_DAYS = 30;        // عداد وقت السيرفر يحسب آخر 30 يوم
const QUIET_AFTER = 15000;    // بعد كم ملي ثانية بدون أحداث نهدّي السؤال عن الجديد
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
    if (!r) this.chats.delete(code); // شات غرفة قديمة بنفس الرمز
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

// Old deployments stored room snapshots as a Redis string; newer code uses a hash.
// Read either representation and convert a legacy string to a hash on the next commit.
const COMMIT = `
local typ = redis.call('TYPE', KEYS[1]).ok
local v = '0'
if typ == 'hash' then
  v = redis.call('HGET', KEYS[1], 'v') or '0'
elseif typ == 'string' then
  local raw = redis.call('GET', KEYS[1])
  local ok, old = pcall(cjson.decode, raw)
  if ok and type(old) == 'table' then
    v = tostring(old.v or '0')
    if old.json then raw = old.json end
  else
    v = '0'
  end
end
if v ~= ARGV[1] then return 0 end
if v == '0' then redis.call('DEL', KEYS[2]) end
if typ ~= 'none' and typ ~= 'hash' then redis.call('DEL', KEYS[1]) end
redis.call('HSET', KEYS[1], 'v', ARGV[2], 'json', ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('EXPIRE', KEYS[2], ARGV[4])
local id = redis.call('INCR', KEYS[4])
local item = '{"id":' .. id .. ',"msg":' .. ARGV[5] .. '}'
redis.call('LPUSH', KEYS[3], item)
redis.call('LTRIM', KEYS[3], 0, 199)
redis.call('EXPIRE', KEYS[3], ARGV[4])
redis.call('EXPIRE', KEYS[4], ARGV[4])
return 1`;
const CLOSE = `
local typ = redis.call('TYPE', KEYS[1]).ok
local v = '0'
if typ == 'hash' then v = redis.call('HGET', KEYS[1], 'v') or '0'
elseif typ == 'string' then
  local ok, old = pcall(cjson.decode, redis.call('GET', KEYS[1]))
  if ok and type(old) == 'table' then v = tostring(old.v or '0') end
end
if v ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1], KEYS[2])
local id = redis.call('INCR', KEYS[4])
local item = '{"id":' .. id .. ',"msg":' .. ARGV[2] .. '}'
redis.call('LPUSH', KEYS[3], item)
redis.call('LTRIM', KEYS[3], 0, 199)
redis.call('EXPIRE', KEYS[3], ARGV[3])
redis.call('EXPIRE', KEYS[4], ARGV[3])
return 1`;
const SAY = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], ARGV[2], -1)
redis.call('EXPIRE', KEYS[1], ARGV[3])
local id = redis.call('INCR', KEYS[3])
local item = '{"id":' .. id .. ',"msg":' .. ARGV[4] .. '}'
redis.call('LPUSH', KEYS[2], item)
redis.call('LTRIM', KEYS[2], 0, 199)
redis.call('EXPIRE', KEYS[2], ARGV[3])
redis.call('EXPIRE', KEYS[3], ARGV[3])
return 1`;
const EVENT = `
local id = redis.call('INCR', KEYS[2])
local item = '{"id":' .. id .. ',"msg":' .. ARGV[1] .. '}'
redis.call('LPUSH', KEYS[1], item)
redis.call('LTRIM', KEYS[1], 0, 199)
redis.call('EXPIRE', KEYS[1], ARGV[2])
redis.call('EXPIRE', KEYS[2], ARGV[2])
return id`;
// الأحداث الجديدة بس. لو رقم الأحداث رجع من البداية (انتهت مدته) نبدأ معه من جديد
const POLL = `
local seq = tonumber(redis.call('GET', KEYS[2]) or '0')
local cursor = tonumber(ARGV[1])
if seq == cursor then return {} end
if seq < cursor then cursor = 0 end
local out = redis.call('LRANGE', KEYS[1], 0, seq - cursor - 1)
table.insert(out, 1, tostring(seq))
return out`;
const BEAT = `
local mine = tonumber(ARGV[1])
local typ = redis.call('TYPE', KEYS[1]).ok
local v = '0'
if typ == 'hash' then v = redis.call('HGET', KEYS[1], 'v') or '0'
elseif typ == 'string' then
  local ok, old = pcall(cjson.decode, redis.call('GET', KEYS[1]))
  if ok and type(old) == 'table' then v = tostring(old.v or '0') end
end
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
  // REST requests avoid long-lived TCP sockets, which were repeatedly reset
  // between Vercel functions and Upstash. Cross-instance notifications use a
  // small Redis event list polled by each live WebSocket function instance.
  constructor(redis) {
    this.db = redis;
    this.subs = new Map();
  }

  static connect(url, token) {
    if (!url || !token || !/^https:\/\//i.test(url)) {
      throw new Error('Upstash REST URL and REST token are required');
    }
    const { Redis } = require('@upstash/redis');
    const redis = new Redis({ url, token, automaticDeserialization: false });
    return new RedisStore(redis);
  }

  async load(code) {
    // Do the type check and read in one Redis-side operation. A separate TYPE
    // followed by HGETALL can still race with another writer and throw WRONGTYPE.
    const raw = await this.db.eval(`
      local typ = redis.call('TYPE', KEYS[1]).ok
      if typ == 'hash' then
        local v = redis.call('HGET', KEYS[1], 'v') or '0'
        local json = redis.call('HGET', KEYS[1], 'json')
        if not json then return false end
        return cjson.encode({v=v, json=json})
      elseif typ == 'string' then
        local value = redis.call('GET', KEYS[1])
        if not value then return false end
        local ok, decoded = pcall(cjson.decode, value)
        if ok and type(decoded) == 'table' then
          if type(decoded.json) == 'string' then
            return cjson.encode({v=tostring(decoded.v or '0'), json=decoded.json})
          end
          if decoded.code then
            return cjson.encode({v=tostring(decoded.v or '0'), json=value})
          end
        end
      end
      return false`, [room(code)], []);
    if (!raw) return null;
    let value;
    try { value = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
    return value && typeof value.json === 'string'
      ? { v: Number(value.v) || 0, json: value.json }
      : null;
  }

  async commit(code, before, json, msg) {
    return Number(await this.db.eval(
      COMMIT, [room(code), talk(code), events(code), eventSeq(code)],
      [String(before), String(before + 1), json, ROOM_TTL, JSON.stringify(msg)]
    )) === 1;
  }

  async publish(code, msg) {
    await this.db.eval(
      EVENT, [events(code), eventSeq(code)],
      [JSON.stringify(msg), ROOM_TTL]
    );
  }

  async subscribe(code, fn) {
    const key = room(code);
    let channel = this.subs.get(key);
    if (!channel) {
      channel = { fns: new Set(), cursor: 0, timer: null, busy: false, lastError: '', active: Date.now(), asked: 0 };
      this.subs.set(key, channel);
      channel.ready = this.db.get(eventSeq(code)).then((seq) => { channel.cursor = Number(seq) || 0; });
    }
    try { await channel.ready; } catch (e) {
      if (this.subs.get(key) === channel) this.subs.delete(key);
      throw e;
    }
    channel.fns.add(fn);

    if (!channel.timer) {
      const poll = async () => {
        const now = Date.now();
        if (channel.busy || !channel.fns.size) return;
        // الغرفة هادية: نسأل كل ثانية بدل أربع مرات، عشان ما تخلص حصة القاعدة
        if (now - channel.active > QUIET_AFTER && now - channel.asked < 950) return;
        channel.busy = true;
        channel.asked = now;
        try {
          const rows = await this.db.eval(POLL, [events(code), eventSeq(code)], [channel.cursor]) || [];
          const seq = rows.length ? Number(rows[0]) : channel.cursor;
          if (seq < channel.cursor) channel.cursor = 0;
          const batch = [];
          for (const raw of rows.slice(1)) {
            try {
              const item = typeof raw === 'string' ? JSON.parse(raw) : raw;
              if (Number(item.id) > channel.cursor) batch.push(item);
            } catch (e) { console.error('room event:', e.message); }
          }
          batch.sort((a, b) => Number(a.id) - Number(b.id));
          if (batch.length) channel.active = Date.now();
          for (const item of batch) {
            channel.cursor = Math.max(channel.cursor, Number(item.id) || 0);
            for (const listener of [...channel.fns]) {
              try { listener(item.msg); } catch (e) { console.error('room listener:', e.message); }
            }
          }
          channel.cursor = Math.max(channel.cursor, seq);
          channel.lastError = '';
        } catch (e) {
          const message = e?.message || String(e);
          if (message !== channel.lastError) {
            console.warn('redis event poll:', message);
            channel.lastError = message;
          }
        } finally {
          channel.busy = false;
        }
      };
      channel.timer = setInterval(poll, 250);
      // Catch an event that arrives just after the initial cursor read.
      poll();
    }

    return async () => {
      const current = this.subs.get(key);
      if (!current) return;
      current.fns.delete(fn);
      if (!current.fns.size) {
        clearInterval(current.timer);
        this.subs.delete(key);
      }
    };
  }

  async say(code, line, msg) {
    await this.db.eval(
      SAY, [talk(code), events(code), eventSeq(code)],
      [JSON.stringify(line), -CHAT_KEEP, ROOM_TTL, JSON.stringify(msg)]
    );
  }

  async chat(code) {
    return (await this.db.lrange(talk(code), 0, -1)).map((x) =>
      typeof x === 'string' ? JSON.parse(x) : x
    );
  }

  async close(code, before, msg) {
    return Number(await this.db.eval(
      CLOSE, [room(code), talk(code), events(code), eventSeq(code)],
      [String(before), JSON.stringify(msg), ROOM_TTL]
    )) === 1;
  }

  async beat(code, mine, others) {
    const keys = [room(code), ...[...mine, ...others].map((c) => `tabseera:on:${c}`)];
    const result = await this.db.eval(BEAT, keys, [mine.length, ALIVE_TTL]);
    const [v, on] = String(result).split(':');
    return { v: Number(v), dead: others.filter((_, i) => on[i] !== '1') };
  }

  async spend(seconds, day = today()) {
    return Number(await this.db.eval(
      SPEND, ['tabseera:spent:v2'], [day, seconds, day - SPENT_DAYS]
    ));
  }
}
const room = (code) => `tabseera:room:${code}`;
const talk = (code) => `tabseera:chat:${code}`;
const events = (code) => `tabseera:events:${code}`;
const eventSeq = (code) => `tabseera:event-seq:${code}`;

module.exports = { MemoryStore, RedisStore };
