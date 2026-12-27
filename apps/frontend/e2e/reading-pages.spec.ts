import { readPages, shows } from './flows/reading-pages';
import { test } from './test';

test('About, Terms and Privacy open by their addresses', ({ app }) => readPages(app));

test('fault: a page that is not served is seen', ({ app }) => {
  app.site.missing.add('/privacy');
  return app.stopsAt(shows('/privacy'), readPages);
});
