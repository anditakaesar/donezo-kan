# Phase 2: Auth & Onboarding (`01 Auth & Onboarding`)

## Goal

Design Page **`01 Auth & Onboarding`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering all 4 authentication and onboarding routes required by [docs/schema.dbml](../../schema.dbml) (`users`, `user_sessions`, `auth_tokens`) and [07-production-ui-and-packaging.md](../../phases/07-production-ui-and-packaging.md): Login, First-Run Admin Setup, Invite Registration, and Password Reset.

## Prerequisites & References

- Phase 1 complete (`tokens.mjs`, `figcraft-dsl.mjs`, `components.mjs`, `build.mjs`).
- Read [docs/ui/phases/README.md](./README.md).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/01-auth-onboarding.mjs` — Page builder for all 4 frames (`1440 × 900`).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.

## Shared Auth Backdrop & Card Pattern (All 4 Frames)

- **Canvas (`1440 × 900`)**: Deep forest-teal base (`#102A27` to `#163A36` layered tone) with subtle vector geometric backdrop accents (translucent rounded Kanban-column silhouettes and soft diagonal vector shapes at `6–10%` opacity — clean, vector-native, zero external photos).
- **Centered Auth Card**: `440px` wide (auto height `~480–620px`), centered horizontally & vertically, `#FFFFFF` fill, `12px` radius, soft elevation shadow, `36px` internal padding.
- **Card Header**: Centered **Donezo** logo mark (`44 × 44px` rounded dark tile `#102A27` with stylized Kanban glyph) + `"Donezo"` wordmark + screen heading (`22px Bold`, `#172B4D`) + short muted helper subtitle.
- **Footer below card**: Subtle muted text `"Donezo Kanban · Self-hosted & Offline-First"` (`12px`, `#94A3B8`).

## Frame-by-Frame Specification (4 Frames @ `1440 × 900`)

### Frame `01.1 Login (/login)`
- **Heading**: `"Sign in to Donezo"`
- **Fields**:
  - `Email` (`andita@example.com`) — *strictly `"Email"`, never `"E-mail or username"`*
  - `Password` (`••••••••••••`) with right-aligned eye visibility toggle icon
- **Primary CTA**: Full-width `#1E7F74` button `"Sign in →"`
- **Inline Validation / Security Note**: Include a clean subtle footer hint `"Need an account or password reset? Contact your workspace admin."` (reflecting invite-only default `ALLOW_OPEN_SIGNUP=false` and no mandatory SMTP).
- **Explicitly Excluded**: NO `"OR"` divider and NO `"Log in with SSO"` button (deferred to v2).
- *(Optional compact annotation or companion mini-callout beside the card inside the frame margin? Keep the `1440×900` frame clean and production-pure; show error state variant inside `00.2 Components` or as a subtle inline banner if needed — keep `01.1` clean default state!)*

### Frame `01.2 First-Run Admin Setup (/setup)`
- Triggered when `GET /api/auth/status` reports `initialized: false`.
- **Top Context Pill** inside card: Teal-tinted badge `"One-time Instance Setup · Admin Account"`
- **Heading**: `"Initialize your workspace"`
- **Subtitle**: `"Create the first administrator account. This setup screen closes permanently once completed."`
- **Fields**:
  - `Full name` (`Andita Fahmi`)
  - `Email` (`admin@donezo.local`)
  - `Password` (helper text: `"Minimum 12 characters"`) + eye toggle
  - `Confirm password`
- **Primary CTA**: Full-width `#1E7F74` button `"Create admin & continue →"`

### Frame `01.3 Invite Registration (/register?token=...)`
- Triggered when redeeming a single-use `auth_tokens` (`type = 'invite'`) link.
- **Top Context Pill**: Green-tinted badge `"✓ Valid Invitation · Expires in 6 days"`
- **Heading**: `"Accept your invitation"`
- **Fields**:
  - `Email` — pre-filled (`maya@donezo.local`) in **locked/disabled** styling (`#F4F6F8` fill + small lock icon, since invite token binds the email)
  - `Full name` (`Maya Pratama`)
  - `Password` (helper: `"Minimum 12 characters"`) + eye toggle
  - `Confirm password`
- **Primary CTA**: Full-width `#1E7F74` button `"Complete registration →"`
- **Secondary link**: `"Already have an account? Sign in"`

### Frame `01.4 Password Reset (/reset-password?token=...)`
- Triggered when redeeming a single-use `auth_tokens` (`type = 'password_reset'`) link.
- **Top Context Pill**: Amber-tinted badge `"Single-use Reset Link · Expires in 52 min"`
- **Heading**: `"Set a new password"`
- **Subtitle**: `"For security, saving a new password signs out all existing sessions on every device."`
- **Fields**:
  - `New password` (helper: `"Minimum 12 characters"`) + eye toggle
  - `Confirm new password`
- **Primary CTA**: Full-width `#1E7F74` button `"Update password & sign in"`
- **Secondary link**: `"Back to Sign in"`

## Verification Checklist

1. Rebuild `docs/ui/donezo-kanban.figcraft` with zero errors.
2. Export PNG previews of all 4 frames (`01.1`–`01.4`).
3. Visually inspect all 4 PNGs with `read_file`:
   - Confirm identical centered alignment, backdrop subtlety, logo consistency, and generous padding across all 4 auth screens.
   - Confirm `"Email"` label everywhere (no username, no SSO button).
   - Confirm locked email styling on `01.3` and password policy (`Minimum 12 characters`) hints are legible and unclipped.
