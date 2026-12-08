# API_AND_DOMAIN_CONTRACT — `@marionette/scenario-analysis-engine`

- **기준일**: 2026-12-08 (KST)
- **정렬 기준**: `marionette-production-os/docs/BACKEND_SPEC.md`, `packages/domain/src/index.ts`, `apps/web/src/lib/server/p1-runtime.ts`, `apps/web/src/lib/adapters/fdx.ts`

## 1. 공유 도메인 객체 계약 (`src/contracts/script.ts`, `src/contracts/analysis.ts`)

- `projectId`: `^PRJ_[A-Z0-9_]{2,40}$`
- `sceneId`: `^SCN_[A-Z0-9_]{2,64}$` (재임포트·재분석 시 영속 보존; 명시 ID 전체 사전 예약 후 정규화 씬 번호 매칭)
- `ScriptBlockType`: `"Action" | "Character" | "Dialogue" | "Parenthetical"` (Production OS 4종 고정)
- `contentHash`: `sha256(JSON.stringify(canonicalScenes))` (소문자 64자 hex, 키 순서 독립 정규화로 Production OS `p1-runtime.ts` `computeScenesHash`와 바이트 단위 동일)
- `sourceSha256`: 원본 파일(PDF/FDX/MD) 바이트의 SHA-256 해시 (`contentHash`와 분리)
- **BFF 버전 매핑**: Production OS 전체 `ScriptVersionRecord`(`id`, `authorId`, `approvedBy` 등)는 `mapScriptVersionToAnalysisRequest`를 통해 최소 분석 요청 DTO(`CreateAnalysisRequest`, `scriptVersionId`)로 명시 매핑한다.

## 2. HTTP 어댑터 엔드포인트 및 신뢰 경계 (`src/server/httpServer.ts`)

- **내부 전용 바인딩 기본값**: 유일한 공개 서버 진입점은 `startScenarioEngineServer`이며 기본 바인딩 호스트는 `127.0.0.1`(loopback)이다. 비-loopback 바인딩은 `SCENARIO_ENGINE_SERVICE_TOKEN`(`serviceToken`)이 설정되지 않으면 시작 자체를 거부한다(Fail-Closed). 원시 `node:http.Server`는 공개 노출하지 않는다.
- **서비스 인증**: `serviceToken`이 설정된 경우 모든 `/api/v1/*` 요청은 `Authorization: Bearer <token>`(`timingSafeEqual`)을 필수로 검증한다(실패 시 `401 UNAUTHORIZED`).
- **프로젝트 스코프 격리 및 헤더 소유권**: `X-Marionette-Project-Id` 헤더는 인증·RBAC 검증을 완료한 **Production OS BFF 서버가 자체 세션·라우트 컨텍스트에서 결정해 주입하는 서버 전용 헤더**이며, 브라우저/외부 클라이언트가 임의로 전달한 값을 그대로 신뢰·포워딩해서는 안 된다. 멱등 키는 `(projectId, Idempotency-Key)` 단위로 격리 저장되며(`analysis_jobs_v2`), `GET /api/v1/analyses/:jobId`는 `X-Marionette-Project-Id`를 필수로 검증해 타 프로젝트 잡 조회를 `404 NOT_FOUND`로 차단한다.
- **검토 플래그 통일**: `advisoryOnly: true`와 `requiresHumanReview: true`는 잡 최상위(`AnalysisJobResponse`)와 `report.provenance` 양쪽에 모두 고정 노출된다.

| 메서드 · 경로 | 필수 헤더 | 응답 |
|---|---|---|
| `GET /api/health` | - | `200 OK`: `{ status: "ok", engine: "script-intelligence", schemaVersion: "script-intelligence-v1", backend: "deterministic" }` |
| `POST /api/v1/analyses` | `Content-Type: application/json`, `Idempotency-Key` (1~128자), 선택 `X-Marionette-Project-Id`, (토큰 설정 시) `Authorization: Bearer ...` | `200 OK`: `AnalysisJobResponse` (`advisoryOnly: true`, `requiresHumanReview: true`) |
| `GET /api/v1/analyses/:jobId` | `X-Marionette-Project-Id`, (토큰 설정 시) `Authorization: Bearer ...` | `200 OK`: `AnalysisJobResponse` (`404 NOT_FOUND` if missing or cross-project) |

- 모든 응답에 `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` 보안 헤더를 포함한다.
- 동일 `(projectId, Idempotency-Key)` + 동일 요청 해시 재호출 시 기존 결과를 멱등 반환하며, 다른 요청 본문 전송 시 `409 IDEMPOTENCY_CONFLICT`를 반환한다.

## 3. 에러 코드 매핑

| 에러 코드 | HTTP | 발생 조건 |
|---|---|---|
| `INVALID_INPUT` | `400` | Zod 스키마 위반, `Idempotency-Key`/`X-Marionette-Project-Id`/`jobId` 형식 오류, 중복 `sceneId`, 잘못된/잘린 FDX XML |
| `UNAUTHORIZED` | `401` | 서비스 토큰 누락 또는 불일치 |
| `UNSUPPORTED_FORMAT` | `400` | 미지원 포맷 입력 |
| `NOT_FOUND` | `404` | 미존재 또는 타 프로젝트 `jobId`, 미지원 경로 |
| `IDEMPOTENCY_CONFLICT` | `409` | 동일 `(projectId, Idempotency-Key)`에 상이한 요청 해시 전송 |
| `PAYLOAD_TOO_LARGE` | `413` | JSON(`5MiB`) 또는 PDF/FDX(`10MiB`) 상한 초과 (고정 길이 및 chunked 스트리밍 모두 보장) |
| `UNSUPPORTED_MEDIA_TYPE` | `415` | `POST /api/v1/analyses`에 `application/json` 외 `Content-Type` 전송 |
| `PARSE_FAILED` | `422` | 손상된 PDF/XML, 좌표 부재/스캔 PDF, 씬 0건 추출 |
| `ENGINE_UNAVAILABLE` | `502` | 헬스체크 실패 또는 내부 엔진 오류 |
| `ANALYSIS_TIMEOUT` | `504` | 분석 실행 시간 초과 |
