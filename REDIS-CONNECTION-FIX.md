# Redis transport change

The previous ioredis TCP transport repeatedly failed with `ECONNRESET` in the Vercel function runtime.
This version uses `@upstash/redis` over HTTPS for all Redis commands and replaces the long-lived Redis Pub/Sub socket with short-interval polling of Redis event lists.

Required Vercel Production variables:
- `TABSEERA_REDIS_KV_REST_API_URL` (Upstash REST URL, `https://...upstash.io`)
- `TABSEERA_REDIS_KV_REST_API_TOKEN` (Upstash REST token)

No TCP `REDIS_URL` is required by this version. Do not paste tokens into source files or chat.
After pushing and redeploying, verify new logs show no `ECONNRESET` or `ioredis` reconnect messages, then test create/join/chat/voice signaling and a full game.
