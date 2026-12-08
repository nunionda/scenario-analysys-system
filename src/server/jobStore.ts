import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AnalysisJobResponseSchema,
  type AnalysisJobResponse,
} from "../contracts/analysis.js";
import { EngineError } from "../contracts/errors.js";

interface JobRow {
  job_id: string;
  idempotency_key: string;
  request_hash: string;
  status: string;
  response_json: string;
  created_at: string;
  updated_at: string;
}

export interface AnalysisJobStore {
  findByIdempotencyKey(
    idempotencyKey: string,
    requestHash: string,
  ): AnalysisJobResponse | null;
  findByJobId(jobId: string): AnalysisJobResponse | null;
  saveCompletedJob(
    job: AnalysisJobResponse,
    requestHash: string,
  ): AnalysisJobResponse;
  close(): void;
}

export function createSqliteJobStore(dbPath?: string): AnalysisJobStore {
  const resolvedPath =
    dbPath ??
    join(
      resolve(
        process.env.SCENARIO_ENGINE_DATA_DIR ??
          join(process.cwd(), ".local", "engine-data"),
      ),
      "analysis-jobs.sqlite",
    );

  if (resolvedPath !== ":memory:") {
    mkdirSync(dirname(resolvedPath), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS analysis_jobs (
      job_id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE NOT NULL,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `);

  const selectByKey = db.prepare(
    "SELECT * FROM analysis_jobs WHERE idempotency_key = ?",
  );
  const selectById = db.prepare(
    "SELECT * FROM analysis_jobs WHERE job_id = ?",
  );
  const insertJob = db.prepare(`
    INSERT INTO analysis_jobs (
      job_id, idempotency_key, request_hash, status, response_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function decodeRow(row: JobRow): AnalysisJobResponse {
    return AnalysisJobResponseSchema.parse(JSON.parse(row.response_json));
  }

  return {
    findByIdempotencyKey(
      idempotencyKey: string,
      requestHash: string,
    ): AnalysisJobResponse | null {
      const row = selectByKey.get(idempotencyKey) as JobRow | undefined;
      if (!row) return null;
      if (row.request_hash !== requestHash) {
        throw new EngineError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was already used with a different request payload",
        );
      }
      return decodeRow(row);
    },

    findByJobId(jobId: string): AnalysisJobResponse | null {
      const row = selectById.get(jobId) as JobRow | undefined;
      if (!row) return null;
      return decodeRow(row);
    },

    saveCompletedJob(
      job: AnalysisJobResponse,
      requestHash: string,
    ): AnalysisJobResponse {
      const validated = AnalysisJobResponseSchema.parse(job);
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = selectByKey.get(validated.idempotencyKey) as
          | JobRow
          | undefined;
        if (existing) {
          if (existing.request_hash !== requestHash) {
            throw new EngineError(
              "IDEMPOTENCY_CONFLICT",
              "Idempotency-Key was already used with a different request payload",
            );
          }
          db.exec("COMMIT");
          return decodeRow(existing);
        }

        insertJob.run(
          validated.jobId,
          validated.idempotencyKey,
          requestHash,
          validated.status,
          JSON.stringify(validated),
          validated.createdAt,
          validated.updatedAt,
        );
        db.exec("COMMIT");
        return validated;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    close(): void {
      db.close();
    },
  };
}
