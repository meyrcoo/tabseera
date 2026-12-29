# Redis connection resilience fix

This update changes only the Redis connection options in `store.cjs`.
- Removes the four-attempt per-request failure (`maxRetriesPerRequest: 4`).
- Keeps commands queued while ioredis reconnects.
- Uses capped exponential reconnect delays and a 15-second connect timeout.
- Enables TCP keepalive and logs ready/reconnecting/end events without printing credentials.

Keep `REDIS_URL` in Vercel as the Upstash `rediss://` TCP URL. Do not replace it with the REST URL or token.
After pushing, redeploy Production and inspect Vercel Logs for `redis commands: ready` and `redis pubsub: ready`.
This is a code-level resilience change; it cannot prove the live Upstash connection until deployed and tested.
