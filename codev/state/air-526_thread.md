# air-526: sign-in sheet order, and the Apple button's look

## 2026-12-22: implement
- Order: Apple then Google in the iOS app only (`Platform.OS === 'ios'`, so Safari on an iPhone counts as web);
  Google then Apple on the web; Android has Google alone. `AuthSheet.tsx` builds each button once and places the
  two by platform, so keyboard and screen-reader order follow by construction (DOM/tree order, no `order` style).
- Google's busy spinner on the web used to come last, so under the new order it would have landed below Apple's
  button. It now stays directly under Google's. The shared provider note stays last.
- Owner ruling app-1 (issue comment): by day the Apple button is white with a black outline, mark and label.
  Night is unchanged. No wording, catalogue, `lib/auth/providers` or `offeredProviders` change.
- arch.md, the runbook and self-hosting.md state neither the old order nor the old look; nothing to fix there.
