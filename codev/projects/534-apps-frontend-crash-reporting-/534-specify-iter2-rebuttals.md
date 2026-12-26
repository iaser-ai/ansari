# Answers to the spec review, round 2

The specification was revised once, with these and the additions of the architect and the security architect. The owner decided during the round: no native code.

## Codex (REQUEST_CHANGES)

- **The old plan and the working tree show the first design: agreed.** The spec lists what is removed. The plan is written anew in the next phase.
- **Open decisions: agreed.** The callback is a rejected approach now. The device's details and the privacy words stay with the owner, and no work starts before them.
- **Enforcement in the project: agreed.** The table names every field, kept paths included. A failed proof stops every tester build. The text is planted in messages, causes, and names and values of extra data. The comparison script is run on the real project first.
- **Development builds and updates: agreed.** Such a build reports nothing whatever it runs; the update channel is asked too. An update turns reporting off by a constant outside the fingerprint, which a test holds. Checks use a local stand-in for the update server.
- **The old app's files: agreed.** Marker, retries and the control before and after are in the spec. A stand-in for the old app does not count.
- **One tag for a chain of errors: agreed.** The thrown error's code first, then the nearest cause's.
- **Cuts:** the old checks go. The scratch project stays, as the security architect asked for it; it blocks nothing.

## Gemini (REQUEST_CHANGES)

- **The rules' table: agreed**, all of `user`, exact patterns for the filter, and the fields that are kept on purpose.
- **A name with a space: answered** in the source of Sentry's rule language, which takes it in quotes. Still read back from a stored report.
- **How JavaScript deletes files: agreed.** `expo-file-system`, which the app has through Expo, with synchronous calls. A missing folder counts as deleted. Android's own automatic start is off in the SDK's manifest.
- **What the SDK's Expo part writes on the scope, two jobs for an update, header names, the pin: agreed.**
- **Cut P12: partly.** It stays for information, since the security architect asked what happens then.

## Claude (REQUEST_CHANGES)

- **The means of the deletion, the new app's own reports, the list of what is removed, the web's changes, P15, the patterns of the filter, the development build, P4 split from the live proof, one real run of the script: agreed**, all in the spec.
- **A project of its own for the phones: not taken**, by the architect. The phones' JavaScript reports would share it with the native crashes, so the tag would be needed there too. The reason is in the spec.
- **The fixture detects and does not prevent; the appendix is a measurement: agreed**, both said.
