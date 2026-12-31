# air-635: update-permissions for a live service key (issue #635)

- `service-keys.ts update-permissions <service> --key <id> [--confirm <id>]` sets a live key's permissions to its service's current `SERVICES` entry, through the plugin's `updateApiKey`. No permission list is taken.
- Guards: own service's key only, revoked refused, two steps bound to the key's id, no-op when already equal (order ignored; exit 2, as every run that writes nothing).
- The plugin's `updateApiKey` answers success with the row it had read when its update matches no row. The command compares the returned permissions and refuses instead of reporting and recording a write that did not happen; tested with a trigger that skips the update.
- Found while writing the runbook: the verify route requires a service's WHOLE registry entry, so growing `ansari-mcp` or `api` refuses their live keys from the deploy on. The runbook says not to grow either until that route changes. On this base the WhatsApp exchange also builds its set from the entry; PR #525 makes it name `mint` alone, which is what makes the runbook's order safe for `remap`.
- Each guard was removed in turn and its test failed; restored.
- For PR #525: its runbook section asks for a rotation to get `remap`; once this lands, `update-permissions` replaces that step.
- PR #636. Three reviews: gemini APPROVE, codex COMMENT, claude COMMENT. Fixed: the runbook and arch.md now name the WhatsApp exchange among the routes that take the whole entry; the success check reads permissions in either form the plugin may answer with, so a real write is never reported as failed and left unrecorded.
- Left as is: a revocation landing between the command's read and its write leaves a revoked key with new permissions. The write never touches `enabled`, so the key stays refused.
