# Experimental Home Assistant reverse bridge

This is an opt-in proof of concept for Tizen 5.5 sets where the original WASM management socket is unavailable. It does not replace the original remote access. No HA integration is installed by this patch.

In the TV debugger set localStorage key `openiptv:ha-bridge` to a JSON object with `url` (private IPv4 ws/wss endpoint) and `token` (at least 32 characters, randomly generated). Restart the app. Remove the key and restart to disable. Never expose a plain ws endpoint outside a trusted LAN; prefer wss with a trusted certificate where possible.

Protocol v1: TV sends hello with token and protocol; the receiving server must verify token before replying with {"type":"welcome","protocol":1}. Every two seconds the TV publishes allowlisted playback state. Commands are {"type":"command","id":"unique","command":"pause"} (play, pause, stop, seek with seconds). Results are acceptance of intent, not confirmation of playback; observe later state. No provider URLs, artwork URLs, or provider credentials are sent. Backgrounding closes the connection.

Remaining work: user-facing setup, receiver and HA media_player, EPG/artwork/channel navigation, actual TV regression tests. This branch is experimental.
