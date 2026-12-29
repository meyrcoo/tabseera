# Deployment steps

1. Replace the project files with this archive's contents.
2. In Vercel Production Environment Variables, keep these exact variables:
   - `TABSEERA_REDIS_KV_REST_API_URL` = Upstash **REST** HTTPS URL (`https://...upstash.io`)
   - `TABSEERA_REDIS_KV_REST_API_TOKEN` = Upstash **REST** token
3. The WebSocket backend in this version does not use `REDIS_URL`, `KV_URL`, TCP port 6379, or the Upstash TCP password.
4. Commit and push to the connected GitHub repository, then wait for the Production deployment to become Ready.
5. Test in this order: create a room, join from a second browser/device, send chat/reaction, test voice signaling, then play a full round.

This update keeps the existing WebSocket and game/room logic. It replaces only the Redis transport and the cross-instance event delivery mechanism. Event delivery uses Redis REST polling at 250 ms intervals; it is not the original TCP Pub/Sub transport.
