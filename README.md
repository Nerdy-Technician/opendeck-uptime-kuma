# OpenDeck Uptime Kuma

<p align="center">
  <a href="https://discord.gg/FhwKMgupxB"><img src="https://raw.githubusercontent.com/Nerdy-Technician/NerdyStore/main/.github/discord-button.svg" alt="Join the Discord" height="56"></a>
</p>

Show [Uptime Kuma](https://github.com/louislam/uptime-kuma) monitor status on your [OpenDeck](https://github.com/nekename/OpenDeck) (or Stream Deck) keys, using a read-only **API key**.

> Early release. Tested against a mock Uptime Kuma and a mock host, so reports from real setups are welcome.

## Features
- **Monitor** key: shows one monitor's name and status (green up, red down, orange pending, blue maintenance, grey N/A) plus ping when up.
- **Summary** key: "ALL UP 12/12" or "3 DOWN of 12", with an optional name filter (e.g. `proxmox, nas`).
- Drawn status cards: gradient colour per state, status icon, name, value and a hint line. Text is drawn by the plugin (pixel font), or switch to OpenDeck's own text in the settings.
- Heartbeat strip along the bottom of each key showing the last 16 polls.
- Key flashes when a monitor goes down (optional, per key).
- Press a key to open your Kuma dashboard, refresh now, or cycle info (status, ping, TLS cert days; on a Summary key, each problem monitor). In cycle mode a long press opens the dashboard.
- Clear error states: AUTH, OFFLINE, URL, TLS, TIMEOUT. A failed poll never shows green.
- No dependencies. Needs `node` (14 or newer) on your PATH.

## Install
Download `dev.nerdytech.uptimekuma.sdPlugin.zip` from the [Releases](../../releases) page, then on Linux:

```bash
unzip dev.nerdytech.uptimekuma.sdPlugin.zip -d ~/.config/opendeck/plugins/
```

Restart OpenDeck. From source, copy the `dev.nerdytech.uptimekuma.sdPlugin` folder to the same place.

## Set up
1. In Uptime Kuma: **Settings → API Keys → Add API Key**. Copy the key.
2. In OpenDeck, drag **Monitor** or **Summary** onto a key.
3. In the key settings, enter your Kuma URL and the API key, then click **Test connection**.
4. On a Monitor key, choose a monitor from the list.

## How it works
The plugin polls `<URL>/metrics` (Uptime Kuma's Prometheus endpoint) with HTTP Basic auth: empty username, API key as the password. API keys only grant access to this endpoint, so the plugin is read-only.

## Limitations
- Cannot pause or resume monitors (needs a Kuma login, not an API key).
- Paused monitors are absent from `/metrics`: they show N/A and are not counted in Summary.
- Monitors with identical names cannot be told apart.
- The built-in key font covers letters, digits and common punctuation (shown in capitals). Other characters show as `?`; use the host-text option if you need them.
- The heartbeat strip only covers polls made while OpenDeck is running, and resets on restart.
- The API key is stored in plain text in OpenDeck's settings.

## Development
```bash
npm test          # integration test with a mock Kuma and mock host
npm run build     # creates dist/dev.nerdytech.uptimekuma.sdPlugin.zip
npm run icons     # regenerates icons (needs Python + Pillow)
```

Releasing: update the version in `manifest.json` and `package.json`, then push a tag such as `v0.1.0`. The release workflow runs the tests and attaches the zip.

## OpenAction marketplace
To list this in the OpenAction plugin catalogue, add the `openaction` topic to the repository and follow the submission steps in the `OpenActionAPI/plugins` repo.

## License
MIT
