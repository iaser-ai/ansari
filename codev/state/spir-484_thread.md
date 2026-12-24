# spir-484: ask for agreement to the terms (#484)

## Specify, 2026-12-24

- No spec existed, so this one starts from the issue. The owner ruled that it ships before the new
  app launches, web first.
- The issue's owner choices are D1 to D7 in the spec, each with a recommendation. Three are not in
  the issue's list and came out of reading the code:
  - Guests are real accounts with JWTs, so "signed in" has to say whether it includes them (D3).
  - The step covers the rail, which holds the only in-app account deletion (D4).
  - The app bundles the terms text, so an app and server on different versions could record agreement
    to text nobody saw. The app shows the step only when the versions match, and D5 asks for a
    check on the POST.
- Recommended shape: the app stays mounted and covered. Unmounting would lose a typed question,
  because the composer's text lives in the component.
