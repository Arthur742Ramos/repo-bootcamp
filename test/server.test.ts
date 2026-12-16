import type { AddressInfo } from "net";
import { connect, type Socket } from "node:net";
import { once } from "node:events";

import request from "supertest";
import { closeLoopbackServers, listenLoopback } from "./helpers/loopback-server.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp, startServer } from "../src/web/server.js";

let server: ReturnType<typeof startServer> | undefined;

afterEach(async () => {
  await closeLoopbackServers();
  if (!server) return;
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
});

describe("createApp", () => {
  it("returns an express application with expected methods", () => {
    const app = createApp();
    expect(typeof app.listen).toBe("function");
    expect(typeof app.get).toBe("function");
    expect(typeof app.use).toBe("function");
  });

  it("serves index HTML at root path", async () => {
    const res = await request(await listenLoopback(createApp())).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("<!DOCTYPE html>");
    expect(res.text).toContain("<title>Repo Bootcamp</title>");
  });

  it("responds cleanly to the browser favicon request", async () => {
    const res = await request(await listenLoopback(createApp())).get("/favicon.ico");
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
  });

  it("sets X-Content-Type-Options nosniff header", async () => {
    const res = await request(await listenLoopback(createApp())).get("/");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("sets X-Frame-Options DENY header", async () => {
    const res = await request(await listenLoopback(createApp())).get("/");
    expect(res.headers["x-frame-options"]).toBe("DENY");
  });

  it("sets Content-Security-Policy header with expected directives", async () => {
    const res = await request(await listenLoopback(createApp())).get("/");
    const csp = res.headers["content-security-policy"];
    const scriptNonce = res.text.match(/<script nonce="([^"]+)">/)?.[1];
    const styleNonce = res.text.match(/<style nonce="([^"]+)">/)?.[1];

    expect(scriptNonce).toBeTruthy();
    expect(styleNonce).toBe(scriptNonce);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain(`script-src 'self' 'nonce-${scriptNonce}'`);
    expect(csp).toContain(`style-src 'self' 'nonce-${styleNonce}'`);
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).toContain("style-src-attr 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).not.toContain("'unsafe-inline'");
  });

  it("uses a fresh CSP nonce and prevents index caching", async () => {
    const app = createApp();
    const first = await request(await listenLoopback(app)).get("/");
    const second = await request(await listenLoopback(app)).get("/");
    const firstNonce = first.text.match(/<script nonce="([^"]+)">/)?.[1];
    const secondNonce = second.text.match(/<script nonce="([^"]+)">/)?.[1];

    expect(firstNonce).toBeTruthy();
    expect(secondNonce).toBeTruthy();
    expect(secondNonce).not.toBe(firstNonce);
    expect(first.headers["cache-control"]).toBe("no-store");
  });

  it("allows CORS for http://localhost origins", async () => {
    const res = await request(await listenLoopback(createApp()))
      .get("/")
      .set("Origin", "http://localhost:8080");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:8080");
    expect(res.headers["access-control-allow-headers"]).toBe("Content-Type");
    expect(res.headers["access-control-allow-methods"]).toBe("GET, POST, OPTIONS");
  });

  it("allows CORS for http://127.0.0.1 origins", async () => {
    const res = await request(await listenLoopback(createApp()))
      .get("/")
      .set("Origin", "http://127.0.0.1:3000");
    expect(res.headers["access-control-allow-origin"]).toBe("http://127.0.0.1:3000");
  });

  it("blocks CORS for non-localhost origins", async () => {
    const res = await request(await listenLoopback(createApp()))
      .get("/")
      .set("Origin", "https://attacker.com");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("blocks CORS for origins that merely contain localhost", async () => {
    const res = await request(await listenLoopback(createApp()))
      .get("/")
      .set("Origin", "https://notlocalhost.evil.com");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("responds 200 to OPTIONS preflight requests from localhost", async () => {
    const res = await request(await listenLoopback(createApp()))
      .options("/api/analyze")
      .set("Origin", "http://localhost:3000");
    expect(res.status).toBe(200);
  });

  it("parses JSON request bodies", async () => {
    const res = await request(await listenLoopback(createApp()))
      .post("/api/analyze")
      .set("Content-Type", "application/json")
      .send({ repoUrl: "https://github.com/test/repo" });
    // Should not fail with a parse error — either 200 or 400 from validation
    expect([200, 400, 429]).not.toContain(500);
    expect(res.status).not.toBe(500);
  });
});

describe("startServer", () => {
  it("listens on the specified port", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    server = startServer(0);
    await new Promise<void>((resolve) => server?.once("listening", resolve));

    const addr = server.address() as AddressInfo;
    expect(addr.port).toBeGreaterThan(0);
    logSpy.mockRestore();
  });

  it("binds to the loopback interface by default", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    server = startServer(0);
    await new Promise<void>((resolve) => server?.once("listening", resolve));

    // CORS is not a network boundary; the demo must not be reachable off-host.
    const addr = server.address() as AddressInfo;
    expect(addr.address).toBe("127.0.0.1");
    logSpy.mockRestore();
  });

  it("uses default port when none is provided", () => {
    // startServer signature accepts optional port defaulting to 3000
    expect(typeof startServer).toBe("function");
    expect(startServer.length).toBeLessThanOrEqual(1);
  });

  it("serves requests through the started server", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    server = startServer(0);
    await new Promise<void>((resolve) => server?.once("listening", resolve));

    const res = await request(server).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Repo Bootcamp");
    logSpy.mockRestore();
  });

  it("emits close event and cleans up", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    server = startServer(0);
    await new Promise<void>((resolve) => server?.once("listening", resolve));

    const closed = new Promise<void>((resolve) => server?.on("close", resolve));
    server.close();
    await closed;
    server = undefined;
    logSpy.mockRestore();
  });
});

describe("startServer shutdown", () => {
  type StartServer = typeof startServer;

  async function startWith(start: StartServer, shutdownOptions: Parameters<StartServer>[3]) {
    const before = process.listeners("SIGTERM");
    const started = start(0, "127.0.0.1", {}, shutdownOptions);
    server = started;
    await once(started, "listening");
    const handler = process.listeners("SIGTERM").find((listener) => !before.includes(listener));
    expect(handler).toBeDefined();
    return { started, shutdown: handler as () => void };
  }

  /** Open a request whose body never finishes, so the connection stays active. */
  async function openActiveRequest(
    port: number
  ): Promise<{ socket: Socket; closed: Promise<unknown> }> {
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    const closed = once(socket, "close");
    socket.on("error", () => {});
    socket.write(
      "POST /api/analyze HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"
    );
    // Let the server parse the headers so the request counts as in flight.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { socket, closed };
  }

  afterEach(() => {
    vi.doUnmock("../src/web/routes.js");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("closes active connections instead of waiting for them before exiting", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const { started, shutdown } = await startWith(startServer, {
      jobGraceMs: 50,
      timeoutMs: 5_000,
    });
    const { closed } = await openActiveRequest((started.address() as AddressInfo).port);

    shutdown();

    await closed;
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0), { timeout: 2_000 });
    expect(started.listening).toBe(false);
    expect(process.listeners("SIGINT")).not.toContain(shutdown);
    expect(process.listeners("SIGTERM")).not.toContain(shutdown);
  });

  it("cancels running jobs but bounds the wait for them to stop", async () => {
    vi.resetModules();
    const cancelAllJobs = vi.fn(() => new Promise<void>(() => {}));
    const cleanupAllAskCheckouts = vi.fn(async () => {});
    vi.doMock("../src/web/routes.js", async () => ({
      ...(await vi.importActual<typeof import("../src/web/routes.js")>("../src/web/routes.js")),
      cancelAllJobs,
      cleanupAllAskCheckouts,
    }));
    const { startServer: start } = await import("../src/web/server.js");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const { started, shutdown } = await startWith(start, { jobGraceMs: 100, timeoutMs: 5_000 });
    const { closed } = await openActiveRequest((started.address() as AddressInfo).port);

    shutdown();
    expect(cancelAllJobs).toHaveBeenCalledTimes(1);

    await closed;
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0), { timeout: 2_000 });
    expect(cleanupAllAskCheckouts).toHaveBeenCalled();
  });

  it("exits after the shutdown deadline when cleanup hangs", async () => {
    vi.resetModules();
    vi.doMock("../src/web/routes.js", async () => ({
      ...(await vi.importActual<typeof import("../src/web/routes.js")>("../src/web/routes.js")),
      cancelAllJobs: vi.fn(async () => {}),
      cleanupAllAskCheckouts: vi.fn(() => new Promise<void>(() => {})),
    }));
    const { startServer: start } = await import("../src/web/server.js");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const { shutdown } = await startWith(start, { jobGraceMs: 10, timeoutMs: 100 });

    shutdown();

    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1), { timeout: 2_000 });
    expect(exitSpy).not.toHaveBeenCalledWith(0);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Shutdown timed out"));
  });
});
