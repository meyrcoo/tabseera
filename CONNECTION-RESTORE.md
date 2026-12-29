# Connection architecture

- WebSocket remains the live client transport.
- Room state and chat are stored in Upstash Redis using the REST API (`@upstash/redis`).
- Cross-instance room events (state, chat, reactions, and RTC signaling) are written atomically to short-lived Redis event lists and polled by each live WebSocket instance.
- Room updates retain version-checked Lua commits (CAS).
- Existing room/game logic in `rooms.cjs` and `game.cjs` is unchanged.

Required Vercel Production environment variables:
- `TABSEERA_REDIS_KV_REST_API_URL`
- `TABSEERA_REDIS_KV_REST_API_TOKEN`

The URL must be the Upstash REST HTTPS URL, not the TCP `rediss://` URL.
The token must be the Upstash REST token, not the TCP password.
