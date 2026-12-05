# RestCord voice relay
RestCord is audio-only. It tries direct WebRTC first and uses a TURN relay when needed. Without relay configuration, restricted or symmetric-NAT networks may still fail.
 
## Activate one provider in Vercel production
- Cloudflare Realtime TURN: add server-only CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_TOKEN. Generate a dedicated TURN key; the token is the TURN key secret, not a broad account token. The frontend never receives it.
- Self-hosted coturn: add server-only RESTCORD_TURN_SECRET (random 32+ characters) and RESTCORD_TURN_URLS (comma-separated public turn: / turns: URLs). Configure coturn use-auth-secret with the same secret, a real public relay address, public relay port range, and TLS on TCP 443 for restricted networks. Do not run an unauthenticated public relay. Do not allow access to private, loopback, link-local or multicast destinations. Configure quotas and monitor egress.
 
The authenticated voiceIce API is rate-limited. It returns per-user TURN credentials expiring within four hours, not the long-lived secret. The app caches them in memory; credentials do not go into browser storage. Redeploy after updating production environment variables.
 
Before claiming activation, test two phones on different networks (Wi-Fi vs cellular), including a restrictive network or a forced relay-only test. Confirm actual bidirectional audio and a selected relay ICE candidate; a successful ring or SDP negotiation is not proof that audio works.
