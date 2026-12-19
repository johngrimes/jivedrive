# JiveDrive

JiveDrive is a small file browser for
[OVHcloud Object Storage](https://www.ovhcloud.com/en/public-cloud/object-storage/).
Each user is scoped to an admin-configured bucket and prefix, and can browse
and create folders, download, upload one or more files at a time (with
overwrite confirmation), move files between folders, generate short share
links, and delete files. Admins create users and manage accounts.
Users sign in with an OpenID Connect provider,
[Signet](https://github.com/aehrc/signet) - JiveDrive
holds no passwords or passkeys of its own.

- SPA + REST API in one container (React + Vite frontend, Hono backend, bun).
- SQLite database (users, sessions, share links, search index) on a
  Kubernetes PVC; object storage over the S3 API.
- Deployable on Kubernetes via the Helm chart in
  [`deploy/helm/jivedrive/`](deploy/helm/jivedrive/).
- Persistent user-to-user folder sharing: full read/write access to a
  folder, mounts labelled with the sharer, revocable at any time.
- Short share links: an anonymous `<origin>/s/<12-character token>` link
  to a single file, valid for 1 hour to 30 days, stored only until expiry.
- Moving files: a file can be moved to another existing folder of the same
  space (its own space, or within a shared folder) from the listing or a
  search result. A name clash at the destination is refused, never
  overwritten. The move is a server-side copy then delete; the file's
  short share links keep working and its search entry follows it.
- Full-text search: one search box finds folders by name and files by name
  and by content (plain text, PDF, DOCX) across the user's space and every
  folder shared with them, kept fresh by a background index scan.
- Uncluttered rows: each listing and search row keeps its actions (file
  Download/Share/Move/Delete, own-folder Share) behind a single "⋯" menu,
  and clicking a file's name in the listing downloads it. Each file row in
  the listing shows the file's size in 1024-based units (e.g. "812 KB",
  "1.2 MB") beside the menu, at every screen width.
- Sync with rclone (optional): from Settings, every user can issue
  labelled S3 keys scoped to their own bucket and prefix and copy a ready
  `rclone.conf`, to sync their drive to a computer with `rclone sync` or
  `rclone bisync`. See [Sync with rclone](#sync-with-rclone).
- MCP server for AI assistants: Claude (claude.ai, Claude Desktop) and
  other MCP clients can connect to `<origin>/mcp` as a custom connector,
  with access tokens from the same OpenID provider. The assistant
  can list, search and read files, create folders, write files of any type, move
  files and create short share links - never delete files. Assistants that
  can make HTTP requests can also transfer files of any size (uploads up to
  5 GiB) through temporary storage URLs. See
  [MCP server](#mcp-server-ai-assistants).

## Local development

### Prerequisites

- [bun](https://bun.sh) 1.3.x
- Node.js 20+ (for Playwright's browser downloads)
- An OVHcloud Object Storage bucket with S3 credentials, or the built-in mock
  S3 (see below)

### Install and run

```bash
bun install
overmind start
```

[overmind](https://github.com/DarthSim/overmind) launches the processes listed
in the `Procfile`: the backend on `http://localhost:3000` and the Vite dev
server on `http://localhost:5173`. The Vite server proxies `/api`, `/auth`,
`/healthcheck`, `/s`, `/mcp` and `/.well-known` to the backend (see
`frontend/vite.config.ts`), so browse to
`http://localhost:5173`. Use `overmind start web` or `overmind start api` to
run a single process, and `overmind open` to open the web process in your
browser.

The backend requires S3 credentials and an OpenID provider client even in
development. Create `backend/.env` (gitignored; bun loads it automatically):

```bash
# backend/.env
JIVEDRIVE_S3_ENDPOINT=https://s3.gra.io.cloud.ovh.net
JIVEDRIVE_S3_REGION=gra
JIVEDRIVE_S3_ACCESS_KEY_ID=your-access-key
JIVEDRIVE_S3_SECRET_ACCESS_KEY=your-secret-key
JIVEDRIVE_OIDC_ISSUER=https://auth.example.com/t/acme/e/drive
JIVEDRIVE_OIDC_CLIENT_ID=jivedrive-dev
JIVEDRIVE_OIDC_CLIENT_SECRET=your-client-secret
JIVEDRIVE_OIDC_REDIRECT_URI=http://localhost:5173/auth/oidc/callback
JIVEDRIVE_MCP_RESOURCE=http://localhost:5173/mcp
```

Optionally provision a bootstrap admin on first start:

```bash
JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME=admin
JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET=jivedrive-prod
JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX=users/admin/
```

### Demo without OVHcloud credentials

The e2e server (`backend/src/e2eServer.ts`) serves the built SPA on port 5173
with an in-memory database and an in-memory mock S3 store, seeded with users
(`alice`, `admin`, ...) and files, and runs a stub OpenID provider on port
5297 in place of Signet. It is what the Playwright suite runs against:

```bash
bun run --cwd frontend build
bun run backend/src/e2eServer.ts
```

Then open `http://localhost:5173` and choose "Sign in with <provider>"
(see [Sign-in](#sign-in) for where the name comes from).
The stub provider's form signs in as any username you type; seeded users
such as `alice` or `admin` get a JiveDrive session, and other names are
refused.

## Configuration

All configuration is via `JIVEDRIVE_*` environment variables, parsed and
validated by `backend/src/config.ts`. Required variables cause a startup
error listing every problem when missing or invalid.

| Variable                                 | Default            | Required          | Description                                                                     |
| ---------------------------------------- | ------------------ | ----------------- | ------------------------------------------------------------------------------- |
| `JIVEDRIVE_PORT`                         | `3000`             | no                | HTTP port the server listens on                                                 |
| `JIVEDRIVE_DB_PATH`                      | `jivedrive.db`     | no                | SQLite database file path                                                       |
| `JIVEDRIVE_MIGRATIONS_DIR`               | `<cwd>/migrations` | no                | Directory of SQL migration files, applied at startup                            |
| `JIVEDRIVE_SESSION_TTL_DAYS`             | `30`               | no                | Session lifetime in days                                                        |
| `JIVEDRIVE_S3_ENDPOINT`                  | -                  | yes               | OVHcloud Object Storage S3 endpoint URL, e.g. `https://s3.gra.io.cloud.ovh.net` |
| `JIVEDRIVE_S3_REGION`                    | `gra`              | no                | OVHcloud region                                                                 |
| `JIVEDRIVE_S3_ACCESS_KEY_ID`             | -                  | yes               | S3 access key id (secret)                                                       |
| `JIVEDRIVE_S3_SECRET_ACCESS_KEY`         | -                  | yes               | S3 secret access key (secret)                                                   |
| `JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME`     | unset              | no                | Provision this username as the bootstrap admin at first start                   |
| `JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET`       | unset              | when username set | Bucket for the bootstrap admin                                                  |
| `JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX`       | unset              | no                | Prefix for the bootstrap admin (normalised to end with `/`)                     |
| `JIVEDRIVE_BOOTSTRAP_ADMIN_IS_ADMIN`     | `true`             | no                | Whether the bootstrap account is an admin                                       |
| `JIVEDRIVE_OIDC_ISSUER`                  | -                  | yes               | OpenID provider issuer URL (https in production)                                |
| `JIVEDRIVE_OIDC_CLIENT_ID`               | -                  | yes               | This app's client ID at the provider                                            |
| `JIVEDRIVE_OIDC_CLIENT_SECRET`           | -                  | yes               | This app's client secret (secret)                                               |
| `JIVEDRIVE_OIDC_REDIRECT_URI`            | -                  | yes               | `<origin>/auth/oidc/callback`; its origin is the app's public origin            |
| `JIVEDRIVE_MCP_RESOURCE`                 | -                  | yes               | `<origin>/mcp`, the audience of access tokens for the MCP endpoint              |
| `JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS` | `3600`             | no                | Seconds between background search-index scans of each user's space              |
| `JIVEDRIVE_SEARCH_INDEX_MAX_BYTES`       | `10485760`         | no                | Maximum object size (bytes) eligible for search content extraction (10 MiB)     |
| `JIVEDRIVE_OVH_ENDPOINT`                 | unset              | for rclone sync   | OVHcloud API: `ovh-eu`, `ovh-ca`, `ovh-us` or an http(s) base URL               |
| `JIVEDRIVE_OVH_PROJECT_ID`               | unset              | for rclone sync   | Public Cloud project owning the Object Storage users                            |
| `JIVEDRIVE_OVH_APPLICATION_KEY`          | unset              | for rclone sync   | OVHcloud API application key (secret)                                           |
| `JIVEDRIVE_OVH_APPLICATION_SECRET`       | unset              | for rclone sync   | OVHcloud API application secret (secret)                                        |
| `JIVEDRIVE_OVH_CONSUMER_KEY`             | unset              | for rclone sync   | OVHcloud API consumer key (secret)                                              |

The `JIVEDRIVE_OVH_*` variables are optional and all-or-nothing (empty
counts as unset): with all five unset rclone sync is disabled; if any is
set, all five must be, or startup fails listing the missing ones.

## Sign-in

JiveDrive signs users in with OpenID Connect: the authorization code flow
with PKCE (S256), `state` and `nonce`, as a confidential client. In
production the provider is Signet's `drive` endpoint
(`https://auth.grimes.id.au/t/gp/e/drive`), where JiveDrive is the
registered client `jivedrive` with redirect URI
`https://drive.grimes.id.au/auth/oidc/callback` and scopes
`openid profile email`.

- The sign-in page names the provider using the `display_name` in its
  discovery document (OpenID Federation 1.0 section 5.2.2, registered in
  the IANA OAuth Authorization Server Metadata registry), served to the
  page by `GET /auth/provider` as `{ "name": "..." }`. The name is trimmed
  and ignored unless it is a non-empty string of at most 100 characters
  with no control characters. When the provider publishes no usable name,
  or cannot be reached, the response is `{ "name": null }` and the page
  uses generic wording ("Sign in", "Use your account to access your
  files").
- "Sign in with <provider>" (or "Sign in") goes to `/auth/oidc/login`,
  which keeps a short-lived, single-use login state on the server (bound
  to the browser by a cookie) and redirects to the provider.
- `/auth/oidc/callback` checks the state, exchanges the code with the
  client secret, verifies the ID token against the provider's JWKS
  (signature, issuer, audience, nonce, expiry), and starts the usual
  JiveDrive session cookie. Any failure comes back to the sign-in page with
  a visible error.
- Signing out ends the JiveDrive session and, when the provider advertises
  an `end_session_endpoint`, continues there.

JiveDrive never creates accounts on sign-in. An admin creates each user
with their bucket and prefix (Admin users page), and the user's first
sign-in links their provider account (`sub`) to the JiveDrive user with the
same username (`preferred_username`). After that the link alone identifies
them. A sign-in with no matching user, or whose username is already linked
to a different provider account, is refused with "There is no JiveDrive
account for this sign-in". An admin's **Reset sign-in** action removes the
link (and ends the user's sessions), so their next sign-in links again.

The provider's discovery document is loaded on first use and cached; its
signing keys are cached too and refetched when a token names an unknown
key.

## Search

The Files page has a search box that replaces the folder listing with a
flat result list. Folder and file names are matched case-insensitively by
substring across the user's entire space (a folder matches on its own
name, not on its parent folders); content is matched against extracted
text from plain text, PDF, and DOCX files. Folder matches rank first, then
filename matches, then content matches; content matches show a snippet
with the matching text, and the list is capped at 50 results. Clicking a
folder result opens that folder, and own-space folder results can be
shared from the list. Queries shorter than three characters fall back to
name-only matching.

Search covers every folder shared with the user in the same query; results
from a shared mount are labelled with the sharer's username, and revoking
a share removes its results immediately. Files above
`JIVEDRIVE_SEARCH_INDEX_MAX_BYTES` and files whose text cannot be
extracted (corrupt or password-protected documents, other formats) remain
findable by name only.

The search index is a trigram FTS5 table in the existing SQLite database,
plus a folder table, kept fresh by a background scan of each user's space
every `JIVEDRIVE_SEARCH_SCAN_INTERVAL_SECONDS`: new objects are indexed,
objects whose ETag or size changed are re-extracted, and rows for deleted
objects are removed. The same scan records every folder in the space —
each object's parent folders and any empty-folder placeholder objects — so
empty folders are searchable too. Unchanged objects are never
re-downloaded, so scans of stable spaces are cheap. An admin can force an
immediate reconciliation for any user from the Admin users page ("Rebuild
search index"), which reports how many objects were indexed, re-extracted,
and removed.

## Sync with rclone

When the `JIVEDRIVE_OVH_*` variables are set, the Settings page (the gear
in the header, shown to every signed-in user) has a "Sync with rclone"
section. A user creates a labelled key (up to 10, read-write, never
expiring) and is shown, once, a copyable `rclone.conf` block, the example
commands `rclone sync jivedrive: ~/JiveDrive` and, for two-way sync (the
local folder must exist first, or bisync fails with "directory not
found"):

```sh
mkdir -p ~/JiveDrive
rclone bisync jivedrive: ~/JiveDrive --resync  # first run only
```

plus the raw values. JiveDrive never stores the secret; each key can be
revoked on its own. A new key can take up to about a minute to start
working. When the feature is not configured the page says so.

How it works: for every key the server creates a dedicated OVHcloud Object
Storage user (role `objectstore_operator`, description
`jivedrive:<username>`) through the OVHcloud API, attaches a policy that
allows listing, reading, writing and deleting only under the user's own
prefix (and denies listing buckets), then mints the S3 key for it. There
is one OVHcloud user per key, so admins will see several
`jivedrive:<username>` users in the OVHcloud console for a user with
several keys. Revoking a key replaces its user's policy with deny-all,
then deletes the key and the OVHcloud user; the key stops working within
a few minutes (OVHcloud caches credentials, so deleting a key alone does
not stop it promptly). When an admin removes a JiveDrive user, all of
their keys are revoked this way first; if that fails, the JiveDrive user
is kept so the admin can retry. A user whose prefix contains `*` or `?`
cannot be given sync keys.

Limitations: folders shared with the user are not included; changes made
through rclone appear in search after the next background scan; moving or
deleting files through rclone breaks existing share links to them.

### Creating the OVHcloud API token

1. Create an application at `https://ca.api.ovh.com/createApp/` (or the
   `eu`/`us` equivalent matching `JIVEDRIVE_OVH_ENDPOINT`) to get the
   application key and secret.
2. Request a consumer key restricted to the project's Object Storage users,
   with unlimited validity, via the API:

   ```sh
   curl -X POST https://ca.api.ovh.com/1.0/auth/credential \
     -H "X-Ovh-Application: <application key>" \
     -H "Content-Type: application/json" \
     -d '{"accessRules": [
       {"method": "GET", "path": "/cloud/project/<project id>/user"},
       {"method": "POST", "path": "/cloud/project/<project id>/user"},
       {"method": "DELETE", "path": "/cloud/project/<project id>/user"},
       {"method": "GET", "path": "/cloud/project/<project id>/user/*"},
       {"method": "POST", "path": "/cloud/project/<project id>/user/*"},
       {"method": "DELETE", "path": "/cloud/project/<project id>/user/*"}
     ]}'
   ```

   The response holds the `consumerKey` and a `validationUrl`: open the
   URL, sign in to the OVHcloud account, and choose an unlimited validity.
   Avoid the `createToken` web form: it mangled the `*` in the access-rule
   paths when this was set up.

3. Set `JIVEDRIVE_OVH_APPLICATION_KEY`, `JIVEDRIVE_OVH_APPLICATION_SECRET`
   and `JIVEDRIVE_OVH_CONSUMER_KEY` (secrets), plus `JIVEDRIVE_OVH_ENDPOINT`
   and `JIVEDRIVE_OVH_PROJECT_ID`.

## MCP server (AI assistants)

JiveDrive is a remote [Model Context Protocol](https://modelcontextprotocol.io)
server at `<origin>/mcp` (e.g. `https://drive.example.com/mcp`),
so an AI assistant can work with a user's drive on their behalf.

### Connecting an MCP client

JiveDrive is an OAuth protected resource: it does not issue tokens itself.
MCP clients get access tokens from the same OpenID provider (Signet), which
has dynamic client registration turned off, so each MCP client needs a
client ID and secret from the Signet admin first. Signet has `claude` (for
claude.ai, redirect `https://claude.ai/api/mcp/auth_callback`) and
`hermes` registered.

In Claude (claude.ai or Claude Desktop), open Settings → Connectors → Add
custom connector, enter your `<origin>/mcp` URL, and under advanced
settings enter the client ID and secret. Claude then sends you to Signet to
sign in. Other MCP clients that support the MCP authorization spec connect
the same way: they discover Signet from JiveDrive's protected resource
metadata and request the `drive` scope.

You must have signed in to the JiveDrive web app at least once, so that
your Signet account is linked to your JiveDrive user. Until then `/mcp`
answers `403` asking you to do so. Connections are managed at Signet, not
in JiveDrive: revoke a client's tokens there.

### Tools

| Tool                | What it does                                                                                                                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_spaces`       | Lists the user's own drive (`own`) and each folder shared with them (`shared:<id>`)                                                                                                                                                                   |
| `list_folder`       | Lists a folder's subfolders and files, 1000 entries per page                                                                                                                                                                                          |
| `search`            | The same search as the Files page (names and content, own drive and shared folders, 50 results)                                                                                                                                                       |
| `read_file`         | Text files as text, PDF/DOCX as extracted text, images as images; text is paged 100,000 characters at a time                                                                                                                                          |
| `create_folder`     | Creates a folder inside an existing folder                                                                                                                                                                                                            |
| `write_file`        | Writes a file (up to 10 MiB) into an existing folder: text as-is or any binary type as base64 (`encoding: "base64"`), with the Content-Type guessed from the extension unless `contentType` is given; replaces an existing file only with `overwrite` |
| `move_file`         | Moves a file to another existing folder of the same space, refusing name clashes (share links and search follow it)                                                                                                                                   |
| `create_share_link` | Creates a short share link to an existing file (`1h`, `24h`, `7d` or `30d`, default `7d`); the same file and lifetime return the same link                                                                                                            |
| `get_download_url`  | Returns a 1-hour presigned storage URL, the size and a ready `curl` command for downloading an existing file of any size                                                                                                                              |
| `get_upload_url`    | Returns a 1-hour presigned storage URL, the headers to send and a ready `curl` command for uploading a file (up to 5 GiB) into an existing folder; refuses an existing file unless `overwrite` is set                                                 |

Every tool is limited to the user's own bucket and prefix and the folders
shared with them, exactly like the web app. There is no tool to delete
files. Share links created by the assistant are the same anonymous
`<origin>/s/<token>` links as the web app's Share action: owned by the
user, working for anyone until they expire, and never revocable early.
`read_file` refuses files larger than `JIVEDRIVE_SEARCH_INDEX_MAX_BYTES`
and binary formats other than images. Files written by the assistant
appear in search after the next background index scan, like uploads.

`read_file` and `write_file` carry file content through the conversation,
so they suit small files only. For anything larger the assistant calls
`get_download_url` or `get_upload_url` and transfers the bytes itself with
an HTTP client such as `curl`, straight to or from object storage. This
needs an assistant with a shell or network access (e.g. Claude Code); a
chat-only client cannot use the URLs. The upload URL has the file's
Content-Type and, unless `overwrite` is set, `If-None-Match: *` signed in:
a PUT without exactly those headers is refused, and a file that appears at
the same path before the upload is sent is never replaced (HTTP 412).
Uploads are a single PUT, so files over 5 GiB are refused by storage.

### How it works

The endpoint speaks the stateless Streamable HTTP transport: JSON-RPC 2.0
over `POST /mcp` with JSON responses (no SSE streams or sessions).
`initialize` reports the app icons in `serverInfo.icons` (the MCP
2025-11-25 field, sent to every client): `<origin>/icon-512.png`,
`<origin>/icon-192.png` and `<origin>/favicon.svg`. Claude does not use
these for custom connectors yet; it shows a favicon looked up by domain.

Authorization follows the MCP authorization spec, with JiveDrive as the
resource server:

- `/.well-known/oauth-protected-resource` and
  `/.well-known/oauth-protected-resource/mcp` (RFC 9728) name
  `JIVEDRIVE_MCP_RESOURCE` as the resource, the provider's issuer as the
  only authorization server, `drive` as the scope and the `Authorization`
  header as the only way to send a token.
- A request without a valid token gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="<metadata URL>"` (plus
  `error="invalid_token"` when a token was sent). A token without the
  `drive` scope gets `403` with `error="insufficient_scope"`.
- Access tokens are JWTs, verified against the provider's JWKS: an
  asymmetric signature, `iss` = the issuer, `aud` = the MCP resource, and
  `exp`/`nbf` with 60 seconds of clock skew. Their `sub` is mapped to the
  user linked at web sign-in. Tokens are never stored.

Behind your own Ingress, route `/mcp` and `/.well-known/*` to the Service
along with everything else.

## Deployment

The app deploys to Kubernetes as a single replica (SQLite-backed) via the
Helm chart in `deploy/helm/jivedrive/`. The chart creates a Deployment
(`Recreate` strategy), a Service, an optional PVC for the database, a
ConfigMap for non-secret configuration, and a Secret for S3 credentials and
the OpenID Connect client secret. It
creates no Ingress by default; enable `jivedrive.ingress` or expose the
Service with your own Ingress at the origin of
`JIVEDRIVE_OIDC_REDIRECT_URI`.

### Bucket setup (once per bucket)

Uploads PUT files directly from the browser to the OVHcloud S3 endpoint
(FR-008), so the bucket needs a CORS policy allowing the app origin.
Without it, production uploads fail with a browser CORS error and no server
log. In the OVHcloud console, set the bucket CORS policy to:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<CORSConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <CORSRule>
    <AllowedOrigin>https://drive.example.com</AllowedOrigin>
    <AllowedMethod>GET</AllowedMethod>
    <AllowedMethod>PUT</AllowedMethod>
    <AllowedHeader>Content-Type</AllowedHeader>
    <ExposeHeader>ETag</ExposeHeader>
    <MaxAgeSeconds>3000</MaxAgeSeconds>
  </CORSRule>
</CORSConfiguration>
```

Use your own app origin in place of `https://drive.example.com`, and
`http://localhost:5173` in development. (The e2e mock S3
server applies an equivalent policy itself.)

### 1. Build and push the image

On push to `main`, the CI workflow
([`.github/workflows/quality-and-deploy.yml`](.github/workflows/quality-and-deploy.yml))
builds the image and publishes `ghcr.io/johngrimes/jivedrive:sha-<commit>`
plus `:latest`, then deploys the chart to the k3s cluster. To publish
manually (e.g. before CI is set up):

```bash
docker build -f docker/Dockerfile -t ghcr.io/johngrimes/jivedrive:0.1.0 .
docker push ghcr.io/johngrimes/jivedrive:0.1.0
```

### 2. Install the chart

```bash
helm install jivedrive deploy/helm/jivedrive \
  --namespace jivedrive --create-namespace \
  --set jivedrive.persistence.enabled=true \
  --set jivedrive.config.JIVEDRIVE_S3_ENDPOINT="https://s3.gra.io.cloud.ovh.net" \
  --set jivedrive.config.JIVEDRIVE_S3_REGION="gra" \
  --set jivedrive.config.JIVEDRIVE_OIDC_ISSUER="https://auth.example.com/t/acme/e/drive" \
  --set jivedrive.config.JIVEDRIVE_OIDC_CLIENT_ID="jivedrive" \
  --set jivedrive.config.JIVEDRIVE_OIDC_REDIRECT_URI="https://drive.example.com/auth/oidc/callback" \
  --set jivedrive.config.JIVEDRIVE_MCP_RESOURCE="https://drive.example.com/mcp" \
  --set jivedrive.secretConfig.JIVEDRIVE_OIDC_CLIENT_SECRET="<client secret>" \
  --set jivedrive.secretConfig.JIVEDRIVE_S3_ACCESS_KEY_ID="<access key>" \
  --set jivedrive.secretConfig.JIVEDRIVE_S3_SECRET_ACCESS_KEY="<secret key>"
```

For more than the defaults (bootstrap admin, custom image, resources), use a
values file; see the [chart README](deploy/helm/jivedrive/README.md) for the
complete configuration reference and examples.

### 3. First sign-in

Configure a bootstrap admin whose username matches your provider username,
open your configured origin and choose "Sign in with <provider>". The
first sign-in links your provider account; from then on, create other
users on the Admin users page and have them sign in the same way.

## Testing

```bash
bun run test          # backend + frontend unit and integration tests
bun run test:e2e      # Playwright end-to-end suite (mock S3, seeded DB)
bun run lint          # ESLint
bun run typecheck     # tsc on backend and frontend
bun run format:check  # Prettier
```

The e2e suite builds the SPA and runs it against `backend/src/e2eServer.ts`
with a stub OpenID provider standing in for Signet, so no real provider or
OVHcloud credentials are needed. The scripts in `scripts/` verify individual
API flows with curl against the same server. Quickstart scenario validation
results are recorded in [`docs/quickstart-validation.md`](docs/quickstart-validation.md).

## Repository layout

```text
backend/     Hono API, SQLite data layer, OIDC sign-in, S3 wrapper, migrations
frontend/    React + Vite SPA (static assets, icons and manifest in public/)
e2e/         Playwright end-to-end tests
docker/      Multi-stage Dockerfile
deploy/      Helm chart
docs/        Validation and operations documentation
scripts/     curl-based verification scripts and the icon generator
```

The favicon and app icons are generated from `frontend/public/favicon.svg`:
after changing the SVG, run `bun run icons` to re-render the PNG and ICO
files with Playwright's Chromium, and commit the results.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security vulnerabilities
privately, as described in [SECURITY.md](SECURITY.md).

## License

Copyright © 2026, John Grimes.

Licensed under the [Apache License, Version 2.0](LICENSE).
