import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import {
  computeScenesHash,
  type ScriptSceneRecord,
} from "../contracts/script.js";
import {
  MAX_JSON_BODY_BYTES,
  startScenarioEngineServer,
} from "./httpServer.js";
import { createSqliteJobStore } from "./jobStore.js";

/**
 * Sends a raw HTTP request that tolerates write-side ECONNRESET/EPIPE when the server
 * rejects an oversized body early with 413 + Connection: close, while still asserting
 * receipt of the complete 413 JSON response.
 */
function sendRawHttp(options: {
  port: number;
  path: string;
  method: string;
  headers: Record<string, string>;
  chunks: readonly Buffer[];
  keepOpenWithoutEnd?: boolean;
}): Promise<{ statusCode: number; body: string; connectionHeader: string | undefined }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port,
        path: options.path,
        method: options.method,
        headers: options.headers,
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d: Buffer) => parts.push(d));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(parts).toString("utf8"),
            connectionHeader: res.headers.connection,
          });
        });
      },
    );
    req.on("error", (err) => {
      // Ignore write-side reset after server already initiated early 413 response
      if (!settled && (err as NodeJS.ErrnoException).code !== "ECONNRESET" && (err as NodeJS.ErrnoException).code !== "EPIPE") {
        settled = true;
        reject(err);
      }
    });
    for (const chunk of options.chunks) {
      req.write(chunk);
    }
    if (!options.keepOpenWithoutEnd) {
      req.end();
    }
  });
}

describe("HTTP Adapter Server (Trust Boundary, Early 413, Project Scope, SQLite v2)", () => {
  const SERVICE_TOKEN = "test-bff-secret-token-2026";
  let started: Awaited<ReturnType<typeof startScenarioEngineServer>>;

  const sampleScenesA: ScriptSceneRecord[] = [
    {
      sceneId: "SCN_PILOT_S001",
      sceneNumber: "S001",
      heading: "S#1. 서울 세트장 소품실 - 낮",
      location: "서울 세트장 소품실",
      timeOfDay: "낮",
      characters: ["현우"],
      blocks: [
        { type: "Action", text: "현우가 조심스럽게 문을 연다." },
        { type: "Character", text: "현우" },
        { type: "Dialogue", text: "실장님, 계십니까?" },
      ],
    },
  ];

  const sampleScenesB: ScriptSceneRecord[] = [
    {
      sceneId: "SCN_NOIR_S001",
      sceneNumber: "S001",
      heading: "S#1. 마포대교 북단 - 밤",
      location: "마포대교 북단",
      timeOfDay: "밤",
      characters: ["태오"],
      blocks: [
        { type: "Action", text: "거센 빗줄기가 쏟아진다." },
        { type: "Character", text: "태오" },
        { type: "Dialogue", text: "지금 움직여." },
      ],
    },
  ];

  const validRequestA = {
    projectId: "PRJ_PILOT",
    scriptVersionId: "SCR_PILOT_V1",
    versionNumber: 1,
    title: "오후의 소품실",
    contentHash: computeScenesHash(sampleScenesA),
    profile: "kr_feature" as const,
    scenes: sampleScenesA,
  };

  const validRequestB = {
    projectId: "PRJ_SEOUL_NOIR",
    scriptVersionId: "SCR_NOIR_V1",
    versionNumber: 1,
    title: "한강 야곡",
    contentHash: computeScenesHash(sampleScenesB),
    profile: "kr_feature" as const,
    scenes: sampleScenesB,
  };

  beforeAll(async () => {
    started = await startScenarioEngineServer({
      dbPath: ":memory:",
      serviceToken: SERVICE_TOKEN,
    });
  });

  afterAll(async () => {
    await started.close();
  });

  test("[P2-4] GET /api/health returns ok with full security headers including X-Frame-Options", async () => {
    const res = await fetch(`${started.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  test("[P1-4 & P1-5] refuses non-loopback bind without serviceToken and rejects unauthenticated requests with 401", async () => {
    try {
      await startScenarioEngineServer({ host: "0.0.0.0", dbPath: ":memory:" });
      expect.unreachable("Expected non-loopback bind without token to fail");
    } catch (error) {
      expect(isEngineError(error)).toBe(true);
      if (isEngineError(error)) {
        expect(error.code).toBe("INVALID_INPUT");
      }
    }

    const unauth = await fetch(`${started.baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "unauth-key",
      },
      body: JSON.stringify(validRequestA),
    });
    expect(unauth.status).toBe(401);
    const json = (await unauth.json()) as { error: { code: string } };
    expect(json.error.code).toBe("UNAUTHORIZED");
  });

  test("[P1-5 & P2-1] enforces project-scoped idempotency, blocks cross-project GET, and exposes top-level requiresHumanReview", async () => {
    const sharedKey = "shared-idem-key-001";

    const resA = await fetch(`${started.baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": sharedKey,
        "X-Marionette-Project-Id": "PRJ_PILOT",
      },
      body: JSON.stringify(validRequestA),
    });
    expect(resA.status).toBe(200);
    const jobA = (await resA.json()) as {
      jobId: string;
      projectId: string;
      advisoryOnly: boolean;
      requiresHumanReview: boolean;
    };
    expect(jobA.projectId).toBe("PRJ_PILOT");
    expect(jobA.advisoryOnly).toBe(true);
    expect(jobA.requiresHumanReview).toBe(true);

    const resB = await fetch(`${started.baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": sharedKey,
        "X-Marionette-Project-Id": "PRJ_SEOUL_NOIR",
      },
      body: JSON.stringify(validRequestB),
    });
    expect(resB.status).toBe(200);
    const jobB = (await resB.json()) as { jobId: string; projectId: string };
    expect(jobB.projectId).toBe("PRJ_SEOUL_NOIR");
    expect(jobB.jobId).not.toBe(jobA.jobId);

    const getOwn = await fetch(`${started.baseUrl}/api/v1/analyses/${jobA.jobId}`, {
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "X-Marionette-Project-Id": "PRJ_PILOT",
      },
    });
    expect(getOwn.status).toBe(200);

    const getCross = await fetch(
      `${started.baseUrl}/api/v1/analyses/${jobA.jobId}`,
      {
        headers: {
          Authorization: `Bearer ${SERVICE_TOKEN}`,
          "X-Marionette-Project-Id": "PRJ_SEOUL_NOIR",
        },
      },
    );
    expect(getCross.status).toBe(404);
  });

  test("[P2-4] rejects non-JSON Content-Type (415), malformed percent-encoding (400), and does not echo untrusted paths", async () => {
    const wrongCt = await fetch(`${started.baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "text/plain",
        "Idempotency-Key": "ct-test",
      },
      body: "{}",
    });
    expect(wrongCt.status).toBe(415);

    const badEncode = await fetch(`${started.baseUrl}/api/v1/analyses/%E0%A4%A`, {
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "X-Marionette-Project-Id": "PRJ_PILOT",
      },
    });
    expect(badEncode.status).toBe(400);

    const unknownRoute = await fetch(`${started.baseUrl}/api/v1/secret-probe-xyz`);
    expect(unknownRoute.status).toBe(404);
    const unknownText = await unknownRoute.text();
    expect(unknownText).not.toContain("secret-probe-xyz");
  });

  test("[P1-4 & P2-4] immediately returns 413 JSON + Connection: close for stalled fixed-length AND stalled chunked oversized requests", async () => {
    // 1. Stalled fixed Content-Length > 5 MiB (client sends only 16 bytes and NEVER finishes)
    const fixedEarly = await sendRawHttp({
      port: started.port,
      path: "/api/v1/analyses",
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "fixed-early-413",
        "Content-Length": String(MAX_JSON_BODY_BYTES + 4096),
      },
      chunks: [Buffer.from('{"partial":true}')],
      keepOpenWithoutEnd: true,
    });
    expect(fixedEarly.statusCode).toBe(413);
    expect(fixedEarly.connectionHeader?.toLowerCase()).toBe("close");
    expect(
      (JSON.parse(fixedEarly.body) as { error: { code: string } }).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");

    // 2. Stalled chunked > 5 MiB (client exceeds limit and NEVER calls req.end())
    const oversizedChunk = Buffer.alloc(MAX_JSON_BODY_BYTES + 2048, 0x61);
    const chunkedEarly = await sendRawHttp({
      port: started.port,
      path: "/api/v1/analyses",
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "chunked-early-413",
        "Transfer-Encoding": "chunked",
      },
      chunks: [oversizedChunk],
      keepOpenWithoutEnd: true,
    });
    expect(chunkedEarly.statusCode).toBe(413);
    expect(chunkedEarly.connectionHeader?.toLowerCase()).toBe("close");
    expect(
      (JSON.parse(chunkedEarly.body) as { error: { code: string } }).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");
  });

  test("[P1-3 & P2-5] opens legacy 6224be0 SQLite DB without failing, persists v2 jobs across restarts, and detects conflicts", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "scenario-engine-legacy-"));
    const dbFile = join(tempDir, "jobs.sqlite");
    try {
      // Seed a legacy 6224be0 `analysis_jobs` table WITHOUT `project_id`
      const legacyDb = new DatabaseSync(dbFile);
      legacyDb.exec(`
        CREATE TABLE analysis_jobs (
          job_id TEXT PRIMARY KEY,
          idempotency_key TEXT UNIQUE NOT NULL,
          request_hash TEXT NOT NULL,
          status TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
      legacyDb.close();

      // Starting server on the legacy DB file MUST succeed cleanly using `analysis_jobs_v2`
      const s1 = await startScenarioEngineServer({ dbPath: dbFile });
      let createdJobId = "";
      try {
        const res = await fetch(`${s1.baseUrl}/api/v1/analyses`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "disk-persist-key",
          },
          body: JSON.stringify(validRequestA),
        });
        expect(res.status).toBe(200);
        createdJobId = ((await res.json()) as { jobId: string }).jobId;
      } finally {
        await s1.close();
      }

      // Separate connection sees persisted v2 job, detects conflict, and preserves legacy table
      const store2 = createSqliteJobStore(dbFile);
      try {
        const found = store2.findByProjectAndJobId("PRJ_PILOT", createdJobId);
        expect(found?.jobId).toBe(createdJobId);
        expect(() =>
          store2.findByProjectIdempotencyKey(
            "PRJ_PILOT",
            "disk-persist-key",
            "different-hash",
          ),
        ).toThrow(/Idempotency-Key/);
      } finally {
        store2.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("[P1-3] migrates ea1517e-compatible project-scoped analysis_jobs rows into analysis_jobs_v2 preserving jobId and idempotency", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "scenario-engine-ea1517e-"));
    const dbFile = join(tempDir, "jobs.sqlite");
    try {
      const migratedJobId = "ANL_EA1517E001";
      const migratedKey = "ea1517e-existing-key";
      const reqBytes = Buffer.from(JSON.stringify(validRequestA), "utf8");
      const { createHash } = await import("node:crypto");
      const reqHash = createHash("sha256").update(reqBytes).digest("hex");

      const legacyResponse = {
        jobId: migratedJobId,
        projectId: "PRJ_PILOT",
        idempotencyKey: migratedKey,
        status: "succeeded",
        advisoryOnly: true,
        requiresHumanReview: true,
        createdAt: "2026-12-08T12:00:00.000Z",
        updatedAt: "2026-12-08T12:00:00.000Z",
        report: null,
        error: null,
      };

      // Seed an ea1517e-compatible `analysis_jobs` table WITH `project_id`
      const preDb = new DatabaseSync(dbFile);
      preDb.exec(`
        CREATE TABLE analysis_jobs (
          job_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          status TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (project_id, idempotency_key)
        ) STRICT;
      `);
      preDb
        .prepare(
          `INSERT INTO analysis_jobs (job_id, project_id, idempotency_key, request_hash, status, response_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          migratedJobId,
          "PRJ_PILOT",
          migratedKey,
          reqHash,
          "succeeded",
          JSON.stringify(legacyResponse),
          "2026-12-08T12:00:00.000Z",
          "2026-12-08T12:00:00.000Z",
        );
      preDb.close();

      // Upgraded server migrates the row and serves both GET by jobId and idempotent POST replay
      const upgraded = await startScenarioEngineServer({ dbPath: dbFile });
      try {
        const getRes = await fetch(
          `${upgraded.baseUrl}/api/v1/analyses/${migratedJobId}`,
          { headers: { "X-Marionette-Project-Id": "PRJ_PILOT" } },
        );
        expect(getRes.status).toBe(200);
        const fetched = (await getRes.json()) as { jobId: string };
        expect(fetched.jobId).toBe(migratedJobId);

        const replayRes = await fetch(`${upgraded.baseUrl}/api/v1/analyses`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": migratedKey,
            "X-Marionette-Project-Id": "PRJ_PILOT",
          },
          body: reqBytes,
        });
        expect(replayRes.status).toBe(200);
        const replayed = (await replayRes.json()) as { jobId: string };
        expect(replayed.jobId).toBe(migratedJobId);
      } finally {
        await upgraded.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
