# API_AND_DOMAIN_CONTRACT — `@marionette/scenario-analysis-engine`

- **기준일**: 2026-12-08 (KST)
- **정렬 기준**: `marionette-production-os/docs/BACKEND_SPEC.md`, `packages/domain/src/index.ts`, `apps/web/src/lib/server/p1-runtime.ts`, `apps/web/src/lib/adapters/fdx.ts`

## 1. 공유 도메인 객체 계약 (`src/contracts/script.ts`)

- `projectId`: `^PRJ_[A-Z0-9_]{2,40}$`
- `sceneId`: `^SCN_[A-Z0-9_]{2,64}$` (재임포트·재분석 시 영속 보존)
- `ScriptBlockType`: `"Action" | "Character" | "Dialogue" | "Parenthetical"` (Production OS 4종 고정)
- `contentHash`: `sha256(JSON.stringify(scenes))` (소문자 64자 hex, `p1-runtime.ts` `computeScenesHash` 동일 규격)
- `sourceSha256`: 원본 파일(PDF/FDX/MD) 바이트의 SHA-256 해시 (`contentHash`와 분리)

## 2. HTTP 어댑터 엔드포인트 (`src/server/httpServer.ts`)

| 메서드 · 경로 | 필수 헤더 | 응답 |
|---|---|---|
| `GET /api/health` | - | `200 OK`: `{ status: "ok", engine: "script-intelligence", schemaVersion: "script-intelligence-v1", backend: "deterministic" }` |
| `POST /api/v1/analyses` | `Content-Type: application/json`, `Idempotency-Key` (1~128자) | `200 OK`: `AnalysisJobResponse` (`advisoryOnly: true`, `requiresHumanReview: true`) |
| `GET /api/v1/analyses/:jobId` | - | `200 OK`: `AnalysisJobResponse` (`404 NOT_FOUND` if missing) |

- 모든 응답에 `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` 보안 헤더를 포함한다.
- 동일 `Idempotency-Key` + 동일 요청 해시 재호출 시 기존 결과를 멱등 반환하며, 동일 키에 다른 요청 본문 전송 시 `409 IDEMPOTENCY_CONFLICT`를 반환한다.

## 3. 에러 코드 매핑

| 에러 코드 | HTTP | 발생 조건 |
|---|---|---|
| `INVALID_INPUT` | `400` | Zod 스키마 위반, `Idempotency-Key` 누락/형식 오류, 중복 `sceneId`, 잘못된 FDX XML |
| `UNSUPPORTED_FORMAT` | `400` | 미지원 포맷 입력 |
| `NOT_FOUND` | `404` | 미존재 `jobId` 또는 미지원 경로 |
| `IDEMPOTENCY_CONFLICT` | `409` | 동일 `Idempotency-Key`에 상이한 요청 해시 전송 |
| `PAYLOAD_TOO_LARGE` | `413` | JSON(`5MiB`) 또는 PDF/FDX(`10MiB`) 상한 초과 |
| `PARSE_FAILED` | `422` | 손상된 PDF/XML 또는 씬 0건 추출 |
| `ENGINE_UNAVAILABLE` | `502` | 헬스체크 실패 또는 하위 워커 불가 |
| `ANALYSIS_TIMEOUT` | `504` | 분석 실행 시간 초과 |
