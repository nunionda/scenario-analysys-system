import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  computeScenesHash,
  type ScriptSceneRecord,
} from "../contracts/script.js";
import {
  createScenarioEngineServer,
  type ScenarioEngineServerHandle,
} from "./httpServer.js";

describe("HTTP Adapter Server (advisoryOnly + Idempotency-Key + SQLite)", () => {
  let handle: ScenarioEngineServerHandle;
  let baseUrl: string;

  const sampleScenes: ScriptSceneRecord[] = [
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

  const validRequestBody = {
    projectId: "PRJ_PILOT",
    scriptVersionId: "SCR_PILOT_V1",
    versionNumber: 1,
    title: "오후의 소품실",
    contentHash: computeScenesHash(sampleScenes),
    profile: "kr_feature" as const,
    scenes: sampleScenes,
  };

  beforeAll(async () => {
    handle = createScenarioEngineServer({ dbPath: ":memory:" });
    await new Promise<void>((resolve) => {
      handle.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = handle.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await handle.close();
  });

  test("GET /api/health returns ok with security headers", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const json = (await res.json()) as Record<string, unknown>;
    expect(json).toEqual({
      status: "ok",
      engine: "script-intelligence",
      schemaVersion: "script-intelligence-v1",
      backend: "deterministic",
    });
  });

  test("POST /api/v1/analyses requires Idempotency-Key header", async () => {
    const res = await fetch(`${baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validRequestBody),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("INVALID_INPUT");
  });

  test("POST /api/v1/analyses is idempotent, enforces advisoryOnly:true, and detects conflict", async () => {
    const key = "analysis:PRJ_PILOT:SCR_PILOT_V1:kr_feature";

    const firstRes = await fetch(`${baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(validRequestBody),
    });
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as {
      jobId: string;
      advisoryOnly: boolean;
      status: string;
      report: { provenance: { advisoryOnly: boolean } };
    };
    expect(first.status).toBe("succeeded");
    expect(first.advisoryOnly).toBe(true);
    expect(first.report.provenance.advisoryOnly).toBe(true);

    // Idempotent replay returns exact same jobId
    const replayRes = await fetch(`${baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(validRequestBody),
    });
    expect(replayRes.status).toBe(200);
    const replay = (await replayRes.json()) as { jobId: string };
    expect(replay.jobId).toBe(first.jobId);

    // GET /api/v1/analyses/:jobId retrieves stored result
    const getRes = await fetch(`${baseUrl}/api/v1/analyses/${first.jobId}`);
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { jobId: string };
    expect(fetched.jobId).toBe(first.jobId);

    // Same Idempotency-Key with different payload returns 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await fetch(`${baseUrl}/api/v1/analyses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        ...validRequestBody,
        profile: "global_hollywood",
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflict = (await conflictRes.json()) as { error: { code: string } };
    expect(conflict.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("GET /api/v1/analyses/:jobId returns 404 NOT_FOUND for unknown job", async () => {
    const res = await fetch(`${baseUrl}/api/v1/analyses/ANL_DOESNOTEXIST`);
    expect(res.status).toBe(404);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("NOT_FOUND");
  });
});
