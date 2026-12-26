import { ask, CITED, FINISHED } from './flows/ask';
import { test } from './test';

test('a first question: the card, an answer as it is written, its source', ({ app }) => ask(app));

test('fault: a stream that ends with no `done` is not a finished answer', ({ app }) =>
  app.stopsAt(FINISHED, () => ask(app, (answer) => answer.cutOff())));

test('fault: a stream that stays open is not a finished answer', ({ app }) =>
  app.stopsAt(FINISHED, () => ask(app, () => {})));

test('fault: an answer that lost its sources is seen', ({ app }) => {
  app.backend.faults.documents = 'none';
  return app.stopsAt(CITED, ask);
});
