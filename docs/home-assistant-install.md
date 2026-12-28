# Experimental Home Assistant integration 0.1.0

Copy custom_components/openiptv into the HA config directory under custom_components, restart HA and add OpenIPTV in Settings > Devices & services. Enter the HA LAN IPv4, the TV IPv4, port 8766, and the same random token used for the TV test. On the TV set the bridge URL to ws://HA_LAN_IP:8766/ and restart OpenIPTV. No PC server is required. Plain WS is for a trusted private network only; do not forward this port. The listener binds to the specified local IP and restricts peers to the configured TV IP. DHCP reservations are recommended. The entity becomes unavailable when the app is hidden or disconnected. Remove the integration to stop its listener.

The integration is experimental, not released or tested on HA Core yet. No artwork, EPG, browse media or channel selection yet. HACS metadata is present but this branch is not a standalone released HACS repository.
