# Google and Apple sign-in: operator runbook (#466)

What the owner sets up, per environment, so that "Continue with Google" and "Continue with
Apple" work, and what the release checks. **No value belongs in this repository**: client
ids, the Services ID, the team id, the key id and the `.p8` key are set on the services and in
EAS only. Every variable named here is documented in [`docs/self-hosting.md`](self-hosting.md).

Each step is optional per provider: with no ids set, no provider button is offered, and sign-in
is email only, as before.

## 1. Google Cloud

In the Google Cloud project used for Ansari sign-in:

1. **OAuth consent screen**: the scopes `openid`, `email` and `profile`, and nothing else.
2. **One Web client** (Credentials → OAuth client ID → Web application):
   - every web origin that serves the app goes under **Authorized JavaScript origins**:
     staging's, production's, and `http://localhost:8081` on a development client only;
   - no redirect URI is needed: the web uses Google's rendered button, which returns an ID
     token to the page;
   - its client id is `GOOGLE_CLIENT_ID` on apps/auth and `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`
     on the web service and in EAS.
3. **One iOS client** for the bundle id `chat.ansari.app`. Its client id is
   `GOOGLE_IOS_CLIENT_ID` on apps/auth and `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` in EAS.
4. **One Android client per signing key** for the package `chat.ansari.app`, each with that
   key's SHA-1. There are three keys:
   - the EAS development keystore (`eas credentials`, Android, development);
   - the upload key;
   - **the Play App Signing key** (Play Console → App integrity). It is the one installs from
     the Play Store are signed with. Without its client, Google sign-in from a Play install
     fails, and it fails exactly like a dismissed sheet, so nothing else reveals it.

   All their client ids go, as a comma list, into `GOOGLE_ANDROID_CLIENT_ID` on apps/auth.
   The app itself needs no Android id.

## 2. Apple Developer

1. **The App ID** `chat.ansari.app`: enable the **Sign in with Apple** capability (as the
   primary App ID). EAS syncs capabilities when it manages the credentials; check it is on
   before the first iOS build with `EXPO_PUBLIC_APPLE_SIGN_IN=true`.
2. **A Services ID** for the web (Identifiers → Services IDs), with Sign in with Apple
   enabled and configured against the App ID above:
   - **Domains and subdomains**: each host that serves the web app (staging's, production's),
     registered and verified;
   - **Return URLs**: one per web origin, of the form `https://<that host>/auth/apple`. The
     web app gives Apple this exact URL; the web container answers it with a page that
     only closes itself;
   - its identifier is `APPLE_CLIENT_ID` on apps/auth and `EXPO_PUBLIC_APPLE_SERVICES_ID` on
     the web service.
   Apple accepts only https origins, so a plain-http local stack shows no Apple button.
3. **The private email relay** (Services → Sign in with Apple for Email Communication):
   register the domain and the address the reset email is sent from. Otherwise reset emails
   to "Hide My Email" addresses are dropped, and a person who signed up with Apple cannot set
   a password (the only way to their account on Android).
4. **The bundle id for tokens from the iPhone sheet** is `APPLE_APP_BUNDLE_IDENTIFIER` on
   apps/auth (`chat.ansari.app`). Keep it to one id: revocation from the iPhone uses only the
   first, and apps/auth warns at boot when there are more.
5. **The Sign in with Apple key**, used to disconnect Apple when an account is deleted
   (Apple's account-deletion guidance):
   - Certificates, Identifiers & Profiles → Keys: create a key with **Sign in with Apple**
     enabled, configured with the App ID above;
   - download the `.p8` file. Apple offers it **once**: keep it in the team's password
     manager, and revoke the key there if it ever leaks;
   - note the key's **Key ID** and the team's **Team ID**;
   - set `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` (the `.p8` content, with real
     or `\n` line breaks) on apps/auth, in each environment that offers Apple. Staging and
     production may share one key or have one each.
   - **To rotate it:** create a new key, set the three values to it, check the boot log
     (below), then revoke the old key at Apple.

## 3. Where each value goes, per environment

| Where | Variables |
|---|---|
| apps/auth (the `auth` service) | `GOOGLE_CLIENT_ID`, `GOOGLE_IOS_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID`, `APPLE_CLIENT_ID`, `APPLE_APP_BUNDLE_IDENTIFIER`; for revocation `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` |
| The web service (build arguments) | `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_APPLE_SERVICES_ID` (with the two URLs it already has) |
| The EAS environment (`development`, `preview`, `production`) | All four: `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_APPLE_SIGN_IN` (`true`) and `EXPO_PUBLIC_APPLE_SERVICES_ID` (the native app does not read the Services ID; it is set so each EAS environment holds the same four as the spec asks) |

- **Guideline 4.8:** `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` without `EXPO_PUBLIC_APPLE_SIGN_IN=true`
  fails the app's build config, for every build. Set both or neither.
- The web service never needs the two iOS-only values; its image does not take them.
- **Disconnecting Apple on the web** needs the web app's origin in apps/auth's `CORS_ORIGIN`
  (it already is, for sign-in). A web revoke whose `Origin` is not listed is refused with 400,
  and the app then deletes the account as before, **without** disconnecting Apple and without
  saying so (`lib/auth/delete-with-apple.ts`). Nothing else shows the gap.
- The `EXPO_PUBLIC_*` values are baked in at build time: a change needs a new web build, or a
  new EAS build. An over-the-air update cannot deliver this feature to a binary built
  without it.

**Check apps/auth's boot log** after setting the values:
- a half-configured provider logs one warning naming the missing variable, and that provider
  stays off;
- revocation logs one warning naming the variables at fault when it is off for a reason (a
  partial set, an invalid key, or Apple sign-in not configured). No such warning means
  revocation is on;
- no warning ever contains a value.

## 4. Release order

apps/auth first (inert until its ids are set), then the web build, then the store builds. The
iOS build ships Google and Apple together, never Google alone. The release steps and the
owner's checks are in [`RELEASE.md`](../RELEASE.md), "The Google and Apple sign-in release
(#466)".
