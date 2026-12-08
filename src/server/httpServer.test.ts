import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { isEngineError } from "../contracts/errors.js";
import {
  computeScenesHash,
  type ScriptSceneRecord,
} from "../contracts/script.js";
import {
  createScenarioEngineServer,
  MAX_JSON_BODY_BYTES,
  startScenarioEngineServer,
  type ScenarioEngineServerHandle,
} from "./httpServer.js";
import { createSqliteJobStore } from "./jobStore.js";

function sendRawHttp(options: {
  port: number;
  path: string;
  method: string;
  headers: Record<string, string>;
  chunks: readonly Buffer[];
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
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
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(parts).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    for (const chunk of options.chunks) {
      req.write(chunk);
    }
    req.end();
  });
}

describe("HTTP Adapter Server (Trust Boundary, 413, Project Scope, Lifecycle)", () => {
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

  test("[P1-5] refuses non-loopback bind without serviceToken and rejects unauthenticated requests with 401", async () => {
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

    // Project A creates job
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

    // Project B uses the EXACT SAME Idempotency-Key -> isolated, NO 409 conflict!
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

    // Project A can fetch its own job
    const getOwn = await fetch(`${started.baseUrl}/api/v1/analyses/${jobA.jobId}`, {
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "X-Marionette-Project-Id": "PRJ_PILOT",
      },
    });
    expect(getOwn.status).toBe(200);

    // Project B attempting to fetch Project A's jobId MUST be blocked (404 NOT_FOUND)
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

  test("[P1-4] guarantees clean 413 JSON response for both fixed Content-Length and chunked oversized bodies", async () => {
    const oversizedPayload = Buffer.alloc(MAX_JSON_BODY_BYTES + 2048, 0x61); // 'a'

    // 1. Fixed Content-Length > 5 MiB
    const fixedRes = await sendRawHttp({
      port: started.port,
      path: "/api/v1/analyses",
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "fixed-413-key",
        "Content-Length": String(oversizedPayload.byteLength),
      },
      chunks: [oversizedPayload],
    });
    expect(fixedRes.statusCode).toBe(413);
    expect(
      (JSON.parse(fixedRes.body) as { error: { code: string } }).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");

    // 2. Chunked Transfer-Encoding > 5 MiB (no Content-Length)
    const half = Math.ceil(oversizedPayload.byteLength / 2);
    const chunkedRes = await sendRawHttp({
      port: started.port,
      path: "/api/v1/analyses",
      method: "POST",
      headers: {
        Authorization: `Bearer ${SERVICE_TOKEN}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "chunked-413-key",
        "Transfer-Encoding": "chunked",
      },
      chunks: [oversizedPayload.subarray(0, half), oversizedPayload.subarray(half)],
    });
    expect(chunkedRes.statusCode).toBe(413);
    expect(
      (JSON.parse(chunkedRes.body) as { error: { code: string } }).error.code,
    ).toBe("PAYLOAD_TOO_LARGE");
  });

  test("[P2-5] close() before listen() succeeds cleanly and disk SQLite persists across restarts with separate-connection conflict detection", async () => {
    // 1. close() before listen() must NOT throw ERR_SERVER_NOT_RUNNING and must close owned store
    const unstarted: ScenarioEngineServerHandle = createScenarioEngineServer({
      dbPath: ":memory:",
    });
    await expect(unstarted.close()).resolves.toBeUndefined();

    // 2. Disk-backed SQLite persistence across restart + separate connection idempotency conflict
    const tempDir = mkdtempSync(join(tmpdir(), "scenario-engine-test-"));
    const dbFile = join(tempDir, "jobs.sqlite");
    try {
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

      // Separate connection & restarted server see the persisted job and detect conflict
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
});
