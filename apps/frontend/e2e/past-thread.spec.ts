import { LOADED, openPastThread } from './flows/past-thread';
import { test } from './test';

test('a past conversation opens from the sidebar', ({ app }) => openPastThread(app));

test('fault: a conversation that does not load is seen', ({ app }) => {
  app.backend.faults.thread = 'fail';
  return app.stopsAt(LOADED, openPastThread);
});
