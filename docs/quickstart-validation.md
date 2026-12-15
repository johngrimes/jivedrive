# Quickstart validation

Validation of the scenarios in the spec
`001-ovhcloud-file-browser` quickstart (specs are not published)
against a local instance with a mock S3 layer and a seeded database, plus
chart validation for the deployment path. Updated for spec
`005-security-hardening`: first-passkey enrollment is token-gated only
(invite token or bootstrap enrollment token), the admin passkey reset
returns a re-enrollment link and revokes sessions, and the app now ships
security headers, rate limiting and a hardened Helm chart.
Updated for spec `006-folder-sharing`: persistent user-to-user folder
grants (create/list/revoke via `/api/shares`, identity-only user search,
space-scoped `/api/files` operations on `shared:<shareId>`) are exercised
end to end and via curl; see the 006 section at the end of this document.

> **Superseded sign-in scenarios.** JiveDrive now signs in through Signet
> (OpenID Connect) instead of passkeys, and MCP clients use Signet access
> tokens instead of JiveDrive's own OAuth server. Scenarios 1 and 6, the
> invite steps of scenarios 2 and 4, and every mention of passkeys,
> invites, enrolment tokens and the virtual authenticator below record the
> passkey release and no longer describe the app. See
> [Signet sign-in](#signet-sign-in) at the end for the current
> validation.

## Environment and method

- Commit: HEAD of branch `005-security-hardening` (working tree) - see
  `git log`.
- Local instance: the e2e server (`backend/src/e2eServer.ts`) serves the built
  SPA and the API on port 5173 with a file/in-memory SQLite database and an
  in-memory mock S3 store (mock S3 HTTP server on port 5299). Seeded users:
  `alice` (prefix `users/alice/`), `admin`, `frank`, `kate` (no passkey, no
  session), `gina`, a 32-char username; valid and expired invites; a folder
  tree under `users/alice/`.
- Passkey ceremonies run against a CDP virtual authenticator with RP ID
  `localhost` (secure context), matching development configuration.
- The live security-hardening checks (T068) run the e2e server on a scratch
  port with a file-backed database, a bootstrap admin configuration and
  lowered rate limits, exercised with `curl`.
- The chart was validated with `helm lint` and `helm template` (default and
  custom values) plus a `kubectl apply --dry-run=client` schema check and
  `scripts/verify-helm-hardening.sh`; no Kubernetes cluster is available in
  this environment, so nothing was deployed.

All commands below ran green on 2026-08-18. The e2e suite result: 55 passed.
Backend unit tests: 316 passed. Frontend unit tests: 38 passed. (Final
counts from the spec 005 Polish full pass, T067.)

## Scenario 1 - Token-gated first-passkey enrollment (bootstrap and invite)

The username-first bootstrap flow no longer exists: the sign-in page offers
only "Sign in with passkey" and the invite-link registration path, and
`register/options` / `register/verify` accept a secret token - never a
username (spec 005 FR-001/FR-002, US1).

Steps:

1. Deploy with `JIVEDRIVE_BOOTSTRAP_ADMIN_USERNAME=admin`,
   `JIVEDRIVE_BOOTSTRAP_ADMIN_BUCKET` / `JIVEDRIVE_BOOTSTRAP_ADMIN_PREFIX`
   and `JIVEDRIVE_BOOTSTRAP_ADMIN_ENROLLMENT_TOKEN` (>= 16 chars) set.
2. Open `/register?token=<bootstrap enrollment token>` (the Register page
   serves both invite and bootstrap enrollment), complete the passkey
   prompt, land on the file browser for the configured bucket and prefix.
3. New users enroll the same way, via an invite link created by an admin;
   an invite whose username already exists attaches the passkey to that
   account when bucket/prefix/isAdmin match (spec 005 FR-004).

What was validated:

- Username-only `POST /auth/register/options {"username":"john"}` -> 400
  generic error and no options, identically for unknown and existing
  usernames (spec 005 SC-001/SC-002): backend tests in
  `backend/tests/routes-auth.test.ts` (T007/T008) and the live curl check
  in T068.
- Bootstrap enrollment: the correct token returns options carrying the
  admin's username/bucket/prefix; a wrong token returns the same generic
  `invite_not_found` refusal as an unknown invite token (never reveals a
  bootstrap token exists); the token is inert once the account has a
  passkey. Backend tests in `backend/tests/routes-auth.test.ts` (T009) and
  the live curl check in T068.
- Bootstrap admin provisioning from environment configuration is unit-tested
  in `backend/tests/bootstrap.test.ts` (provisions with the configured
  bucket and prefix, creates the account as admin by default, honours a
  non-admin flag, does not duplicate an existing username, allows an empty
  prefix). Run: `bun run test:backend`.
- First-passkey enrollment end-to-end: `e2e/auth.spec.ts` ("a seeded user
  enrolls via an invite link, signs in with a passkey and signs out") - the
  seeded user `alice` has no passkey, so enrollment goes through the seeded
  invite link (`invite-alice`) and attaches her first (discoverable) passkey
  to her existing account (spec 005 attach semantics). The same test then
  signs out and signs back in username-less: one "Sign in with passkey"
  click, zero keystrokes. Run: `bun run test:e2e`.
- The sign-in page renders no username input and no "First time? Use your
  username" fallback: frontend component test plus the responsive e2e
  assertions in `e2e/auth.spec.ts` ("sign-in page is usable at mobile,
  tablet and desktop widths").
- The chart wires the bootstrap variables into the deployment when set:
  `helm template prod deploy/helm/jivedrive -f <values>` rendered
  `JIVEDRIVE_BOOTSTRAP_ADMIN_*` entries in the ConfigMap, and the enrollment
  token is documented as a `secretConfig`-style override in
  `deploy/helm/jivedrive/README.md`.

Not validated here:

- A fresh cluster deployment with the bootstrap variables set. No cluster is
  available. At deploy time:

  ```bash
  helm install jivedrive deploy/helm/jivedrive --namespace jivedrive \
    --create-namespace --values prod-values.yaml
  ```

  with `jivedrive.config.JIVEDRIVE_BOOTSTRAP_ADMIN_*` and
  `jivedrive.secretConfig.JIVEDRIVE_BOOTSTRAP_ADMIN_ENROLLMENT_TOKEN` set in
  `prod-values.yaml` (example in
  [`deploy/helm/jivedrive/README.md`](../deploy/helm/jivedrive/README.md)),
  then open the registration link for the provisioned admin at
  `https://drive.example.com/register?token=...`.

## Scenario 2 - Invite, register, browse, upload, share, delete

Steps and where each is exercised:

1. Admin creates an invite for `alice` with a bucket and prefix - the admin
   UI shows the 48-hour link and a pending row:
   `e2e/admin.spec.ts` ("an admin creates an invite and sees the 48-hour link
   and pending row"), plus `scripts/verify-admin.sh` (`create invite ->
   HTTP 201`, resend expiry 48 hours out).
2. Opening the invite link in a fresh context and registering a passkey signs
   the invitee in:
   `e2e/auth.spec.ts` ("an invitee registers a passkey from an invite link
   and signs in") and `e2e/admin.spec.ts` ("an invite created in the admin UI
   can be claimed by registering"). The invitee's space starts empty; the
   empty-listing behaviour is unit-tested in `backend/tests/routes-files.test.ts`
   ("returns an empty listing for an empty folder") and the seeded `empty/`
   folder exists in the e2e store.
3. Uploading a file shows progress and adds it to the listing:
   `e2e/upload.spec.ts` ("uploads a new file with progress feedback and shows
   it in the listing"); `scripts/verify-upload.sh` PUTs to a presigned URL and
   confirms the file appears in the listing. Picking several files uploads
   them one at a time with a batch counter, then summarises the batch:
   `e2e/upload.spec.ts` ("uploads several selected files in one go, counting
   through the batch").
4. Downloading a file returns the bytes: `e2e/browse.spec.ts` (download
   asserted byte-for-byte against the seed).
5. Sharing with the default 7-day expiry and downloading anonymously without
   a session: `e2e/share.spec.ts` ("the generated link downloads the file in
   a fresh context without a session") and `scripts/verify-share.sh`
   ("anonymous GET of the link downloads the file bytes", link carries
   `X-Amz-Expires=604800`).
6. Deleting after confirming empties the listing:
   `e2e/delete.spec.ts` ("confirming the delete removes the file from the
   listing") and `scripts/verify-delete.sh` (204, then 404 on re-delete).

Commands run:

```bash
bun run test:e2e
bash scripts/verify-admin.sh
bash scripts/verify-upload.sh
bash scripts/verify-share.sh
bash scripts/verify-delete.sh
```

## Scenario 3 - Overwrite protection

Steps:

1. Upload `report.pdf`.
2. Upload `report.pdf` again; the UI asks for confirmation and refuses
   without it; confirming replaces the object. In a multi-file upload each
   conflict asks Skip or Replace, and "Apply to remaining conflicts" reuses
   the answer for the rest of the batch.

What was validated:

- `e2e/upload.spec.ts` ("uploading over an existing name asks for
  confirmation before replacing"): the second upload shows the confirm
  dialog; the object is replaced only after confirmation.
- `e2e/upload.spec.ts` ("a batch with conflicts and a failure: skip one,
  replace the rest, and summarise"): Skip keeps one file, Replace with
  "Apply to remaining conflicts" replaces the others without asking again,
  a failed file does not stop the batch, and the stored sizes confirm which
  objects were replaced.
- `scripts/verify-upload.sh`: without `overwrite` the API returns
  `HTTP 409 {"error":"A file named \"report.pdf\" already exists",...}`;
  with `overwrite: true` it returns a presigned PUT URL for the same key.
- Backend contract: `backend/tests/routes-files.test.ts` ("returns 409 when
  the object exists and overwrite is not requested", "returns a presigned PUT
  URL when overwrite is confirmed").

Commands run:

```bash
bun run test:e2e
bash scripts/verify-upload.sh
```

## Scenario 4 - Invite expiry and user removal

Steps:

1. Create an invite and age it past 48 hours; the admin list shows it as
   expired; opening the link shows "invite expired".
2. Admin clicks "Re-send"; the new link works.
3. Admin removes `alice`; `alice` can no longer sign in; the objects under
   `users/alice/` remain in the bucket (verify in OVHcloud console).

What was validated:

- Expired invite handling: `e2e/auth.spec.ts` ("an expired invite is refused
  with a clear message") and `e2e/admin.spec.ts` ("an expired invite shows an
  expired status with a re-send option"); backend expiry logic in
  `backend/tests/routes-auth.test.ts` (refused expired/claimed invite) and
  `backend/tests/routes-admin.test.ts`.
- Re-send issues a fresh token and a new 48-hour expiry:
  `e2e/admin.spec.ts` ("re-sending an invite issues a fresh token and a new
  expiry") and `scripts/verify-admin.sh` (resend expiry 48 hours out, new
  link works).
- Removal: `e2e/admin.spec.ts` ("an admin removes a user and their session
  stops working") and `scripts/verify-admin.sh` (removed user gone from the
  list, session invalid, `storage untouched: alice's listing is unchanged
  after user removal`, last-admin and remove-self protections).

Not validated here:

- Verifying in the OVHcloud console that a removed user's objects remain.
  This environment uses a mock S3 store, and the mock has no persistence
  across runs. The storage-untouched behaviour is exercised against the mock
  (`verify-admin.sh` above). At deploy time, confirm the objects with the
  S3 CLI against the real bucket (bucket `jivedrive-prod`, prefix
  `users/alice/`):

  ```bash
  aws --endpoint-url https://s3.gra.io.cloud.ovh.net s3 ls \
    s3://jivedrive-prod/users/alice/ --recursive
  ```

  or inspect the bucket in the OVHcloud console.

## Scenario 5 - Scope isolation

Steps: with `alice` and `bob` on different prefixes, requests with keys
outside a user's prefix return 400 for list, download, upload, delete and
share. Spec 005 US6 additionally makes scope checks segment-aware: no key or
prefix may contain a `..` segment (FR-012).

What was validated:

- Unit tests in `backend/tests/routes-files.test.ts`: "rejects a prefix that
  escapes the user's space" (list), "rejects a key outside the user's prefix"
  (download, share, delete), "rejects a folder that escapes the user's space
  without touching storage" (upload), "rejects a key sharing only a name
  prefix" (delete).
- Spec 005 `..`-segment rejection: `normalizePrefix` and `assertKeyInScope`
  refuse `..` segments (invite creation, bootstrap config, listing, and
  every presign/head/delete call) in `backend/tests/db.test.ts`,
  `backend/tests/config.test.ts`, `backend/tests/s3.test.ts` and
  `backend/tests/routes-files.test.ts` (T053-T057).
- Curl scripts against the mock: `scripts/verify-upload.sh`
  (`folder escaping the user's space -> HTTP 400`), `scripts/verify-share.sh`
  (`key outside the user's space -> HTTP 400`), `scripts/verify-delete.sh`
  (`key outside the user's space -> HTTP 400`, `key sharing only a name
  prefix -> HTTP 400`).
- Scope enforcement lives in the route layer
  (`backend/src/routes/files.ts`) and is exercised by the tests above; the
  e2e suite uses single-prefix users, so cross-user isolation is covered at
  the API level rather than end-to-end.

Commands run:

```bash
bun run test:backend
bash scripts/verify-upload.sh
bash scripts/verify-share.sh
bash scripts/verify-delete.sh
```

## Scenario 6 - Admin passkey reset issues a re-enrollment invite and revokes sessions

Spec 005 US2: `DELETE /api/admin/users/{id}/passkeys` now returns
`200 {invite, link}` (previously 204). It deletes the user's credentials,
revokes **all** of the user's sessions (including the caller's own when
resetting self), cancels pending invites for the username, and creates a
fresh 48-hour re-enrollment invite carrying the user's own
bucket/prefix/isAdmin. The returned link is the only way back in - the
username-first flow no longer exists, so the reset never leaves an open
claimable window.

Steps:

1. Admin opens Admin users and resets the target user's passkeys.
2. The reset dialog surfaces a copyable re-enrollment link; the target's
   existing sessions stop working immediately.
3. The target opens the link and re-enrolls; the passkey attaches to the
   same account (no duplicate user, no re-scope).

What was validated:

- `e2e/admin.spec.ts` ("an admin resets a user's passkeys and the user
  re-enrolls via the returned reset link"): the dialog shows the link and
  the user re-enrolls through it.
- `scripts/verify-admin.sh` (`== Passkey reset ==`): reset -> HTTP 200 with
  `invite` pending and carrying the user's bucket/prefix and a `link`
  matching `http://localhost:5173/register?token=`; the user's old session
  is revoked (`/auth/me` with the captured cookie reports `user: null`); a
  fresh pending invite for the username appears in the admin list; the user
  re-enrolls via the returned link (attach flow: same username, matching
  scope, zero discoverable passkeys -> succeeds) and exactly one user row
  exists afterwards.
- Backend route tests in `backend/tests/routes-admin.test.ts` (T023-T027):
  credential deletion and full session revocation, self-reset revokes the
  caller's own session, unknown user -> 404 with nothing created, last-admin
  reset is allowed, other users' sessions untouched.
- Frontend: the admin reset flow surfaces and copies the returned link
  (`frontend/tests/` component tests, T028).

Commands run:

```bash
bun run test:e2e
bash scripts/verify-admin.sh
```

## Scenario 7 - Security hardening: headers, rate limiting, username-only refusal

Spec 005 US3/US4 quickstart checks, exercised live against the e2e server
(T068) and in the backend suite.

Steps:

1. `curl -sI` the SPA and `/healthcheck`; every response must carry the
   FR-009 header set and API/auth responses `Cache-Control: no-store`.
2. Fire rapid `POST /auth/login/options` requests past the configured limits
   and observe `429 {"error":...,"code":"rate_limited"}` with a
   `Retry-After` header.
3. POST `register/options` with only a username and observe a generic 400
   with no options, for both unknown and existing usernames.

What was validated:

- Backend header tests in `backend/tests/server.test.ts` (T040-T042): the
  full header set on SPA page, JSON 200, 401/404 and the error handler's
  500; `no-store` on `/api/*` and `/auth/*`; HSTS only in production.
  `e2e/auth.spec.ts` asserts a real page load carries the headers and the
  passkey ceremony still completes under the CSP.
- Backend rate-limit tests in `backend/tests/rateLimit.test.ts` and
  `backend/tests/routes-auth.test.ts` (T032-T037): burst then 429,
  refill over time, `/auth` vs `/api/files` family separation, identity
  extraction with/without a trusted proxy, 429 body + `Retry-After`, map
  pruning, and no challenge-state corruption on a 429.
- Live curl checks in T068 against the e2e server on a scratch port with
  lowered limits (`JIVEDRIVE_RATE_LIMIT_AUTH_PER_MINUTE=5`,
  `JIVEDRIVE_RATE_LIMIT_AUTH_BURST=3`): ~10 rapid `login/options` requests
  produce a 429 with `code: "rate_limited"` and `Retry-After`; headers on
  `/`, `/healthcheck` and API responses match FR-009/FR-010; username-only
  `register/options` returns the generic 400 for `john` and `admin` alike.
- Chart hardening: `scripts/verify-helm-hardening.sh` renders the chart with
  `helm template` and asserts `readOnlyRootFilesystem: true` (with `/data`
  writable and `/tmp` on an emptyDir), `allowPrivilegeEscalation: false`,
  `capabilities.drop: [ALL]`, seccomp `RuntimeDefault`, and non-empty
  resource requests/limits; the deploy workflow runs it before
  `helm upgrade` (T058/T059).

Commands run:

```bash
bun run test:backend
bun run test:e2e
bash scripts/verify-helm-hardening.sh
# live quickstart checks: e2e server with a bootstrap admin on a scratch
# port and lowered auth limits, exercised with curl (see T068)
```

## Chart validation (T055/T058, part of the quickstart "Validation" section)

`helm lint` and `helm template` succeed for the chart with default values:

```text
==> Linting deploy/helm/jivedrive
[INFO] Chart.yaml: icon is recommended
1 chart(s) linted, 0 chart(s) failed
```

`helm template` renders with default values (Secret, ConfigMap, Service,
Deployment; no PVC - persistence disabled by default) and with custom values
(PVC enabled, custom image, resources, nodeSelector/tolerations/affinity,
bootstrap admin, real secret values, LoadBalancer service). Both renders pass
`kubectl apply --dry-run=client`. `scripts/verify-helm-hardening.sh` passes
against the rendered output. Commands:

```bash
export PATH="$PATH:$HOME/.local/bin"   # helm 3.19.1 installed user-local
helm lint deploy/helm/jivedrive
helm template jivedrive deploy/helm/jivedrive --namespace jivedrive
helm template prod deploy/helm/jivedrive --namespace jivedrive \
  --values /tmp/jivedrive-custom-values.yaml
helm template jivedrive deploy/helm/jivedrive --namespace jivedrive \
  | kubectl apply --dry-run=client -f -
bash scripts/verify-helm-hardening.sh
```

## Not validated here

- Scenario 4's OVHcloud console check (no real bucket; commands recorded
  above).
- A Helm deployment to a real Kubernetes cluster: no cluster is available,
  so spec 005 SC-008's pod-boot check (read-only rootfs with the DB on the
  PVC) is not exercised here; the rendered chart assertions are covered by
  `verify-helm-hardening.sh`. At deploy time, after building and pushing the
  image (`docker build -f docker/Dockerfile -t ghcr.io/johngrimes/jivedrive:0.1.0 .`),
  run:

  ```bash
  helm install jivedrive deploy/helm/jivedrive --namespace jivedrive \
    --create-namespace \
    --set jivedrive.persistence.enabled=true \
    --set jivedrive.secretConfig.JIVEDRIVE_S3_ACCESS_KEY_ID="<access key>" \
    --set jivedrive.secretConfig.JIVEDRIVE_S3_SECRET_ACCESS_KEY="<secret key>"
  ```

  then confirm the pod is ready (`kubectl -n jivedrive get pods`) and that
  `/healthcheck` returns `{"status":"ok"}` once an Ingress or port-forward
  exposes the service.
- Timing behaviour against real storage is not measured here; spec 005's
  SC-004 (rate limiting) and SC-002 (username-only refusal) are exercised
  live against the mock-backed e2e server in T068 and in the backend suite.

## Final full pass (T067)

```text
bun run test          -> 316 backend + 38 frontend tests pass
bun run lint          -> clean
bun run typecheck     -> clean
bun run format:check  -> clean
bun run test:e2e      -> 55 passed
helm lint             -> 0 failures
helm template         -> renders, passes kubectl client dry-run
scripts/verify-helm-hardening.sh -> all assertions pass
scripts/verify-admin.sh           -> all checks pass (incl. passkey reset)
```
## Feature 006 - Folder sharing (persistent user-to-user grants)

Spec
`006-folder-sharing` (quickstart)
adds persistent, revocable folder grants between users (FR-016/FR-017): an
owner shares a subfolder with a recipient via a searchable picker, the
recipient sees a mount labelled "Shared by \<owner\>" at their space root with
full read/write access, the owner can revoke at any time, and deleting a
user cascades their shares away (quickstart scenarios 1-5).

Environment:

- The e2e server now seeds a second non-admin user `bob` (prefix
  `users/bob/`, a root file and a same-named `projects` folder of his own,
  pre-seeded `bob-session` cookie) alongside the spec 005 seeds; alice's
  space gains a shareable `projects/` folder (`plan.txt`, `docs/report.pdf`).
- The curl validation boots the e2e server on a scratch port (5174) with a
  file-backed database (`JIVEDRIVE_PORT=5174 JIVEDRIVE_DB_PATH=...`), the
  same overrides `scripts/verify-share.sh` uses.
- Viewports: 375, 768 and 1280 px (constitution VI) via the responsive
  tests in `e2e/share-folder.spec.ts` and the existing
  `e2e/responsive.spec.ts`.

All commands below ran green on 2026-08-23. Final counts from the spec 006
Polish full pass (T039/T040): backend unit tests 388 passed, frontend unit
tests 71 passed, e2e 62 passed.

### Scenario 1 - Alice shares a folder with Bob

1. Sign in as alice and open the share dialog on `projects`:
   `e2e/share-folder.spec.ts` ("US1: alice shares the projects folder with
   bob via the share dialog").
2. Search `bo`: the picker returns `bob` as an identity-only result
   (FR-006) - the US1 e2e test, plus `scripts/verify-folder-share.sh`
   (`search q=bo returns bob`, `search result is identity-only`).
3. Select bob and confirm: `POST /api/shares` returns 201, the dialog
   lists bob with a share date, and the `projects` row shows the "Shared"
   chip (FR-018).
4. API check: `GET /api/shares` as alice returns `outgoing` with
   `folder: "projects/"` and `recipient.username: "bob"` (asserted in the
   US1 e2e test and in `verify-folder-share.sh`'s `list shows the outgoing
   share`).

Contract refusals covered by `scripts/verify-folder-share.sh`: duplicate
create 409 `already_shared`, self-share 400 `cannot_share_with_self`,
unknown recipient 404, space root 400 `invalid_folder`, unsigned requests
401. Unit coverage: `backend/tests/routes-shares.test.ts` (T013/T014) and
`backend/tests/routes-users.test.ts` (T015).

### Scenario 2 - Bob sees the mount and reads

1. Bob's root shows `projects` labelled "Shared by alice" alongside his own
   same-named folder (two rows, mount row labelled, no share button on the
   received row, FR-015): `e2e/share-folder.spec.ts` ("US2: bob browses and
   downloads the projects folder shared by alice").
2. Opening the mount lists the sharer's contents and `report.pdf` downloads
   byte-for-byte (`%PDF-1.4 report`); the breadcrumbs keep the mount name
   and the "Shared by alice" label: US2 e2e test, and
   `verify-folder-share.sh` (`bob lists the shared folder (plan.txt
   visible) before revocation`).
3. API check: `GET /api/files?space=shared:<shareId>&prefix=` lists the
   sharer's folder with mount-relative keys: the US2 e2e test's
   `space=shared` URL assertion, plus `backend/tests/scope.test.ts` (T005)
   and `backend/tests/routes-files.test.ts` (T007/T022).

### Scenario 3 - Bob writes to the shared folder

`e2e/share-folder.spec.ts` ("US3: bob uploads, overwrites and deletes a
file in the projects folder shared by alice"):

1. Bob uploads `notes.txt` into the mount (progress bar, then "Uploaded
   notes.txt"); it appears in the listing.
2. A second upload without consent is refused (409) and the confirmation
   dialog appears; Replace overwrites with the new content.
3. Deleting `notes.txt` removes it from the mount.
4. API check: alice's own `GET /api/files?prefix=projects&space=own` shows
   the same changes (single source of truth: the sharer's prefix) -
   asserted in the US3 e2e test. Upload/overwrite/delete in a shared space
   are unit-tested in `backend/tests/routes-files.test.ts` (T026).

### Scenario 4 - Revocation cuts access

1. Alice revokes bob's share in the dialog: `e2e/share-folder.spec.ts`
   ("US4: alice revokes bob's share; the mount disappears and every request
   404s") and `scripts/verify-folder-share.sh` (`alice revokes the share`
   HTTP 204).
2. Bob's next root load has no mount: US4 e2e test.
3. API check: bob's `GET /api/files?space=shared:<id>` returns 404
   (`verify-folder-share.sh`: `bob's shared space returns 404 after
   revocation`) and the share drops from alice's `outgoing` (`owner listing
   no longer shows the revoked share`). Opening the old shared URL as bob
   surfaces the explicit revocation message with Retry (US4 e2e test,
   T030). Revocation and re-share semantics are unit-tested in
   `backend/tests/routes-shares.test.ts` (T029) and
   `backend/tests/scope.test.ts` (T005).

### Scenario 5 - Account deletion cleans up shares

`e2e/share-folder.spec.ts` ("US5: admin deletes bob; alice's mount, share
dialog and /api/shares show no trace of bob"): the admin deletes bob;
alice's root shows no "Shared by bob" mount, her share dialog lists no
bob, and `GET /api/shares` shows no bob in either direction; bob's session
is gone (`/auth/me` reports `user: null`). The FK cascade (`ON DELETE
CASCADE` on both share FKs, enforced by `PRAGMA foreign_keys = ON`)
removes the rows with no manual cleanup; unit-tested in
`backend/tests/routes-admin.test.ts` (T032) and `backend/tests/db.test.ts`
(T003).

### Responsive coverage (constitution VI)

`e2e/share-folder.spec.ts` exercises the share flows at 375, 768 and
1280 px (T038):

- Alice's root with the share dialog open: no horizontal overflow; the
  search input and results list are usable (type `bo`, pick bob); the
  recipient row's revoke button keeps a 44px+ touch target (`min-h-11`).
- Bob's mount view with a subfolder: no horizontal overflow at the root and
  inside `docs/`; breadcrumbs carry the mount name and the "Shared by
  alice" label; upload/download/delete controls are present with 44px+
  touch targets; a real download of `report.pdf` works at 375 px.

Commands run:

```bash
bun run test                # 388 backend + 71 frontend tests pass
bun run test:e2e            # 62 passed (share-folder.spec.ts: 7 tests incl. the 3-width responsive sweep)
bash scripts/verify-folder-share.sh   # 15 PASS assertions, exit 0
bun run lint                # clean
bun run typecheck           # clean
bun run format:check        # clean
```

Not validated here (same environment limits as spec 005):

- Real OVHcloud Object Storage: shares resolve to S3 scopes against the
  in-memory mock, and presigned URLs are exercised through the mock HTTP
  server on port 5299. At deploy time the same flows run against the real
  bucket with no code change (the resolver only composes bucket/prefix).
- A Kubernetes deployment: unchanged from spec 005; this feature adds no
  runtime configuration.

## Feature 007 - File search (T032)

Spec `007-file-search` (quickstart)
adds a whole-space file search: filename matches (FR-002) and content
matches with snippets for text/PDF/DOCX (FR-004/FR-005), scoped to the
caller's own space plus every live incoming share (FR-010/FR-011), with an
admin per-user "Rebuild search index" action (US4) and a periodic scan
scheduler (T007).

Environment and method:

- Live server: the e2e server (`backend/src/e2eServer.ts`) on scratch port
  **5174/5176** (`JIVEDRIVE_PORT` + `JIVEDRIVE_DB_PATH` to a file-backed DB)
  because the user's vite dev server holds 5173. It serves the freshly built
  SPA (`frontend/dist`) and the API with the in-memory mock S3 (port 5299)
  and the 2-second search scan interval.
- Users: the seeded accounts were used (`alice`, `bob`, `admin`, `gina`).
  Sign-in was via the seeded session cookies (`browse-session`,
  `bob-session`, `admin-session`, `gina-session`); passkey enrollment is
  covered by the e2e suite, not repeated here.
- Method: the four scenarios were driven through the **real UI in a headless
  Chromium browser** (uploads, search, navigation, downloads, admin reindex),
  with the API (curl) used only where the browser tooling could not drive a
  flow (share creation with a synthetic-input limitation in the dialog's
  debounced user search, and the reindex-count races below). Scenario 3's
  unprivileged third user is `gina` — no `carol` account exists, only a
  seeded invite.

All checks ran on 2026-08-30.

### Scenario 1 - Find a file by name - PASS

- Uploaded `Quarterly Report.pdf` into `projects` through the Files page
  upload control (progress bar, then the row appeared).
- Triggered "Rebuild index" for `alice` from the admin users page; the page
  reported `index rebuilt for "alice" (0 indexed, 0 re-extracted, 0 removed)`
  — 0s because the 2-second scheduler had already indexed everything.
- Searched `quarterly` in the Files search box: a result row
  `Quarterly Report.pdf`, labelled **Name match**, path `projects` (the
  seeded `summary.txt` under `docs/reports/2026/q1/quarterly/` also matched
  on content, as expected).
- Clicking the result navigated to `files?prefix=projects%2F`; the row's
  Download action fired a 200 GET against the presigned mock-S3 URL
  `users/alice/projects/Quarterly%20Report.pdf`.

### Scenario 2 - Find a document by its contents - PASS (one nuance)

- Uploaded through the UI into the root: `zendesk-notes.txt`,
  `zendesk-notes.pdf`, `zendesk-notes.docx`, a 27.6 MB
  `oversized-zendesk.txt` (over the 10 MB index cap) and
  `zendesk-migration.docx` — all containing `zendesk migration 2026 notes`.
- Searched `zendesk migration`: the txt, pdf and docx were returned as
  **Content match** with snippets showing the phrase; the oversized file was
  absent. `zendesk-migration.docx` was returned but as a *content* match
  (ranked third), not a filename match ranked first: the trigram filename
  index requires the literal substring `zendesk migration`, which
  `zendesk-migration.docx` (hyphen) does not contain. The file is still
  found via its body; recorded as a nuance vs the quickstart wording, not a
  functional failure.
- Searched the 2-character query `ze`: 5 results, all **Name match**
  (filename-only fallback, including the oversized file by name).

### Scenario 3 - Search covers shared folders and respects scope - PASS

- Uploaded `projects/deep/notes.txt` (`alpine retreat`) as alice via the
  upload API; it appeared in her own search within one scan interval.
- Alice shared `projects` with bob (`POST /api/shares`; the share dialog
  flow itself is covered by `e2e/share-folder.spec.ts`).
- Bob searched `alpine retreat` in the UI: one result, `notes.txt`,
  **Content match** with snippet `alpine retreat`, labelled
  **"Shared by alice"**, mount-relative path `deep`.
- Clicking the result navigated into the shared mount
  (`files?space=shared:<id>&prefix=deep%2F`, breadcrumbs
  "projects / Shared by alice / deep") and the row Download fired a 200 GET
  for `users/alice/projects/deep/notes.txt`.
- Alice revoked (`DELETE /api/shares/<id>`, 204); bob's next search returned
  **0 results** immediately, without a scan. Gina (no share) searching the
  same phrase also returned 0 results.

### Scenario 4 - The index reconciles with reality - PASS

- Baseline: `zendesk migration` returned 4 files. Then, through the app UI
  as alice: deleted `zendesk-notes.txt` (confirm dialog), uploaded a new
  `fresh.txt` containing the phrase, and overwrote `zendesk-notes.pdf`
  (409 confirm dialog → Replace) with content no longer containing it.
- Admin reindex reports indexed/reindexed/removed counts. Because the
  2-second scheduler reconciles changes almost immediately, non-zero counts
  were captured by racing a change with an immediate `POST /api/admin/users/
  <alice-id>/reindex`: a brand-new external file reported
  `{"indexed":1,...}`, a changed one `{"reindexed":1,...}` and an app
  deletion `{"removed":1,...}`; a no-change reindex reports all zeros.
- Searching `zendesk migration` again: the deleted `zendesk-notes.txt` is
  gone; `fresh.txt` appears; the overwritten `zendesk-notes.pdf` no longer
  matches (its body no longer contains the phrase).
- External upload: `PUT` of two files straight into the mock bucket
  (`users/alice/external-report.txt`, `external-fresh-*.txt`) with curl,
  then reindex — both are found by the search (content match), proving
  out-of-band S3 writes get indexed.

### Not validated here

- Real OVHcloud Object Storage behaviour (mock S3 in-memory store) and a
  Kubernetes deployment (no cluster; see the spec 005 section).
- Passkey enrollment/sign-in ceremonies (covered by `e2e/auth.spec.ts`
  with the CDP virtual authenticator; not repeated here).

### T033 - Full verification stack (2026-08-30)

Commands and results on the worktree (`feature/007-file-search`):

```text
bun run test:backend   -> 463 pass, 0 fail (after fixing migrate.test.ts,
                          see below); ~3.4 s
bun run test:frontend  -> 10 files, 93 tests pass; ~4.9 s
bun run typecheck      -> clean (backend + frontend); ~7.3 s
bun run lint           -> clean after fixing 3 search-feature lint errors
                          (SearchResults.tsx ref-write-in-render and
                          setState-in-effect; unused `context` fixture in
                          e2e/search.spec.ts)
```

Two search-feature-caused failures were fixed (everything else pre-existing):

1. `backend/tests/migrate.test.ts` ("applies the real initial schema") still
   expected migrations 001-004; T004 added `005_search_index.sql`. The
   expected list now includes it.
2. The admin users page's new "Rebuild index" button made the row-actions
   cell (`whitespace-nowrap`, previously two buttons) overflow horizontally
   at 375px and 768px, failing `admin.spec.ts:112` and
   `responsive.spec.ts:673` (`expectNoHorizontalOverflow`). The users-table
   actions cell now drops `whitespace-nowrap` so the three buttons wrap
   (`frontend/src/pages/AdminUsers.tsx`).

Playwright suite: 71 tests total. Because the user's vite dev server holds
port 5173, the suite ran on scratch port 5175 via a temporary copy of
`e2e/playwright.config.ts` (port + `JIVEDRIVE_WEBAUTHN_ORIGIN` override; the
temp config was removed after the run, and `e2eServer.ts` now honours a
`JIVEDRIVE_WEBAUTHN_ORIGIN` env override instead of hardcoding 5173).
Result: **60 passed / 6 failed / 4 did not run (worker interruption mid-run)**.
All 6 failures are pre-existing environmental artifacts of running on a
scratch port, not search regressions:

- `admin.spec.ts:266`, `admin.spec.ts:149` (partially), `share.spec.ts:46`,
  `share-folder.spec.ts:205`: invite/share **links are generated with the
  server's configured origin**; on the scratch port they point at
  `localhost:5173`, where the user's vite dev server (not the test backend)
  answers, so the "follow the link in a fresh context" steps fail. On the
  standard port 5173 (CI / normal runs) these pass — they were green in the
  spec 006 full pass (62 passed, 2026-08-23) and the affected tests passed
  individually in this session once the origin override was honoured.
- `admin.spec.ts:149` / `responsive.spec.ts:640` / `responsive.spec.ts:783`:
  same link-redirect class plus clipboard-permission flakiness
  (`navigator.clipboard.readText`) under the parallel scratch-port run; the
  underlying flows (re-send, remove) were exercised and pass in isolation.

`scripts/verify-*.sh` were not re-run: no new verification script is
warranted for search (the quickstart scenarios above cover it live), and the
existing scripts boot their own e2e servers on fixed ports.

T032 is recorded as done; T033 is **not** ticked because the full e2e suite
could not be run end-to-end green in this environment (5173 occupied; the
remaining 6 failures are the pre-existing scratch-port artifacts documented
above, plus two suite interruptions attributed to parallel-worker restarts).

### Search-quality gold-set evaluation (2026-08-30)

Beyond the functional scenarios above, search result quality is measured
with a gold-set harness (the Cranfield method): a fixed corpus, a fixed
query list with hand-graded relevance judgments (2 = directly relevant,
1 = partially relevant, unjudged = irrelevant), and standard IR metrics.
No public IR benchmark (BEIR, MS MARCO) fits a per-user personal-file
store with a trigram FTS5 index, so the gold set is the quality tool.

Implementation:

- Harness: `backend/scripts/search-eval.ts` (`runSearchEval()`, also the
  CLI core); table printer: `backend/scripts/eval-search.ts`, run as
  `bun run eval:search` in `backend/`.
- Corpus: 22 documents in an in-memory database with the real migrations
  — 19 text files with deliberately overlapping vocabulary (invoices,
  recipes, finance, the "Zephyrquill" project, travel) plus the
  `tests/fixtures` binaries: `sample.pdf` / `sample.docx` (quarterly
  review docs, exercising both extraction paths) and `corrupt.pdf`
  (extraction fails, must degrade to name-only indexing, FR-008). A
  name-trap file (`budget-notes.txt` — finance name, recipe content)
  exercises the name-above-content merge (R-008).
- Queries: 17, graded per document, covering exact-name, content-only,
  phrase, numeric and name-trap cases.
- Ranking under test: the real repository helpers
  (`searchFileNames` / `searchContent`) replayed through the route's
  merge semantics — name group above content group, duplicates dropped
  and skipped (not loop-breaking), cap 50.
- Metrics: P@5, nDCG@10 (gain 2^rel − 1), MRR (first hit graded >= 1),
  recall@10 over the judged-relevant set; summary is the unweighted mean
  over queries.

Results (2026-08-30, all queries MRR 1.00):

```
query               P@5  nDCG@10   R@10      query               P@5  nDCG@10   R@10
invoice            1.00    1.000  1.00      quarterly          1.00    1.000  1.00
invoice-2024       0.40    1.000  1.00      meeting            0.20    1.000  1.00
pancakes           0.40    1.000  1.00      acme               0.60    1.000  1.00
sourdough          0.40    1.000  1.00      expenses           0.20    0.826  0.50
budget             1.00    0.850  1.00      2024               0.40    1.000  1.00
zephyrquill        0.80    1.000  1.00      roadmap            0.20    1.000  1.00
receipt            0.40    1.000  1.00      meal               0.20    1.000  1.00
japan              0.40    1.000  1.00      budget review      0.80    1.000  1.00
packing            0.20    1.000  1.00      ────────────────────────────────────────
summary            P@5 0.51   nDCG@10 0.981   MRR 1.00   recall@10 0.97
```

Findings:

- P@5's low absolute values are an artifact of the k=5 denominator on
  small relevant sets (a query with one relevant file tops out at 0.2),
  not ranking failures; nDCG@10 and recall@10 are the discriminating
  metrics here.
- Every query's first hit is relevant (MRR 1.00), including the corrupt
  PDF found by name after failed extraction (query "receipt").
- Two queries sit below 1.0 nDCG by design: "budget" (the name-trap
  ranks first as a name match, graded 1) and "expenses" — the latter
  documents the real lexical ceiling: FTS5 trigram phrase queries need a
  contiguous string, so a synonym-style query ("expenses" vs. a budget
  CSV) cannot retrieve the partially relevant file. Switching the
  matcher (tokenization, prefix or fuzzy matching) would be measured by
  exactly this gap.

Regression gate: `backend/tests/search-eval.test.ts` asserts the
calibrated floor (nDCG@10 >= 0.93, MRR >= 0.95, recall@10 >= 0.92,
P@5 >= 0.45) plus two behavioral checks (corrupt PDF found by name at
rank 1; both binary fixtures surface for "zephyrquill"), so a ranking or
extraction regression fails the backend suite. Full backend suite green:
464 pass / 0 fail (2026-08-30).

## Feature 009 - Short share links (T025)

Spec
`009-short-share-links` (quickstart)
replaces presigned-URL share links with short app-origin links
(`<origin>/s/<12-char base62 token>`): a stored `share_links` row resolves
the token, the public `GET /s/:token` route 302-redirects to a fresh
5-minute presigned GET URL, lifetimes (1h/24h/7d/30d) are honoured for
their full duration, dead links render an identical friendly 410 page,
expired rows are swept (startup + lazy on lookup), and regeneration is
stable per (owner, file, lifetime) while active.

Environment and method:

- Live server: the e2e server (`backend/src/e2eServer.ts`) on scratch
  port 5199 (`JIVEDRIVE_PORT`) because the user's vite dev server holds
  5173; the mock S3 HTTP server on 5299. The e2e server seeds an
  already-expired share link (`/s/exp1redshare`) for the dead-link specs.
- Method: `e2e/share.spec.ts` drives the real UI in headless Chromium
  (share modal, anonymous download in a clean context, dead-link page at
  375/768/1280 px) via a throwaway Playwright config overriding
  `baseURL`/`webServer` and `E2E_ORIGIN=http://localhost:5199`; backend
  unit tests cover scope refusals, the rate-limit family, token
  generation, repository semantics (sweep, cascade, dedupe) and the
  per-lifetime `expiresAt` honesty.

All checks ran green on 2026-09-05.

### Scenario 1 - Generate a short link and download anonymously - PASS

- `e2e/share.spec.ts` "US1": the share modal shows
  `<origin>/s/<12-char token>` with no storage host, bucket, prefix or
  object path; an anonymous (fresh) context downloads the file
  byte-identical with the original filename, including a name with
  spaces and special characters.

### Scenario 2 - Honest expiry and the dead-link page - PASS

- Route tests pin `expiresAt` exactly 1h/24h/7d/30d out; 30d is a full
  2 592 000 s (the old silent 7-day cap is gone).
- `e2e/share.spec.ts` "US2": the seeded expired token and a
  never-issued token render the byte-identical 410 page at 375, 768 and
  1280 px with no horizontal overflow; the expired row is lazily
  deleted. A startup-sweep smoke test (file-backed DB, one expired row,
  boot `main()`, row count 0) also passed.

### Scenario 3 - Stable regeneration - PASS

- Repository and route tests (FR-006): same owner + file + lifetime
  while active returns the same token with no duplicate row; a second
  lifetime yields a distinct concurrently-servable token; after expiry a
  fresh token is minted.

### Scenario 4 - Scope still enforced - PASS

- Route tests: out-of-scope keys → 400 and unknown/foreign/revoked
  shared spaces → 404 with no `share_links` row written (row count
  asserted unchanged).

### Scenario 5 - Abuse resistance - PASS

- `rateLimit.test.ts`/`config.test.ts`: the `shareLinks` family limits
  `/s/*` per IP from `JIVEDRIVE_RATE_LIMIT_SHARE_LINKS_*` without
  touching the auth/files buckets; over-limit requests get a plain 429
  that does not reveal token existence. The sweep test asserts the table
  is empty of expired rows post-sweep.

### Quality gate (T026, 2026-09-05)

- Backend unit suite: 505 pass / 0 fail. Frontend unit suite: 96 pass /
  0 fail (10 files). `tsc --noEmit` (backend + frontend): clean.
  `eslint .`: clean. `prettier --check`: clean.
- `e2e/share.spec.ts`: 7 pass / 0 fail. `e2e/browse.spec.ts` (FR-011
  in-app download regression): pass.
- Pre-existing, unrelated failure: `e2e/share-folder.spec.ts` US3
  (share creation returns 401) fails identically on a clean `main`
  checkout with the same spec and server, so it is not caused by this
  feature; left untouched.

## Issue #11 - Folder creation

A "New folder" toolbar button opens a dialog. `POST /api/files/folders`
(`{space?, folder, name}`) writes a zero-byte `<folder>/<name>/` marker
object, so the folder persists while empty. It works in the own space and
inside a folder shared with the caller, at any depth. The name is trimmed;
an empty name, `.`, `..`, a name containing `/` or one longer than 255
characters is refused with 400 `invalid_folder_name`. A name already used
by a folder (any object under `<name>/`) is refused with 409
`already_exists`; a file with the same name does not conflict. On success
the dialog closes, a "Created folder" message shows and the listing
refreshes.

Environment and method: the e2e server (mock S3, in-memory database) with
dedicated users `nora` (creator, recipient of `team`) and `otto` (sharer
of `team`), driven through headless Chromium.

What was validated:

- `e2e/folders.spec.ts`: create at the root (trimmed name, success
  message, row appears, survives reload, opens empty); nested create and
  the 409 inside the dialog with the name kept; blank name cannot be
  submitted, `a/b` shows the server error; a recipient creates inside
  `team` and otto sees it in his own space; toolbar and dialog fit
  375/768/1280 px with no horizontal overflow.
- Backend contract: `backend/tests/routes-files.test.ts`
  ("POST /api/files/folders") covers own/shared keys, normalisation,
  validation, the 409, scope escapes and foreign/unknown spaces with no
  storage call; `backend/tests/s3.test.ts` covers `folderExists` and
  `createFolderMarker`, including the scope assertion.
- UI behaviour: `frontend/tests/NewFolderControl.test.tsx`.

Commands run:

```bash
bun run test
bun run test:e2e
```

## Signet sign-in

Sign-in moved from passkeys to OpenID Connect against Signet, and `/mcp`
became a protected resource accepting Signet access tokens.

Environment and method: the e2e server (mock S3, in-memory database) now
also runs a stub OpenID provider on port 5297 (`backend/src/e2eOidcProvider.ts`)
with discovery, JWKS, authorize and token endpoints, signing with an
ES384 test key as Signet does. Like Signet's discovery, it advertises no
`end_session_endpoint`, so signing out ends only the JiveDrive session. Nothing contacts the real Signet.

What was validated:

- Web sign-in: `e2e/auth.spec.ts` (first sign-in links by username, later
  sign-ins by subject; no account, a username linked to another subject,
  cancelling at the provider and a forged callback each show a visible
  error; the sign-in page at 375/768/1280 px).
- Admin: `e2e/admin.spec.ts` (add a user who then signs in, duplicate
  username, remove, reset sign-in and link again, non-admin 403s) and
  `scripts/verify-admin.sh` (the same over curl, including session
  revocation on reset and storage untouched by removal).
- MCP: `e2e/mcp.spec.ts` (401 with the resource metadata challenge, the
  metadata documents, a client's authorization code flow with PKCE at the
  provider followed by tool calls, 403 `insufficient_scope`, 401
  `invalid_token` for a forged signature, 403 for an unlinked subject
  until the user signs in to the web app).
- Backend: `backend/tests/jwt.test.ts`, `oidc.test.ts`, `linking.test.ts`,
  `loginState.test.ts`, `routes-auth.test.ts`, `routes-mcp-auth.test.ts`,
  `config.test.ts` and `routes-admin.test.ts`.

Commands run:

```bash
bun run test
bun run test:e2e
bash scripts/verify-admin.sh
```
