// WebSocket endpoint: use the proven legacy Redis Pub/Sub hub in the current Next/Vercel project.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createHub } = require('../rooms.cjs');
const { RedisStore } = require('../store.cjs');

const redisUrl = process.env.KV_URL || process.env.REDIS_URL;
const server = http.createServer((req, res) =>
  res.writeHead(426, { 'Content-Type': 'text/plain' }).end('WebSocket only')
);
const wss = new WebSocketServer({ server, maxPayload: 2048 });

if (redisUrl) {
  const hub = createHub({
    store: RedisStore.connect(redisUrl),
    renewAfter: 230000,
    idleAfter: 15 * 60 * 1000,
    maxHours: 150
  });
  wss.on('connection', hub.attach);
} else {
  console.error('Missing KV_URL or REDIS_URL');
  wss.on('connection', (ws) => {
    ws.on('error', () => {});
    ws.on('message', () =>
      ws.send(JSON.stringify({ t: 'error', msg: 'السيرفر مو جاهز للحين' }))
    );
  });
}

export default server;
