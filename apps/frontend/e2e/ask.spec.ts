import { AGREED, AS_ASKED, ask, CITED, FINISHED } from './flows/ask';
import { test } from './test';

test('a first question: the card, an answer as it is written, its source', ({ app }) => ask(app));

test('fault: a question that is changed on its way is seen', async ({ app }) => {
  await app.page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) =>
      real(input, typeof init?.body === 'string' && 'message' in JSON.parse(init.body) ? { ...init, body: '{"message":"Something else"}' } : init);
  });
  await app.stopsAt(AS_ASKED, ask);
});

test('fault: an agreement recorded only after the question is seen', ({ app }) => {
  app.backend.faults.terms = 'late';
  return app.stopsAt(AGREED, ask);
});

test('fault: a stream that ends with no `done` is not a finished answer', ({ app }) =>
  app.stopsAt(FINISHED, () => ask(app, (answer) => answer.cutOff())));

test('fault: a stream that stays open is not a finished answer', ({ app }) =>
  app.stopsAt(FINISHED, () => ask(app, () => {})));

test('fault: an answer that lost its sources is seen', ({ app }) => {
  app.backend.faults.documents = 'none';
  return app.stopsAt(CITED, ask);
});
