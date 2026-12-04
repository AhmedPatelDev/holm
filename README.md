# Holm (unofficial fork)

> **This is an unofficial fork of [Holm](https://github.com/man15h/holm), not the original project.**
>
> The application source currently tracks upstream. This fork publishes its own container image for personal deployments. For installation, configuration, releases and support, use the original project; service-widget documentation lives in this repository.

## Fork changes

- Publishes `ghcr.io/ahmedpateldev/holm` from `main`.
- Uses the fork image in [`docker-compose.yml`](docker-compose.yml).
- Replaces upstream's release workflow with a simple image publisher.
- Uses cross-platform npm scripts, so `npm run build` works on Windows too.
- Adds a dashboard with personal **Bookmarks**, a **Portal** of apps, and an extensible admin-only **Dashboard** whose first widget is host telemetry. Portal splits into admin-only **Apps** and **Services** subtabs: both share group filtering, category grouping, card sizing, edit-mode reordering and unified search, while Services holds items marked `service: true` and is never exposed to non-admins.
- App items accept optional `service` (boolean, default false) and `description` (string). Configured descriptions render under the card title on Portal Apps and Services, clamped to keep rows aligned, and fall back to the app's host when omitted.
- Bookmarks support add/edit/delete, reordering, categories and card sizes, stored per user in SQLite with automatic favicons.
- Card density (compact/medium/wide) is configurable globally in Configure and per item.
- The dashboard runs wide by default (Layout width: Standard, Wide or Full in Configure → Appearance) with the clock, unified search and weather on one top row.
- Edit mode has an accent-coloured **Done** button and exits with `Esc`. "Open apps in new tab" lives under Configure → General and defaults to off for new users.
- A **General** tab in Configure holds behaviour settings: the default landing tab (Bookmarks, Portal, Dashboard for admins, or Last Active — Last Active keeps the old behaviour and is the default) and Open apps in new tab. Dashboard widgets come from a registry in `src/lib/dashboard/widgets/registry.js`; each entry declares its title, description, default width, default enabled state and component. Per-admin order, visibility and width are stored with the rest of their SQLite preferences, and **Edit widgets** on the Dashboard arranges them in place. The first widget is the **System Telemetry** strip, keeping its **Percentages & Bars** / **Sparklines & Values** display choices from Configure → Integrations.
- An admin-only **Config** tab in Configure for editing `config.yml` from the browser. Users whose OIDC groups include `admins` get a visual app manager (search, add/edit/delete, reorder, icons, groups, tags, Portal/Service) and a raw YAML editor with live validation and line-numbered errors. Saves are validated, backed up to the data volume as `config.yml.bak`, written straight over the file, and reloaded without a restart. Every read and write is checked server-side; everyone else gets `403` from `/api/admin/config`.
- A per-user **Search engine** under Configure → General with presets for Google, DuckDuckGo, Brave Search, Startpage, Kagi and a custom SearXNG-compatible URL. Unset falls back to the server's `search:` entry in `config.yml`; the top bar's icon, placeholder and web submission all follow the chosen engine.
- Adds five built-in dark themes — Obsidian, Amethyst, OLED Velvet, Tokyo Night and Emerald Noir — alongside Dynamic, Dark and Light, each persisted per user.
- Optional particle background (Constellation, Floating Dust, Starfield) powered by tsParticles, tinted from the active theme and persisted per user. An **Interactive** switch lets particles follow the pointer (grab, bubble or repulse) and react to clicks without blocking the dashboard.
- A Text size slider in Configure → Appearance (85–130%) scales every rem-based size, persisted per user.
- Native select menus (bookmark Card size and the search engine) follow the active theme instead of the OS light palette.
- Admin-managed **service widgets** for 24 allowlisted upstream apps: add a standalone widget in Configure → Integrations, give it an optional display label, set its server-side URL, credentials and visible metrics, test the connection, and edit, enable/disable or remove it later. Enabled widgets appear as live tiles on the Dashboard tab and can be dragged, reordered and resized with the other Dashboard widgets. Credentials are encrypted at rest and never reach the browser; the Dashboard polls only the selected metric values. See [docs/integrations.md](docs/integrations.md).

## Container image

Images are built for `linux/amd64` and `linux/arm64` and published to GitHub Container Registry:

```text
ghcr.io/ahmedpateldev/holm:latest
ghcr.io/ahmedpateldev/holm:sha-<short-commit>
```

`latest` follows the current `main` branch. The `sha-` tag pins one build. For official, versioned releases, use the upstream image `ghcr.io/man15h/holm:latest`.

## Docker Compose

```yaml
services:
  holm:
    image: ghcr.io/ahmedpateldev/holm:latest
    ports:
      - "3000:3000"
    environment:
      - CONFIG_PATH=/app/config.yml
      - DATABASE_PATH=/app/data/holm.db
      - NODE_ENV=production
      # - HOLM_SECRET_KEY=          # openssl rand -hex 32; encrypts service-widget credentials
      # OIDC secrets:
      # - OIDC_CLIENT_ID=
      # - OIDC_CLIENT_SECRET=
    volumes:
      - ./config.yml:/app/config.yml:ro    # change to :rw to save from Configure → Config
      - holm-data:/app/data
    restart: unless-stopped

volumes:
  holm-data:
```

Copy [`config.minimal.yml`](config.minimal.yml) to `config.yml`, edit the apps, then run:

```bash
docker compose up -d
```

The config mount is read-only by default. To edit `config.yml` from Configure → Config in the browser, change `:ro` to `:rw` and recreate the container; without that the editor opens, explains the file is read-only and disables Save. Saving copies the previous file to `config.yml.bak` in the data volume (beside `holm.db`), overwrites `config.yml` directly, and reloads the server config without a restart. Nothing else is written into `/app`, so the container's root-owned app directory does not need to be writable.

The minimal config has no sign-in: everyone who can reach the port shares one Guest page. Keep it on your own network. For per-person pages, groups and OIDC, use the `auth:` block from upstream's [`config.example.yml`](https://github.com/man15h/holm/blob/main/config.example.yml) and the [configuration docs](https://github.com/man15h/holm/blob/main/docs/configuration.md).

## Upstream

- Source, releases and issues: <https://github.com/man15h/holm>
- Configuration reference: <https://github.com/man15h/holm/blob/main/docs/configuration.md>
- Service widgets: [docs/integrations.md](docs/integrations.md)
- Upstream container image: `ghcr.io/man15h/holm:latest`

## License

[MIT](LICENSE)
