/**
 * Local Demo Server
 * Express-based web interface for Repo Bootcamp
 */

import express, { Request, Response } from "express";
import chalk from "chalk";
import helmet from "helmet";
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

import { getIndexHtml } from "./templates.js";
import {
  cancelAllJobs,
  cleanupAllAskCheckouts,
  registerRoutes,
  startJobPruner,
  stopJobPruner,
  type RegisterRoutesOptions,
} from "./routes.js";

const DEFAULT_PORT = 3000;
// Bind to loopback by default so the demo is not reachable from the LAN/VPN.
// CORS only governs browser cross-origin reads, not who can reach the socket,
// so the localhost-only intent must be enforced at the bind address. A
// `--host` override can be wired through this parameter for opt-in exposure.
const DEFAULT_HOST = "127.0.0.1";
// Analysis only observes cancellation between phases, so a model call may keep
// running after shutdown starts. Wait this long for jobs to stop and clean up
// their checkouts before closing the remaining connections.
const DEFAULT_SHUTDOWN_JOB_GRACE_MS = 3_000;
// Hard deadline so a stuck cleanup never forces a supervisor to SIGKILL us.
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

/** Bounds for the SIGINT/SIGTERM shutdown sequence. */
export interface ShutdownOptions {
  /** How long to wait for running analyses to observe cancellation. */
  jobGraceMs?: number;
  /** Deadline after which the process exits even if cleanup is still pending. */
  timeoutMs?: number;
}

function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
    const done = (): void => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

function getNonceDirective(res: ServerResponse): string {
  if (!("locals" in res)) {
    throw new Error("CSP nonce is unavailable");
  }
  const locals = res.locals;
  if (
    typeof locals !== "object" ||
    locals === null ||
    !("cspNonce" in locals) ||
    typeof locals.cspNonce !== "string"
  ) {
    throw new Error("CSP nonce is unavailable");
  }
  return `'nonce-${locals.cspNonce}'`;
}

/**
 * Create Express app
 */
export function createApp(options: RegisterRoutesOptions = {}): express.Application {
  const app = express();
  app.use((_req, res, next) => {
    res.locals.cspNonce = randomBytes(32).toString("base64");
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", (_req, res) => getNonceDirective(res)],
          scriptSrcAttr: ["'none'"],
          styleSrc: ["'self'", (_req, res) => getNonceDirective(res)],
          styleSrcAttr: ["'none'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          // This server uses HTTP; Safari otherwise upgrades local requests to HTTPS.
          upgradeInsecureRequests: null,
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(express.json({ limit: "1mb", strict: false }));

  // CORS for local development — restrict to localhost origins only
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const allowedOriginPattern = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
    if (origin && allowedOriginPattern.test(origin)) {
      res.header("Access-Control-Allow-Origin", origin);
    }
    res.header("Access-Control-Allow-Headers", "Content-Type");
    res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    // Basic security headers
    res.header("X-Content-Type-Options", "nosniff");
    res.header("X-Frame-Options", "DENY");
    if (req.method === "OPTIONS") {
      res.sendStatus(200);
      return;
    }
    next();
  });

  // Serve static HTML
  app.get("/", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    res.send(getIndexHtml(res.locals.cspNonce));
  });

  // Browsers request this automatically for the standalone demo page. Return
  // an explicit empty response so the console stays clean without adding an
  // asset or changing the committed Terminal Readout design.
  app.get("/favicon.ico", (_req: Request, res: Response) => {
    res.sendStatus(204);
  });

  registerRoutes(app, options);

  return app;
}

/**
 * Start the server
 */
export function startServer(
  port: number = DEFAULT_PORT,
  host: string = DEFAULT_HOST,
  options: RegisterRoutesOptions = {},
  shutdownOptions: ShutdownOptions = {}
): ReturnType<express.Application["listen"]> {
  const jobGraceMs = shutdownOptions.jobGraceMs ?? DEFAULT_SHUTDOWN_JOB_GRACE_MS;
  const timeoutMs = shutdownOptions.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const app = createApp(options);

  const server = app.listen(port, host, (error?: Error) => {
    // Express reports a failed bind through this same callback.
    if (error) {
      const inUse = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      console.error(
        chalk.red(
          inUse
            ? `Port ${port} is already in use. Stop the other program or pick another port with --port.`
            : `Could not start the web server: ${error.message}`
        )
      );
      process.exit(1);
      return;
    }
    // Port 0 asks the system for a free port, so report the one it gave.
    const address = server.address();
    const boundPort = typeof address === "object" && address ? address.port : port;
    startJobPruner();
    console.log(chalk.bold.cyan("\n=== Repo Bootcamp Web Demo ===\n"));
    console.log(
      chalk.white(`Server running at: ${chalk.underline(`http://localhost:${boundPort}`)}`)
    );
    console.log(chalk.gray("\nOpen your browser to analyze a repository.\n"));
    console.log(chalk.gray("Press Ctrl+C to stop the server.\n"));
  });
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> => {
    cleanupPromise ??= cleanupAllAskCheckouts();
    return cleanupPromise;
  };
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    removeShutdownHandlers();

    const forceExit = setTimeout(() => {
      console.error("[web] Shutdown timed out; exiting before cleanup finished.");
      process.exit(1);
    }, timeoutMs);
    forceExit.unref();

    // Stop accepting connections; `close` resolves once every socket is gone.
    const closed = server.listening
      ? new Promise<void>((resolve) => server.close(() => resolve()))
      : Promise.resolve();
    server.closeIdleConnections();

    void (async () => {
      // Cancel running analyses so they emit their terminal event (ending SSE
      // streams) and remove their temporary checkouts, but never wait for a
      // whole model run.
      await waitAtMost(cancelAllJobs(), jobGraceMs);
      // Destroy whatever is still open (SSE streams, in-flight requests) so
      // server.close() can complete.
      server.closeAllConnections();
      await closed;
      await cleanup();
    })()
      .catch((error: unknown) => {
        console.error("[web] Shutdown cleanup failed:", error);
      })
      .finally(() => {
        clearTimeout(forceExit);
        process.exit(0);
      });
  };
  const removeShutdownHandlers = (): void => {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  server.on("close", () => {
    stopJobPruner();
    removeShutdownHandlers();
    void cleanup();
  });

  return server;
}
