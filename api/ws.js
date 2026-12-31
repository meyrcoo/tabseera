// WebSocket endpoint with Upstash REST-backed room storage and event delivery.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createHub } = require('../rooms.cjs');
const { RedisStore } = require('../store.cjs');

const redisUrl =
  process.env.TABSEERA_REDIS_KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL ||
  process.env.KV_REST_API_URL;
const redisToken =
  process.env.TABSEERA_REDIS_KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN ||
  process.env.KV_REST_API_TOKEN;

const server = http.createServer((req, res) =>
  res.writeHead(426, { 'Content-Type': 'text/plain' }).end('WebSocket only')
);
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
