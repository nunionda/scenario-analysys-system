# TECH_STACK — `@marionette/scenario-analysis-engine`

- **기준일**: 2026-12-08 (KST)
- **정렬 기준**: `marionette-production-os/docs/BACKEND_TECH_STACK.md`

## 1. 코어 런타임 및 툴체인

| 영역 | 채택 기술 | 선정 근거 |
|---|---|---|
| **런타임** | Node.js `>= 22.13.0` (ESM) | 앱 런타임 최소 버전 (`package.json` `engines.node`), Production OS 정렬 및 내장 `node:sqlite`·`node:crypto`·`node:http` 활용 |
| **패키지 매니저** | `npm` (`package-lock.json`) | Production OS 워크스페이스 표준 정렬 |
| **언어** | TypeScript `^5.9` (`strict: true`, `verbatimModuleSyntax: true`) | `ES2022` 타깃, `moduleResolution: "bundler"` |
| **스키마 검증** | `zod@^4.6.7` | Production OS `packages/domain`과 동일 버전, `advisoryOnly: z.literal(true)` 강제 |
| **PDF 텍스트 추출** | `unpdf` (MIT, native ESM) | `pdf-parse@2.4.5`의 v1/v2 API 불일치 및 `@napi-rs/canvas` 네이티브 의존 제거, 순수 Node 22 + Vitest 무폴리필 호환 |
| **로컬 잡 저장소** | `node:sqlite` (`DatabaseSync`, `STRICT`, `BEGIN IMMEDIATE`) | Zero-Infra 로컬 멱등성·잡 캐시 저장소 (`SCENARIO_ENGINE_DATA_DIR`, 기본 `.local/engine-data`) |
| **린터** | `eslint@^9` + `@typescript-eslint@^8` (`eslint.config.mjs`) | Production OS ESLint 9 flat config 정렬 (`eslint-visitor-keys@5.0.1`: `^20.19.0 \|\| ^22.13.0 \|\| >=24`) |
| **테스트 러너** | `vitest@^5.1.0` (`environment: "node"`) | Production OS `apps/web` 테스트 러너 정렬 (`vitest@5.1.2`: `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`, `vite`: `^20.19.0 \|\| >=22.12.0` — 홀수 메이저 **Node 23 · 25에서는 `npm run check` 미보장**, 개발/CI 권장: Node `22.13.0+` LTS 또는 `24.x` LTS) |

## 2. 향후 클라우드·ML 전환 경계 (To-Be, `[제안/목표]`)

- **영속 DB**: 로컬 `node:sqlite` → 스테이징/프로덕션 전환 시 Neon PostgreSQL + Drizzle ORM 정렬.
- **문서 입력**: 바이트 배열(`Uint8Array`) 기반 어댑터 인터페이스 유지로 R2/S3 Presigned URL 스트림 전환 대비.
- **ML 예측 워커**: XGBoost/임베딩 등 Python 전용 ML 모델이 필요한 경우에만 코어 엔진 뒤 격리 워커(HTTP/CLI)로 연동.
