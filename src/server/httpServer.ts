import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  AnalysisJobResponseSchema,
  HealthResponseSchema,
  IdempotencyKeySchema,
  type AnalysisJobResponse,
  type ApiErrorBody,
} from "../contracts/analysis.js";
import { EngineError, isEngineError } from "../contracts/errors.js";
import { computeBytesSha256 } from "../contracts/script.js";
import { runDeterministicAnalysis } from "../engine/analyzeScript.js";
import { createSqliteJobStore, type AnalysisJobStore } from "./jobStore.js";

export const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024; // 5 MiB

export interface ScenarioEngineServerOptions {
  dbPath?: string;
  jobStore?: AnalysisJobStore;
}

export interface ScenarioEngineServerHandle {
  server: Server;
  jobStore: AnalysisJobStore;
  close(): Promise<void>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function sendError(res: ServerResponse, error: EngineError): void {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
  };
  sendJson(res, error.statusCode, body);
}

async function readRawBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > maxBytes) {
      throw new EngineError(
        "PAYLOAD_TOO_LARGE",
        `Request body exceeds maximum allowed size (${maxBytes} bytes)`,
      );
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

function generateJobId(): string {
  return `ANL_${randomBytes(6).toString("hex").toUpperCase()}`;
}

export function createScenarioEngineServer(
  options: ScenarioEngineServerOptions = {},
): ScenarioEngineServerHandle {
  const ownsStore = !options.jobStore;
  const jobStore = options.jobStore ?? createSqliteJobStore(options.dbPath);

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = parsedUrl.pathname;

      if (method === "GET" && pathname === "/api/health") {
        const health = HealthResponseSchema.parse({
          status: "ok",
          engine: "script-intelligence",
          schemaVersion: "script-intelligence-v1",
          backend: "deterministic",
        });
        sendJson(res, 200, health);
        return;
      }

      if (method === "POST" && pathname === "/api/v1/analyses") {
        const rawKey = req.headers["idempotency-key"];
        const keyCandidate = Array.isArray(rawKey) ? rawKey[0] : rawKey;
        const keyParsed = IdempotencyKeySchema.safeParse(keyCandidate);
        if (!keyParsed.success) {
          throw new EngineError(
            "INVALID_INPUT",
            "Missing or invalid Idempotency-Key header",
          );
        }
        const idempotencyKey = keyParsed.data;

        const rawBody = await readRawBody(req, MAX_JSON_BODY_BYTES);
        let jsonBody: unknown;
        try {
          jsonBody = JSON.parse(rawBody.toString("utf8"));
        } catch {
          throw new EngineError("INVALID_INPUT", "Malformed JSON request body");
        }

        const requestHash = computeBytesSha256(rawBody);
        const cached = jobStore.findByIdempotencyKey(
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
          idempotencyKey,
          status: "succeeded",
          advisoryOnly: true,
          createdAt: now,
          updatedAt: now,
          report,
          error: null,
        });

        const stored = jobStore.saveCompletedJob(job, requestHash);
        sendJson(res, 200, stored);
        return;
      }

      const jobMatch = pathname.match(/^\/api\/v1\/analyses\/([^/]+)$/);
      if (method === "GET" && jobMatch?.[1]) {
        const jobId = decodeURIComponent(jobMatch[1]);
        const found = jobStore.findByJobId(jobId);
        if (!found) {
          throw new EngineError("NOT_FOUND", `Analysis job ${jobId} not found`);
        }
        sendJson(res, 200, found);
        return;
      }

      throw new EngineError("NOT_FOUND", `Route ${method} ${pathname} not found`);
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
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      });
      if (ownsStore) {
        jobStore.close();
      }
    },
  };
}
