// `GET /health`: 200 only once the auth database answers `select 1`, so a
// deploy is not marked healthy while its database is unreachable.
import { pingDatabase, type Db } from '@ansari/auth';
import type { Request, Response } from 'express';

import type { ReportServerError } from '../server-errors';

export function health(db: Db, reportServerError: ReportServerError) {
  return async (_req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    try {
      await pingDatabase(db);
      res.status(200).json({ status: 'ok' });
    } catch (err) {
      // Logged `{name, code}` only: the raw driver error can carry connection details.
      reportServerError('health', err, 'health: auth database unreachable');
      res.status(503).json({ status: 'unavailable' });
    }
  };
}
