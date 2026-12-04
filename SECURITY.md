# Security

Please report vulnerabilities privately through [GitHub's advisory form](https://github.com/man15h/holm/security/advisories/new), not in a public issue. We'll reply within a few days.

## How Holm handles your users

- **Sign-in** is delegated to your OIDC provider. Holm never sees the password for it. Sessions are HMAC-signed cookies that expire after 30 days, signed with a key derived from Holm's master key (`HOLM_SECRET_KEY`, or the key file next to the database). Groups are read at sign-in and kept in the session.
- **App visibility.** An app with `groups:` is sent only to users in one of those groups; the server filters the list before the page is built.
- **Service-widget credentials** (Immich, Paperless, Jellyfin, …) are configured by an admin and encrypted at rest with AES-256-GCM. Set `HOLM_SECRET_KEY` in production; otherwise the key is generated next to the database (the directory of `DATABASE_PATH`), so it lives on the same volume.
- **The person running Holm can read the widget tokens configured by an admin.** Only attach widgets for apps that person already runs, and use scoped, revocable tokens where the app has them.
- **Service-widget URLs** are entered only by an admin in Configure → Integrations, so a non-admin cannot point Holm at another host. Holm checks the scheme and fetches them from the server; an admin can reach any http(s) host the server can reach, including hosts inside your network.
- **Only metrics leave the server.** Admin responses redact secret fields. The public metrics endpoint returns selected labels and values, filters apps the current user cannot see, and keeps upstream error text in the server log and admin test response.
- **Pages** are sent with a Content-Security-Policy, `X-Frame-Options: DENY` (unless `security.frame_ancestors` names pages allowed to frame Holm), `nosniff` and a Referrer-Policy.
- **Links** from search results are opened only if they are `http:` or `https:`.
- **Failing closed.** Holm refuses to start on a missing or invalid config, an unset `${VAR}`, or a malformed `HOLM_SECRET_KEY`, rather than running with sign-in off or a key nobody chose.
- **`auth.enabled: false`** makes every visitor the same user, with no groups. Use it only for a local demo.
