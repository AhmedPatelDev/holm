# Service widgets

Service widgets put a few live numbers on an Apps or Services card: Immich's
photo count, the download queue in SABnzbd, the next calendar event, and so on.
They are configured once by an admin, not by each user.

Holm talks to each upstream API from the server. Credentials are encrypted at
rest and are never sent to the browser; the page receives only the selected
metric labels and values.

## Supported widgets

| Widget | Metrics |
| --- | --- |
| Immich | Users, photos, videos, storage |
| Paperless-ngx | Inbox, documents |
| Mealie | Recipes, users, categories, tags |
| Calendar (ICS) | Next event, today, next 7 days |
| Homebox | Items, locations, labels, users, warranty, value |
| Radarr | Wanted, missing, queued, movies |
| Sonarr | Wanted, queued, series |
| Prowlarr | Grabs, queries, failed grabs, failed queries |
| Bazarr | Missing episodes, missing movies |
| Tdarr | Queue, processed, errored, saved |
| SABnzbd | Rate, queue, time left |
| qBittorrent | Leech, down, seed, up, complete |
| Gluetun | Public IP, region, country, forwarded port |
| TrueNAS | Load, uptime, alerts, pools |
| Pi-hole | Queries, blocked, blocked %, gravity |
| Uptime Kuma | Up, down, uptime, incident |
| Portainer | Running, stopped, total; Kubernetes counts |
| Caddy | Upstreams, requests, failures |
| Backrest | Plans, latest success/failure, 30-day totals, bytes added |
| Jellyfin | Movies, series, episodes, songs, albums, playing |
| Jellyseerr / Seerr | Pending, approved, processing, available, completed, issues |
| Audiobookshelf | Podcasts, podcast time, books, book time |
| BookOrbit | Books, authors, series, storage, reading, finished |
| Home Assistant | People home, lights on, switches on, custom states/templates |

Widgets appear only for Apps on the public portal. Admins see widgets on
Services too.

## Add a widget

1. Sign in as an admin and open **Configure → Integrations**.
2. Pick an app or service, then the widget type. The type is preselected when
   the app ID matches one (for example `immich`).
3. Enter the upstream URL **as Holm sees it from the server**, plus the
   credentials the widget asks for. A URL such as `http://immich:2283` is
   correct when Holm runs in the same Docker network; `localhost` is not.
4. Choose the fields to show on the card. Long cards show more of them:
   Compact Module 1, Medium 3, Wide 4, Small 1.
5. Use **Test connection** before saving. Errors are shown in the form without
   including credentials or query-string API keys.
6. **Save widget**. The card refreshes within a minute.

A widget can be edited (including replacing a saved secret) or removed from the
same panel. Removing a widget deletes its stored credentials.

## Credentials and privacy

- Configs are encrypted with AES-256-GCM. Set `HOLM_SECRET_KEY` in production
  (32 bytes, hex or base64: `openssl rand -hex 32`). Without it, Holm generates
  `.holm-key` next to the SQLite database, so anyone with a copy of the data
  directory also has the key.
- The master key also signs sessions. Changing it signs everyone out and makes
  existing widget credentials unreadable, so they must be entered again.
- Admin responses redact secrets with a fixed sentinel. Saving a form with the
  sentinel keeps the stored value.
- `GET /api/service-widgets` returns metric labels and values only. Upstream
  errors stay in the server log and the admin test response.
- The public endpoint includes only apps the current user can see. It uses a
  30-second cache for successful results and a 15-second cache for failures;
  saving or removing a widget invalidates its cache immediately.

The widget configuration is stored in the database, so
`database.enabled: false` disables service widgets. There is no `integrations:`
section in `config.yml`; the admin panel is the only place to configure them.

## API

Admin routes require an admin session:

- `GET /api/admin/service-widgets` — apps, widget types, and redacted configs.
- `PUT /api/admin/service-widgets/<appId>` — attach or update a widget.
- `DELETE /api/admin/service-widgets/<appId>` — remove it.
- `POST /api/admin/service-widgets/test` — test a form before saving.

The browser polls the public route:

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
3. Add a short entry to the supported table above.
4. Add a test for response parsing and any auth header logic.

No config file entry or adapter registry is needed; the admin panel reads the
definitions directly.
