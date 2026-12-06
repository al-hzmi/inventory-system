# Session management — staged implementation

Status: **NOT ACTIVE; do not merge as a production feature.** No live endpoint, browser change, new data collection, Firebase rule deployment or employee logout is enabled by this draft.

## Verified current architecture
- Employee and admin UI reconstructs its identity from browser localStorage and photo-proof fields in runtime/index-v37-source.txt.
- getDb() initializes Firestore directly in the browser; the inspected runtime does not sign in with Firebase Auth.
- Existing site_sessions tracks presence/heartbeat, not server-issued session credentials. The existing v48 forced reauthentication is account-oriented, not isolated per device.
- No firestore.rules file exists at the repository root; deployed rules must be inspected separately. Do not infer production permissions from the absence of a file.

## Required feature
Arabic RTL, accessible session management for the signed-in account, below inventory categories near the logout action. Current-device badge; browser/OS/device type; approximate city/country (or unavailable), first login, last activity; revoke individual other session; revoke all others while retaining the current device; confirmations, loading/empty/error states. Admin and employee accounts must be independently authenticated. Customer account scope requires a separate verified identity mapping. No GPS, continuous location tracking, raw IP retention, or sharing location with other accounts. City may be wrong because of VPNs, mobile network routing or unavailable headers. Device/browser metadata is indicative, not proof of physical hardware.

## Release gate
1. Provide a trusted server login flow with credential verification, rate limiting, account suspension checks and existing face-verification requirements; map each account to a Firebase Auth UID. Never accept client-supplied employee ID, photo proof or local storage as authorization.
2. Issue a unique random 256-bit session ID via the server after successful authentication and mint a Firebase custom token containing batcoSid. Verify token issuer, audience, expiry, revocation and session claim via Firebase Admin Auth. Use session-scoped identity, not shared custom user claims. Never expose service account credentials.
3. Store records using the transactional Firestore adapter. Explicitly deny all direct client access to the private collection, including via overlapping broad allow rules. Restrict every protected data operation (including Firestore client paths and backend APIs) to a verified, non-revoked session; checking only the session-management endpoint is insufficient.
4. Add authenticated API endpoints for list, heartbeat, revoke one, revoke other sessions and own logout. No UID or current-session ID may be taken from a request body. Add request validation, rate limiting, no-store responses, audit events and correct status/error mapping. Trust geographic headers only at verified ingress; omit location if absent or not trusted. Keep a short retention policy and purge expired records.
5. Integrate UI, session validation on launch/focus/reconnect and timely revocation notifications. Offline device must lose authorization on reconnection before protected operations; a disconnected device cannot receive instant revocation. Preserve local carts/drafts without allowing their submission under revoked identity.
6. Migrate legacy devices carefully: require verified sign-in for real session IDs; do not label old presence rows as authenticated sessions. Validate live rules in emulator/QA and test two devices, cross-account requests, race conditions, logout, revoked token reuse, offline reconnect, legacy migration, and admin/customer routes. No production rules changes until reviewed migration and rollback plan.
7. Confirm no unintended Firebase cost increase; bounded session size, heartbeat writes at most once per 5 minutes per session, no location lookups or polling per product. No paid service required by this module.

The server module and regression cases are an initial isolated foundation only. A transport factory now provides strict authenticated action dispatch, origin/JSON checks, required durable rate-limiter integration, safe error handling and no-store responses. It is not a deployed HTTP route. The repository does not yet supply the verified login integration, deployed rule changes, durable limiter, live HTTP routes or UI. The user's existing production flow remains unchanged.

## Live audit — 2026-12-06 (read-only)
The Firebase console for inventory-system-ca3dc was accessible. The inspected live Firestore rule grants unconditional read and write access to every document; there is no authenticated session check. Email/Password is enabled, but the inspected BATCO legacy runtime does not use Firebase Auth. The project is on Spark. Vercel environment metadata did not show configured Firebase/Google Admin credentials. No production settings, account sessions, rules, billing, service-account keys or data were changed.

The draft adapter now atomically maintains an activeSessionExpiries map keyed by session ID; a future deployed rule must validate the trusted UID and batcoSid and compare the mapped expiry with request.time. The map is not authorization until the wildcard rule is removed, the complete collection-level permission matrix is tested and the server identity flow is integrated. The transaction test uses an in-memory adapter, not a live Firestore/emulator rules test.

Legacy browser sessions must not be treated as authenticated sessions. During cutover, old credentials must lose protected access and devices must reauthenticate. Preserve the current device only after it has obtained a verified session. Do not delete presence documents or force a global logout as a substitute for this migration. If suspicious access is active, an emergency database isolation decision requires separate approval because the current application may stop working.
