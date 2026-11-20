# Changelog

## 0.1.0
- New look: gradient status cards with a rounded accent border, a status icon (tick, cross, alert, pause, ping pulse, padlock), name and value text, and a recessed heartbeat strip.
- Text is now drawn into the key image with a built-in pixel font, so it looks the same everywhere. Turn on "Let OpenDeck draw the key text" in the settings to use OpenDeck's own title instead.
- Friendlier error states: AUTH, URL, TLS, TIMEOUT and OFFLINE each get a short hint line.
- Restyled settings panel (cards, connection status chip) and new plugin icons.
- Heartbeat strip: the last 16 polls are drawn along the bottom of each key.
- Flash: the key flashes red (and signals an alert) when a monitor goes down. Can be turned off per key.
- Cycle info: new "Cycle info" press mode. Short press steps through status, ping and TLS cert days. On a Summary key it steps through each down/pending monitor. Long press opens the dashboard.
- Monitor key: status colour, name and ping.
- Summary key: up/down counts with optional name filter.
- API key auth via the `/metrics` endpoint (Basic auth, key as password).
- Error states (AUTH, OFFLINE, URL, TLS, TIMEOUT), self-signed certificate option.
- Zero dependencies (built-in WebSocket client).
