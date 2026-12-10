# Local assets

Drop team logos, player photos and webcam stills here and list them in
`manifest.json` (copy `manifest.example.json` to start). The server serves this
directory at `/assets`.

```json
{
  "teams": {
    "a": { "logo": "logos/team-a.png" },
    "FUT ESPORTS": { "logo": "logos/fut.png" }
  },
  "players": {
    "76561198000000001": {
      "photo": "players/example.png",
      "cam": "cams/example.jpg"
    }
  }
}
```

- Team keys match the sticky team id (`a`/`b`), the team name or the short name,
  case-insensitively.
- Player keys are SteamID64 values.
- Values are paths relative to this directory (`players/x.png` becomes
  `/assets/players/x.png`) or absolute `http(s)`/`data:` URLs.
- Precedence: control-plane overrides > this manifest > Steam avatar cache > GSI.

Reload without restarting the server: **Reload manifest** in the control room,
or `POST /api/assets/reload`. The live manifest and media are gitignored; only
this README and the example manifest are committed.
