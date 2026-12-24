# aspir-468: Sentry in apps/frontend

## Specify (2026-12-24)

- Order of work, from the architect: web first and complete on its own, then iOS and Android; the phone part may become a second PR.
- Extra stop: when the plan is written, the exact lines for `turbo.json`, `.github/`, the EAS workflows and `app/_layout.tsx` go to the architect, and no implementation code is written until the answer.
- Read the SDK's source instead of trusting the docs. The finding that shaped the design: `@sentry/react-native` removes `beforeSend` and `beforeBreadcrumb` before starting the native SDKs, so a JavaScript scrub never sees a native crash. Native crashes get their own scrub, in native code.
- Expo SDK 58 wants `@sentry/react-native` `~8.28.0`; npm's `latest` is 8.41.0.
- Web uses `@sentry/browser` alone, so the web part adds no native module and should not move the fingerprint.
- Recommended project: reuse `ansari-frontend`, the old app's. Not checked by me that it exists; it is on the owner's list.
- No Android SDK on this Mac: the Android run needs an EAS `preview` build.
- Review round: three reviewers asked for changes, and the architect and security architect sent notes. One revision answers all. Main changes: two PRs (web, then phones); a narrow shape for error codes and names, because this app has a `code` that holds Apple's authorization code; native paths cut to the last component; release-health sessions off in the native options, since they never pass `beforeSend`; the upload token in build stages of its own.
- Railway does not support secret mounts in Dockerfile builds, so the token is a build argument.
- Checked in the Android SDK source: a C/C++ crash is replayed from the outbox as an event and does reach `beforeSend`; other item types there do not.
- The privacy page is with the owner. No legal text changes until the answer.
