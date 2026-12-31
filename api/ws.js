// WebSocket endpoint with Upstash REST-backed room storage and event delivery.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createHub } = require('../rooms.cjs');
const { RedisStore } = require('../store.cjs');

// أول قاعدة مربوطة كاملة (رابط ومفتاح) هي اللي تُستخدم. الجديدة TABSEERA2 قبل القديمة
const [redisUrl, redisToken] = [
  ['TABSEERA2_KV_REST_API_URL', 'TABSEERA2_KV_REST_API_TOKEN'],
  ['TABSEERA_REDIS_KV_REST_API_URL', 'TABSEERA_REDIS_KV_REST_API_TOKEN'],
  ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
  ['KV_REST_API_URL', 'KV_REST_API_TOKEN'],
].map((pair) => pair.map((name) => process.env[name])).find(([url, token]) => url && token) || [];

// فحص مؤقت: يجرب خطوات فتح الغرفة على رمز ما يطلع للاعبين أبداً، ويقول وين وقفت
async function check() {
  const out = [], clean = (e) => String(e?.message || e).split(/,? command was/i)[0].slice(0, 300);
  let store, off, v = 0;
  const step = async (name, fn) => {
    try { await fn(); out.push(`${name}: ok`); } catch (e) { out.push(`${name}: ${e?.name}: ${clean(e)}`); }
  };
  await step('connect', async () => { store = RedisStore.connect(redisUrl, redisToken); });
  if (!store) return out.join('\n');
  await step('spend', () => store.spend(0));
  await step('subscribe', async () => { off = await store.subscribe('DIAG', () => {}); });
  await step('chat', () => store.chat('DIAG'));
  await step('beat', async () => { v = (await store.beat('DIAG', ['diag'], [])).v; });
  await step('commit', async () => { if (!await store.commit('DIAG', v, '{}', { k: 'none' })) throw new Error('version mismatch'); });
  await step('load', () => store.load('DIAG'));
  await step('close', () => store.close('DIAG', v + 1, { k: 'none' }));
  if (off) await off();
  return out.join('\n');
}
const server = http.createServer(async (req, res) => {
  if (/[?&]check\b/.test(req.url || '')) {
    const text = await check().catch(() => 'check failed');
    return res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(text);
  }
  return res.writeHead(426, { 'Content-Type': 'text/plain' }).end('WebSocket only');
});
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

if (redisUrl && redisToken) {
  const hub = createHub({
    store: RedisStore.connect(redisUrl, redisToken),
    renewAfter: 230000,
    idleAfter: 15 * 60 * 1000,
    maxHours: 150
  });
  wss.on('connection', hub.attach);
} else {
  console.error('Missing Upstash REST URL/token environment variables');
  wss.on('connection', (ws) => {
    ws.on('error', () => {});
    ws.on('message', () =>
      ws.send(JSON.stringify({ t: 'error', msg: 'السيرفر مو جاهز للحين' }))
    );
  });
}

export default server;
