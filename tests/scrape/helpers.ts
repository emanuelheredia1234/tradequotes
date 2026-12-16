import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export function fixture(name: string): string {
  return readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");
}

export interface RecordedRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  at: number;
}

export interface FixtureServer {
  origin: string;
  port: number;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/** A local HTTP server on 127.0.0.1 and a random port; every request is recorded before the handler runs. */
export async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, origin: string) => void): Promise<FixtureServer> {
  const requests: RecordedRequest[] = [];
  let origin = "";
  const server = http.createServer((req, res) => {
    requests.push({ path: req.url ?? "/", headers: req.headers, at: Date.now() });
    handler(req, res, origin);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A port that nothing listens on: bound once, then released. */
export async function closedPort(): Promise<number> {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}
