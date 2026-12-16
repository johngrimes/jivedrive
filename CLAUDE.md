# JiveDrive

## Constitution

### Core Principles

#### I. Test-First (NON-NEGOTIABLE)

Test-driven development is mandatory. Every behaviour is defined by tests written first and confirmed failing before any implementation exists. A task is not complete until its tests pass and the full suite - unit, integration, and end-to-end - is green.

#### II. Simplicity

Every feature ships as the simplest solution with the fewest moving parts: one container serving the SPA and the API, one SQLite database, no ORM, no message queues. Every dependency must earn its place; adding a dependency is a review flag that demands justification.

#### III. Functional TypeScript

All code is functional TypeScript: no classes, no inheritance. Behaviour lives in plain functions operating on plain data, with composition over inheritance. Every exported function has a JSDoc comment describing its contract.

#### IV. Scope Containment

Every storage operation MUST be scoped to the signed-in user's configured bucket and prefix. A user MUST NOT see, download, overwrite, share, or delete objects outside that scope. Scope enforcement lives in the route layer and is exercised by tests.

#### V. Visibility of System Status

Every user action produces a perceptible response. Listings and uploads show progress; every action surfaces an explicit success or failure; sign-in state is always visible; an error never crashes the app or loses the session.

#### VI. Mobile-First, Responsive UI

The UI is designed mobile-first: layouts are built for the smallest supported viewport and progressively enhanced for larger screens. Every view MUST remain fully usable on a narrow viewport - no horizontal scrolling, no clipped or unreachable content - and touch targets MUST be large enough to operate by touch: under Gambol's touch density every control is at least 44px high (36px for small variants). A feature is not complete until its UI is exercised at mobile, tablet, and desktop widths.

#### VII. Quality Gate (NON-NEGOTIABLE)

Before every push, the full local quality gate MUST pass against the exact code being pushed: the complete unit test suite, TypeScript type checking (`tsc --noEmit`), lint, and format checking (`prettier --check`, the CI static-analysis gate). CI re-runs these checks, but a red CI run is a defect, not a filter: no change is pushed that has not already cleared the gate locally. Formatting is applied (not skipped) whenever the check flags a touched file.

### Design System

- The UI is built with Gambol (`johngrimes/gambol`). `frontend/src/design-system/` holds byte-identical copies of its `tokens.css`, `components.css` and `fonts/`, loaded before the project stylesheet. Change Gambol by updating those copies from the skill and redeclaring tokens on `:root`, never by editing them here.
- Prefer Gambol components and semantic markup. Project CSS lives in `frontend/src/index.css` only for what Gambol lacks, uses `jivedrive-` class prefixes, and takes every colour, space, size, radius and font from a Gambol token (the only literal is the `48rem` breakpoint). There is no Tailwind or daisyUI.
- Icons are Lucide inline SVG from `frontend/src/components/icons.tsx`; there is no icon library dependency.
- The theme follows `prefers-color-scheme` in light and dark. Control density follows the pointer: compact with a mouse, touch (44px controls) under a coarse pointer. Visual state is driven by HTML state attributes, never state classes.
- A screen is finished when Gambol's checklist holds: tokens only in project CSS, keyboard reachable with a visible focus ring, touch sizes in touch density at 390px, no axe-core WCAG 2.2 AA violations in light and dark with each dialog, menu and listbox open, no sideways scroll at 320px, and both themes viewed.

### Security Requirements

- Sign-in is OpenID Connect with Signet as the only identity provider: the authorization code flow with PKCE (S256), `state` and `nonce`, as a confidential client. JiveDrive never accepts or stores passwords or passkeys of its own.
- Every ID token and access token is verified against the provider's JWKS (asymmetric signature, issuer, audience, expiry); unsigned and HMAC-signed tokens are refused.
- Sign-in never creates accounts. Admins create users with their bucket and prefix; a user's first sign-in links their Signet subject to the user with the same username, only while that user is unlinked. Anything else is refused.
- `/mcp` is an OAuth protected resource. It accepts only Signet access tokens whose audience is the configured MCP resource and whose scope includes `drive`, for a subject linked to a user. JiveDrive issues no tokens of its own.
- Anonymous share links are generated, displayed, and stored only until expiry: never listed, never revoked early. User-to-user folder grants (shares) are the opposite: stored in the database, listed back to the owner, and revocable at any time.
- Sessions are opaque tokens in httpOnly, Secure, SameSite=Lax cookies. Secrets come from environment configuration, never from the repository.

### Deployment

- The app is deployable on Kubernetes from the Helm chart in `deploy/helm/jivedrive/`: one container serving the built SPA and the API, SQLite on a PVC, single replica with a Recreate strategy.
- Deployment artifacts ship with every feature that changes runtime behaviour.
- The OpenID Connect client and MCP resource are bound to the deployment's own domain in production (`https://drive.grimes.id.au/auth/oidc/callback` and `https://drive.grimes.id.au/mcp` against Signet's `drive` endpoint for the reference deployment, configured in `deploy/helm/jivedrive/values-ci.yaml`). Tests and the e2e suite use a stub provider and never contact the real Signet.
