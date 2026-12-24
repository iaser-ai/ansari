# pir-319: create and share a read-only conversation link

## Plan
- The API already snapshots a thread, but returns a relative `share_url`. Plan: absolute URL from `FRONTEND_URL` on `apps/api`, required in production; delete the unused duplicate `POST /api/v2/share/[id]`.
- Legacy web and the released mobile app read only `id` from the create response, so making `share_url` absolute does not affect them.
- The link is created on one tap and copied or shared on the next: browsers tie the clipboard and share panel to a recent tap, which a network request can outlast.
- Found: react-native-web's `Share` passes `navigator.share`'s rejection through, so cancelling the browser panel shows "Sharing is unavailable" today. To be fixed here.
- Found: `robots.txt` hides `/chat/` but not `/share/`. Raised as a plan question.
