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
  project_id: string;
  idempotency_key: string;
  request_hash: string;
  status: string;
  response_json: string;
  created_at: string;
  updated_at: string;
}

export interface AnalysisJobStore {
  findByProjectIdempotencyKey(
    projectId: string,
    idempotencyKey: string,
    requestHash: string,
  ): AnalysisJobResponse | null;
  findByProjectAndJobId(
    projectId: string,
    jobId: string,
  ): AnalysisJobResponse | null;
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
  let selectByProjectKey: ReturnType<DatabaseSync["prepare"]>;
  let selectByProjectJobId: ReturnType<DatabaseSync["prepare"]>;
  let insertJob: ReturnType<DatabaseSync["prepare"]>;

  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    // Versioned table `analysis_jobs_v2` isolates project-scoped schema so legacy `analysis_jobs`
    // files (without `project_id`) open without startup failure and remain intact.
    db.exec(`
      CREATE TABLE IF NOT EXISTS analysis_jobs_v2 (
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

    // If a pre-existing `analysis_jobs` table already has `project_id` (ea1517e-compatible schema),
    // safely migrate its rows into `analysis_jobs_v2` inside a single transaction so existing
    // jobIds and project-scoped idempotency keys remain intact. Legacy 6224be0 tables (without
    // `project_id`) are intentionally left untouched and isolated.
    const legacyCols = db
      .prepare("PRAGMA table_info(analysis_jobs)")
      .all() as Array<{ name?: unknown }>;
    const hasCompatibleProjectScopedLegacy = legacyCols.some(
      (col) => col.name === "project_id",
    );
    if (hasCompatibleProjectScopedLegacy) {
      let inMigrationTx = false;
      db.exec("BEGIN IMMEDIATE");
      inMigrationTx = true;
      try {
        db.exec(`
          INSERT OR IGNORE INTO analysis_jobs_v2 (
            job_id, project_id, idempotency_key, request_hash, status, response_json, created_at, updated_at
          )
          SELECT job_id, project_id, idempotency_key, request_hash, status, response_json, created_at, updated_at
          FROM analysis_jobs;
        `);
        db.exec("COMMIT");
        inMigrationTx = false;
      } catch (migErr) {
        if (inMigrationTx) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // preserve original error
          }
        }
        throw migErr;
      }
    }

    selectByProjectKey = db.prepare(
      "SELECT * FROM analysis_jobs_v2 WHERE project_id = ? AND idempotency_key = ?",
    );
    selectByProjectJobId = db.prepare(
      "SELECT * FROM analysis_jobs_v2 WHERE project_id = ? AND job_id = ?",
    );
    insertJob = db.prepare(`
      INSERT INTO analysis_jobs_v2 (
        job_id, project_id, idempotency_key, request_hash, status, response_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
  } catch (error) {
    try {
      db.close();
    } catch {
      // ignore close error during failed init
    }
    throw error;
  }

  let closed = false;

  function decodeRow(row: JobRow): AnalysisJobResponse {
    return AnalysisJobResponseSchema.parse(JSON.parse(row.response_json));
  }

  return {
    findByProjectIdempotencyKey(
      projectId: string,
      idempotencyKey: string,
      requestHash: string,
    ): AnalysisJobResponse | null {
      const row = selectByProjectKey.get(projectId, idempotencyKey) as
        | JobRow
        | undefined;
      if (!row) return null;
      if (row.request_hash !== requestHash) {
        throw new EngineError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was already used with a different request payload",
        );
      }
      return decodeRow(row);
    },

    findByProjectAndJobId(
      projectId: string,
      jobId: string,
    ): AnalysisJobResponse | null {
      const row = selectByProjectJobId.get(projectId, jobId) as
        | JobRow
        | undefined;
      if (!row) return null;
      return decodeRow(row);
    },

    saveCompletedJob(
      job: AnalysisJobResponse,
      requestHash: string,
    ): AnalysisJobResponse {
      const validated = AnalysisJobResponseSchema.parse(job);
      let inTransaction = false;
      db.exec("BEGIN IMMEDIATE");
      inTransaction = true;
      try {
        const existing = selectByProjectKey.get(
          validated.projectId,
          validated.idempotencyKey,
        ) as JobRow | undefined;
        if (existing) {
          if (existing.request_hash !== requestHash) {
            throw new EngineError(
              "IDEMPOTENCY_CONFLICT",
              "Idempotency-Key was already used with a different request payload",
            );
          }
          // Decode BEFORE committing so any decode failure cleanly rolls back while inTransaction is true
          const decoded = decodeRow(existing);
          db.exec("COMMIT");
          inTransaction = false;
          return decoded;
        }

        insertJob.run(
          validated.jobId,
          validated.projectId,
          validated.idempotencyKey,
          requestHash,
          validated.status,
          JSON.stringify(validated),
          validated.createdAt,
          validated.updatedAt,
        );
        db.exec("COMMIT");
        inTransaction = false;
        return validated;
      } catch (error) {
        if (inTransaction) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // preserve original error
          }
        }
        throw error;
      }
    },

    close(): void {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
