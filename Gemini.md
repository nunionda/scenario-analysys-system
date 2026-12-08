# GEMINI.md — `@marionette/scenario-analysis-engine`

> **단일 기준 문서(SSOT)**: 본 저장소의 모든 경계·불변 원칙·검증 게이트는 루트 [`AGENTS.md`](./AGENTS.md)를 따른다.

## 핵심 요약

- **역할**: Marionette Production OS와 연동되는 **어댑터 격리형 Script Intelligence 분석 엔진** (`marionette-ai`와 대칭 구조, System of Record 및 UI 비소유).
- **스택**: Node.js `>= 22` (ESM) · TypeScript (`strict: true`) · `npm` · `Vitest` · `Zod v4` · `ESLint 9` · `node:sqlite` · `unpdf`.
- **디렉터리 구조**:
  - `src/contracts/`: Production OS 호환 Zod v4 도메인·분석 DTO 및 SHA-256 해시 계약
  - `src/fetcher/`: FDX · 충무로(`indent`/`heading`) · 영문 Fountain · PDF(`unpdf`) 다중 포맷 정규화 파서
  - `src/analyzer/`: Creative NLP 결정론적 분석기 (턴포인트, 8시퀀스, 늘어짐 탐지, 인물 SNA, 화자 변별력)
  - `src/predictor/`: Market Intelligence 결정론적 분석기 (기본 프로필: 한국 KMRB·KOFIC KRW, 글로벌 옵션: MPAA·USD)
  - `src/feasibility/`: Production Feasibility 결정론적 분석기 (로케이션, 시간대, 물리 액션/화면/대사 분리 VFX 티어링)
  - `src/server/`: `advisoryOnly: true` HTTP 어댑터 서버 (`GET /api/health`, `POST /api/v1/analyses`, `GET /api/v1/analyses/:jobId`) 및 `Idempotency-Key` + `node:sqlite` 잡 저장소
- **문서 맵**:
  - [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)
  - [`docs/TECH_STACK.md`](./docs/TECH_STACK.md)
  - [`docs/API_AND_DOMAIN_CONTRACT.md`](./docs/API_AND_DOMAIN_CONTRACT.md)
  - [`docs/AUTORESEARCH_GUIDE.md`](./docs/AUTORESEARCH_GUIDE.md)
- **필수 검증**: `npm run check` (`lint && typecheck && test && build`)
