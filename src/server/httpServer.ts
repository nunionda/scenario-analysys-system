import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  AnalysisJobIdSchema,
  AnalysisJobResponseSchema,
  HealthResponseSchema,
  IdempotencyKeySchema,
  type AnalysisJobResponse,
  type ApiErrorBody,
} from "../contracts/analysis.js";
import { EngineError, isEngineError } from "../contracts/errors.js";
import { computeBytesSha256, ProjectIdSchema } from "../contracts/script.js";
import { runDeterministicAnalysis } from "../engine/analyzeScript.js";
import { createSqliteJobStore, type AnalysisJobStore } from "./jobStore.js";

export const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_BIND_HOST = "127.0.0.1";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface ScenarioEngineServerOptions {
  dbPath?: string;
  jobStore?: AnalysisJobStore;
  /**
   * Optional shared BFF service bearer token.
   * Mandatory whenever binding to a non-loopback interface.
   */
  serviceToken?: string;
}

export interface StartServerOptions extends ScenarioEngineServerOptions {
  host?: string;
  port?: number;
}

/**
 * Public handle returned by `startScenarioEngineServer`.
 * Intentionally does NOT expose raw `node:http.Server` so callers cannot bypass
 * the fail-closed non-loopback serviceToken bind guard.
 */
export interface StartedScenarioEngineServer {
  host: string;
  port: number;
  baseUrl: string;
  jobStore: AnalysisJobStore;
  close(): Promise<void>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(
  res: ServerResponse,
  error: EngineError,
  extraHeaders: Record<string, string> = {},
): void {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
  };
  sendJson(res, error.statusCode, body, extraHeaders);
}

function getHeaderSingle(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function verifyBearerToken(
  req: IncomingMessage,
  expectedToken: string | undefined,
): void {
  if (!expectedToken) return;
  const auth = getHeaderSingle(req, "authorization")?.trim() ?? "";
  if (!auth.startsWith("Bearer ")) {
    throw new EngineError("UNAUTHORIZED", "Valid Bearer service token is required");
  }
  const provided = auth.slice("Bearer ".length).trim();
  const providedDigest = createHash("sha256").update(provided).digest();
  const expectedDigest = createHash("sha256").update(expectedToken).digest();
  if (!timingSafeEqual(providedDigest, expectedDigest)) {
    throw new EngineError("UNAUTHORIZED", "Invalid Bearer service token");
  }
}

function assertJsonContentType(req: IncomingMessage): void {
  const rawCt = getHeaderSingle(req, "content-type") ?? "";
  const mediaType = rawCt.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    throw new EngineError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json",
    );
  }
}

/**
 * Reads request body with immediate early rejection on oversized `Content-Length`
 * or streaming byte limit exceeding `maxBytes`, pausing the request stream immediately
 * so the server sends 413 JSON + `Connection: close` without waiting for client EOF.
 */
async function readBoundedBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<{ exceeded: true } | { exceeded: false; buffer: Buffer }> {
  const rawLen = getHeaderSingle(req, "content-length");
  if (rawLen !== undefined) {
    const parsedLen = Number.parseInt(rawLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      req.pause();
      return { exceeded: true };
    }
  }

  return await new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.pause();
        resolveBody({ exceeded: true });
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      resolveBody({ exceeded: false, buffer: Buffer.concat(chunks) });
    };

    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    };

    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
  });
}

function generateJobId(): string {
  return `ANL_${randomBytes(6).toString("hex").toUpperCase()}`;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/**
 * Internal server builder — not exported publicly so all network bindings must pass
 * through `startScenarioEngineServer`'s fail-closed trust-boundary guard.
 */
function buildInternalEngineServer(
  options: ScenarioEngineServerOptions = {},
): { server: Server; jobStore: AnalysisJobStore; close(): Promise<void> } {
  const ownsStore = !options.jobStore;
  const jobStore = options.jobStore ?? createSqliteJobStore(options.dbPath);
  const serviceToken =
    options.serviceToken ?? process.env.SCENARIO_ENGINE_SERVICE_TOKEN;

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const rawUrl = req.url ?? "/";
      const queryIndex = rawUrl.indexOf("?");
      const rawPathname =
        queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);

      if (method === "GET" && rawPathname === "/api/health") {
        const health = HealthResponseSchema.parse({
          status: "ok",
          engine: "script-intelligence",
          schemaVersion: "script-intelligence-v1",
          backend: "deterministic",
        });
        sendJson(res, 200, health);
        return;
      }

      if (method === "POST" && rawPathname === "/api/v1/analyses") {
        verifyBearerToken(req, serviceToken);
        assertJsonContentType(req);

        const keyCandidate = getHeaderSingle(req, "idempotency-key");
        const keyParsed = IdempotencyKeySchema.safeParse(keyCandidate);
        if (!keyParsed.success) {
          throw new EngineError(
            "INVALID_INPUT",
            "Missing or invalid Idempotency-Key header",
          );
        }
        const idempotencyKey = keyParsed.data;

        const bodyResult = await readBoundedBody(req, MAX_JSON_BODY_BYTES);
        if (bodyResult.exceeded) {
          sendError(
            res,
            new EngineError(
              "PAYLOAD_TOO_LARGE",
              `Request body exceeds maximum allowed size (${MAX_JSON_BODY_BYTES} bytes)`,
            ),
            { Connection: "close" },
          );
          res.once("finish", () => {
            res.socket?.end();
          });
          return;
        }

        let jsonBody: unknown;
        try {
          jsonBody = JSON.parse(bodyResult.buffer.toString("utf8"));
        } catch {
          throw new EngineError("INVALID_INPUT", "Malformed JSON request body");
        }

        const headerProjectId = getHeaderSingle(
          req,
          "x-marionette-project-id",
        )?.trim();
        const bodyProjectId =
          typeof jsonBody === "object" &&
          jsonBody !== null &&
          "projectId" in jsonBody &&
          typeof (jsonBody as { projectId?: unknown }).projectId === "string"
            ? (jsonBody as { projectId: string }).projectId
            : "";

        const projectParsed = ProjectIdSchema.safeParse(bodyProjectId);
        if (!projectParsed.success) {
          throw new EngineError(
            "INVALID_INPUT",
            "Invalid or missing canonical projectId",
          );
        }
        const projectId = projectParsed.data;

        if (headerProjectId && headerProjectId !== projectId) {
          throw new EngineError(
            "INVALID_INPUT",
            "X-Marionette-Project-Id header does not match request projectId",
          );
        }

        const requestHash = computeBytesSha256(bodyResult.buffer);
        const cached = jobStore.findByProjectIdempotencyKey(
          projectId,
          idempotencyKey,
          requestHash,
        );
        if (cached) {
          sendJson(res, 200, cached);
          return;
        }

        const now = new Date().toISOString();
        const report = runDeterministicAnalysis(
          jsonBody as Parameters<typeof runDeterministicAnalysis>[0],
        );

        const job: AnalysisJobResponse = AnalysisJobResponseSchema.parse({
          jobId: generateJobId(),
          projectId,
          idempotencyKey,
          status: "succeeded",
          advisoryOnly: true,
          requiresHumanReview: true,
          createdAt: now,
          updatedAt: now,
          report,
          error: null,
        });

        const stored = jobStore.saveCompletedJob(job, requestHash);
        sendJson(res, 200, stored);
        return;
      }

      const jobMatch = rawPathname.match(/^\/api\/v1\/analyses\/([^/]+)$/);
      if (method === "GET" && jobMatch?.[1]) {
        verifyBearerToken(req, serviceToken);

        const headerProjectId = getHeaderSingle(
          req,
          "x-marionette-project-id",
        )?.trim();
        const projectParsed = ProjectIdSchema.safeParse(headerProjectId);
        if (!projectParsed.success) {
          throw new EngineError(
            "INVALID_INPUT",
            "Missing or invalid X-Marionette-Project-Id header",
          );
        }

        let decodedJobId: string;
        try {
          decodedJobId = decodeURIComponent(jobMatch[1]);
        } catch {
          throw new EngineError("INVALID_INPUT", "Malformed jobId encoding");
        }

        const jobIdParsed = AnalysisJobIdSchema.safeParse(decodedJobId);
        if (!jobIdParsed.success) {
          throw new EngineError("INVALID_INPUT", "Invalid canonical jobId format");
        }

        const found = jobStore.findByProjectAndJobId(
          projectParsed.data,
          jobIdParsed.data,
        );
        if (!found) {
          throw new EngineError("NOT_FOUND", "Analysis job not found");
        }
        sendJson(res, 200, found);
        return;
      }

      throw new EngineError("NOT_FOUND", "Route not found");
    } catch (error) {
      if (isEngineError(error)) {
        sendError(res, error);
        return;
      }
      sendError(
        res,
        new EngineError(
          "ENGINE_UNAVAILABLE",
          "Internal analysis engine failure",
        ),
      );
    }
  });

  return {
    server,
    jobStore,
    async close(): Promise<void> {
      try {
        if (server.listening) {
          await new Promise<void>((resolveClose, rejectClose) => {
            server.close((err) => {
              if (err) rejectClose(err);
              else resolveClose();
            });
          });
        }
      } finally {
        if (ownsStore) {
          jobStore.close();
        }
      }
    },
  };
}

/**
 * Only public HTTP server entrypoint.
 * Enforces fail-closed trust-boundary rules: defaults to loopback (`127.0.0.1`),
 * and refuses non-loopback bindings unless `serviceToken` is configured.
 */
export async function startScenarioEngineServer(
  options: StartServerOptions = {},
): Promise<StartedScenarioEngineServer> {
  const host = options.host ?? DEFAULT_BIND_HOST;
  const port = options.port ?? 0;
  const effectiveToken =
    options.serviceToken ?? process.env.SCENARIO_ENGINE_SERVICE_TOKEN;

  if (!isLoopbackHost(host) && !effectiveToken) {
    throw new EngineError(
      "INVALID_INPUT",
      "Non-loopback bind host requires serviceToken (SCENARIO_ENGINE_SERVICE_TOKEN)",
    );
  }

  const handle = buildInternalEngineServer(options);
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      handle.server.once("error", rejectListen);
      handle.server.listen(port, host, () => {
        handle.server.off("error", rejectListen);
        resolveListen();
      });
    });
  } catch (error) {
    await handle.close();
    throw error;
  }

  const addr = handle.server.address() as AddressInfo;
  const boundHost = addr.address.includes(":") ? `[${addr.address}]` : addr.address;
  return {
    host: addr.address,
    port: addr.port,
    baseUrl: `http://${boundHost}:${addr.port}`,
    jobStore: handle.jobStore,
    close: handle.close,
  };
}
