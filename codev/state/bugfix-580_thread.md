# bugfix-580: the apps/auth test helper listened on every interface

## Investigate
- `apps/auth/tests/helpers/service.ts` called `app.listen(0, cb)` with no host; the tests dial `127.0.0.1`. On macOS a server bound to `127.0.0.1` on the same port takes those calls, whether it bound before the service or after.
- Correction to the issue's picture: the kernel does not cause this by itself. With 4,000 port-0 listeners held in one process and 4,000 more opened in another (seven address combinations), no port was given out twice. The other server must ask for that port by number. It can do so while the service is already running.
- Fingerprint: a server answering 404, placed on `127.0.0.1` at the port of the first service each file starts, gives exactly the recorded failures. `legacy-users-contract.test.ts`: 31 of 58 (#580). `layer.test.ts`: 26 of 35 (#415), both today and at #415's own revision, which passes 35 of 35 without it.
- Not known: which program was on the port in either incident.

## Fix
- The helper binds `127.0.0.1` and rejects on a listen error (Express hands that error to the listen callback, which ignored it). `boot.test.ts` starts its listener through the helper's `serveApp`.
- `tests/service-helper.test.ts`: both tests fail without the fix on macOS. On Linux the kernel refuses the shared port either way, so the second one passes there without the fix too.
- Left alone: `apps/auth/scripts/probes/exchange-outage-probe.ts` listens the same way. It is a hand-run script, outside this issue's tests-only scope.

## PR
- PR #581 closes #580 and #415. Three reviews, all APPROVE; no code change after them. Two optional comment suggestions were left out.
- The owner approved the merge (relayed 2026-12-26T19:58Z).
