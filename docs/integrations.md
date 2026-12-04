# Service widgets

Service widgets add live metric tiles to the admin **Dashboard** tab: Immich's
photo count, the download queue in SABnzbd, Minecraft player counts, and so on.
They are configured once by an admin in **Configure → Integrations**, not by
each user. Portal Apps and Services stay clean launch tiles.

Holm talks to each upstream API from the server. Credentials are encrypted at
rest and are never sent to the browser; the page receives only the selected
metric labels and values.

## Supported widgets

Only native [Homepage](https://github.com/gethomepage/homepage) widgets on the
allowlist below are implemented. Anything else is intentionally left out.

| Widget | Metrics |
| --- | --- |
| Audiobookshelf | Podcasts, podcast time, books, book time |
| Backrest | Plans, latest success/failure, 30-day totals, bytes added |
| Bazarr | Missing episodes, missing movies |
| BookOrbit | Books, authors, series, storage, reading, finished |
| Caddy | Upstreams, requests, failures |
| Dispatcharr | Channels, active streams |
| ESPHome | Online, offline, not online, unknown, total |
| Gluetun | Public IP, region, country, forwarded port |
| Home Assistant | People home, lights on, switches on, custom states/templates |
| Homebox | Items, locations, labels, users, warranty, value |
| Immich | Users, photos, videos, storage |
| Jellyfin | Movies, series, episodes, songs, albums, playing |
| Mealie | Recipes, users, categories, tags |
| Minecraft | Status, players, version, latency |
| Pi-hole | Queries, blocked, blocked %, gravity |
| Portainer | Running, stopped, total; Kubernetes counts |
| Prowlarr | Grabs, queries, failed grabs, failed queries |
| qBittorrent | Leech, down, seed, up, complete |
| Radarr | Wanted, missing, queued, movies |
| SABnzbd | Rate, queue, time left |
| Jellyseerr / Seerr | Pending, approved, processing, available, completed, issues |
| Sonarr | Wanted, queued, series |
| Tdarr | Queue, processed, errored, saved |
| Uptime Kuma | Up, down, uptime, incident |

## Add a widget

1. Sign in as an admin and open **Configure → Integrations**.
2. Pick an app or service, then the widget type. The type is preselected when
   the app ID matches one (for example `immich`).
3. Enter the upstream URL **as Holm sees it from the server**, plus the
   credentials the widget asks for. A URL such as `http://immich:2283` is
   correct when Holm runs in the same Docker network; `localhost` is not.
4. Choose the fields to show on the Dashboard tile.
5. Use **Test connection** before saving. Errors are shown in the form without
   including credentials or query-string API keys.
6. **Save widget**. Enabled widgets appear automatically on the Dashboard tab.

A widget can be edited (including replacing a saved secret), switched on or off
with **On Dashboard**, or removed from the same panel. Removing a widget
deletes its stored credentials.

## Credentials and privacy

- Configs are encrypted with AES-256-GCM. Set `HOLM_SECRET_KEY` in production
  (32 bytes, hex or base64: `openssl rand -hex 32`). Without it, Holm generates
  `.holm-key` next to the SQLite database, so anyone with a copy of the data
  directory also has the key.
- The master key also signs sessions. Changing it signs everyone out and makes
  existing widget credentials unreadable, so they must be entered again.
- Admin responses redact secrets with a fixed sentinel. Saving a form with the
  sentinel keeps the stored value.
- `GET /api/service-widgets` returns metric labels and values only, and only for
  enabled widgets whose apps the current user can see. Upstream errors stay in
  the server log and the admin test response.
- The public endpoint uses a 30-second cache for successful results and a
  15-second cache for failures; saving, enabling, disabling or removing a
  widget invalidates its cache immediately.
- The Dashboard polls the public endpoint every 60 seconds while it is open.

The widget configuration is stored in the database, so
`database.enabled: false` disables service widgets. There is no `integrations:`
section in `config.yml`; the admin panel is the only place to configure them.

## API

Admin routes require an admin session:

- `GET /api/admin/service-widgets` — apps, widget types, and redacted configs.
- `PUT /api/admin/service-widgets/<appId>` — attach or update a widget.
- `PATCH /api/admin/service-widgets/<appId>` — enable or disable a widget.
- `DELETE /api/admin/service-widgets/<appId>` — remove it.
- `POST /api/admin/service-widgets/test` — test a form before saving.

The Dashboard polls the public route:

```http
GET /api/service-widgets
```

```json
{
  "widgets": {
    "immich": {
      "metrics": [
        { "key": "users", "label": "Users", "value": "3" },
        { "key": "photos", "label": "Photos", "value": "1,234" }
      ]
    }
  }
}
```

## Adding a widget type

Definitions live in `src/lib/server/serviceWidgets/definitions.js`. Each one
declares its form fields, selectable metrics, a `fetch` function that returns
`{ values, labels? }`, and optionally a cheaper `test` function. The fetcher
receives the decrypted config and a server-side `fetch`; it must use the
helpers in `http.js` so requests are timed out and error messages do not leak
query-string credentials.

After adding a definition:

1. Add its id, name, fields and metrics to the object in `definitions.js`.
2. Return display-ready strings for the metrics. Use `formatBytes`,
   `formatRate`, `formatDuration` and `formatNumber` from `format.js`.
3. Add the service to the allowlist in `tests/serviceWidgets.test.js` and a
   short entry to the supported table above.
4. Add a test for response parsing and any auth header logic.

No config file entry or adapter registry is needed; the admin panel reads the
definitions directly.
