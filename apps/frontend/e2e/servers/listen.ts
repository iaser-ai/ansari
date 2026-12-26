import { createServer, type RequestListener } from 'node:http';

/** Serves on this machine only. Resolves with what closes it, open streams included. */
export function listen(what: string, port: number, handler: RequestListener): Promise<() => Promise<void>> {
  const server = createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE'
          ? new Error(`Port ${port}, for ${what}, is taken. Stop what is using it and run again.`)
          : error,
      );
    });
    server.listen(port, '127.0.0.1', () => {
      resolve(
        () =>
          new Promise((closed) => {
            server.close(() => closed());
            server.closeAllConnections();
          }),
      );
    });
  });
}
