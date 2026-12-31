// نسخة كلاودفلير: مكان واحد (Durable Object) فيه كل الغرف، فما نحتاج Redis.
// الواجهة من مجلد public، واللعب نفسه من rooms.cjs و game.cjs بدون تغيير.
import { DurableObject } from 'cloudflare:workers';
import hubModule from '../rooms.cjs';
import storeModule from '../store.cjs';

const { createHub } = hubModule;
const { MemoryStore } = storeModule;
const MAX_MESSAGE = 64 * 1024;

// الغرف بالذاكرة، ونسخة منها محفوظة عشان ما تضيع إذا أعاد كلاودفلير التشغيل
export class SavedStore extends MemoryStore {
  constructor(storage) { super(); this.disk = storage; }

  async restore() {
    const now = Date.now();
    for (const [key, r] of await this.disk.list({ prefix: 'room:' })) {
      const code = key.slice(5);
      if (r.until < now) { this.forget(code); continue; }
      // كل الاتصالات انقطعت مع إعادة التشغيل
      const room = JSON.parse(r.json);
      for (const s of room.seats) if (s && s.conn) { s.conn = null; s.leftAt = now; }
      room.watchers = [];
      this.rooms.set(code, { ...r, json: JSON.stringify(room) });
    }
    for (const [key, list] of await this.disk.list({ prefix: 'chat:' })) {
      const code = key.slice(5);
      if (this.rooms.has(code)) this.chats.set(code, list); else this.disk.delete(key);
    }
  }

  forget(code) { this.disk.delete([`room:${code}`, `chat:${code}`]); }

  sweep() {
    const now = Date.now();
    for (const [code, r] of this.rooms) if (r.until < now) this.forget(code);
    super.sweep();
  }

  async commit(code, before, json, msg) {
    const isNew = !this.rooms.has(code), done = await super.commit(code, before, json, msg);
    if (done) {
      if (isNew) this.disk.delete(`chat:${code}`);
      this.disk.put(`room:${code}`, this.rooms.get(code));
    }
    return done;
  }

  async say(code, line, msg) {
    await super.say(code, line, msg);
    this.disk.put(`chat:${code}`, this.chats.get(code));
  }

  async close(code, before, msg) {
    const done = await super.close(code, before, msg);
    if (done) this.forget(code);
    return done;
  }
}

// rooms.cjs مكتوب على مكتبة ws، وهذا يعطيه نفس الشكل فوق اتصال كلاودفلير
class Socket {
  #ws; #on = {}; #closed = false;
  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', ({ data }) => {
      if (data === '{"t":"pong"}') { this.#emit('pong'); return; }
      if (typeof data !== 'string' || data.length > MAX_MESSAGE) { this.close(); return; }
      this.#emit('message', data);
    });
    ws.addEventListener('close', () => this.#end());
    ws.addEventListener('error', () => this.#end());
  }
  #emit(name, value) { for (const fn of this.#on[name] || []) fn(value); }
  #end() {
    if (this.#closed) return;
    this.#closed = true;
    try { this.#ws.close(); } catch { /* مقفل من قبل */ }
    this.#emit('close');
  }
  get readyState() { return this.#closed ? 3 : 1; }
  on(name, fn) { (this.#on[name] ||= []).push(fn); }
  send(text) { if (!this.#closed) try { this.#ws.send(text); } catch { this.#end(); } }
  ping() { this.send('{"t":"ping"}'); }
  close() { this.#end(); }
  terminate() { this.#end(); }
}

export class Lobby extends DurableObject {
  options() { return { idleAfter: 15 * 60 * 1000 }; }

  constructor(ctx, env) {
    super(ctx, env);
    const store = new SavedStore(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      await store.restore();
      this.hub = createHub({ store, ...this.options() });
    });
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    this.hub.attach(new Socket(server));
    return new Response(null, { status: 101, webSocket: client });
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/api/ws') return env.ASSETS.fetch(request);
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return new Response('WebSocket only', { status: 426 });
    return env.LOBBY.get(env.LOBBY.idFromName('main'), { locationHint: 'me' }).fetch(request);
  },
};
