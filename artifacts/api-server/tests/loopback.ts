import { createServer, type RequestListener, type Server } from "node:http";

/**
 * Serve an Express app on loopback only, for supertest. Handing supertest the
 * bare app makes it listen on every interface for each request; on a developer
 * machine another program bound to 127.0.0.1 on the same port then receives
 * the request instead, and a test fails with a stray 404.
 */
export function onLoopback(app: RequestListener): Server {
  return createServer(app).listen(0, "127.0.0.1").unref();
}
