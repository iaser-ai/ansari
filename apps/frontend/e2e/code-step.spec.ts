import { ASKED, proveAddress, REFUSED } from './flows/code-step';
import { test } from './test';

test('signing up asks for the code that was mailed, and only the right one signs in', ({ app }) => proveAddress(app));

test('fault: a step that never comes is seen', ({ app }) => {
  app.backend.faults.code = 'never asked';
  return app.stopsAt(ASKED, proveAddress);
});

test('fault: a service that takes any code is seen', ({ app }) => {
  app.backend.faults.code = 'any taken';
  return app.stopsAt(REFUSED, proveAddress);
});
