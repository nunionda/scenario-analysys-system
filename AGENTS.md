# AGENTS.md — `@marionette/scenario-analysis-engine` 운영 헌법

> **저장소 역할**: Marionette Production OS 생태계 내 **어댑터 격리형 Script Intelligence 분석 엔진 (Execution Engine)**
> **기준일**: 2026-12-08 (KST) · **최상위 헌장**: `marionette-studio-strategy/AGENT_CONSTITUTION.md` & `AGENT_ROLE_MATRIX.md`

---

## 1. 시스템 경계 (System Boundaries)

본 저장소(`@marionette/scenario-analysis-engine`)는 `marionette-ai`와 대칭되는 **독립 어댑터 서비스 저장소**다.

- **소유 범위**:
  - 다중 시나리오 포맷 정규화(`FDX`, 한국어 충무로 `indent`/`heading`, 영문 `Fountain`, `PDF` via `unpdf`)
  - Production OS `ScriptVersionRecord` / `ScriptSceneRecord` / `ScriptBlock` + 영속 `sceneId` 호환 Zod v4 계약
  - 결정론적 분석 엔진(Creative NLP, Market Intelligence — 한국 KMRB·KOFIC 기본 프로필 + 글로벌 MPAA/USD 옵션, Production Feasibility)
  - 어댑터 격리형 HTTP API (`GET /api/health`, `POST /api/v1/analyses`, `GET /api/v1/analyses/:jobId`) 및 로컬 SQLite 잡 캐시(`node:sqlite`)
- **비소유 범위 (타 저장소 정본 침범 금지)**:
  - **UI 대시보드**: `marionette-production-os/apps/web` 단일 소유 (`src/ui/` 신설 금지)
  - **제작 운영 정본 DB · 승인 원장 · 80직무 RBAC**: `marionette-production-os` 단독 소유
  - **작품 원고 SSOT · Stage 08/10/11 대사 감사·린터·4종 발행**: `senarion-ai` 및 `optimizing-marionette-agent-skills` 소유

---

## 2. 6대 불변 원칙 (Immutable Rules)

1. **비승인 권고(Advisory-Only) 강제**: 모든 분석 응답은 `advisoryOnly: true`, `requiresHumanReview: true`를 고정하며, 감독/프로듀서 승인본·예산·브레이크다운 정본을 자동 덮어쓰기하지 않는다.
2. **영속 ID 및 해시 불변성**: Production OS가 전달한 `projectId`(`PRJ_<CODE>`), `sceneId`(`SCN_<CODE>_...`), `contentHash`(SHA-256)를 임의로 재발급하거나 변조하지 않는다.
3. **어댑터 격리 및 장애 비전파**: 본 엔진 장애 시 Production OS BFF가 `502 ENGINE_UNAVAILABLE`로 격리할 수 있도록 명확한 헬스체크와 에러 코드 규약을 유지한다.
4. **외부 벤치마크 정책 승격 금지**: `docs/research/` 내 외부 자료(ScriptBook 수치, 해외 벤치마크 등)를 사내 정책·법무·회계 기준으로 자동 승격하지 않는다.
5. **보안·권리·미공개 시나리오 보호**: 미공개 시나리오 본문·대사·개인정보·비밀 키를 로그·에러 메시지·커밋에 절대 노출하지 않는다. AI 기본법·개인정보보호법 제23조·인격표지권 가드레일을 준수한다.
6. **대외 표기 및 사실 검증 규칙 (`MASTER_CONTEXT.md` v4.1 준수)**:
   - 모든 주장·수치에는 사실 상태(`확인됨` / `내부 문서 기재` / `제안/목표` / `가정/추정` / `미확인`)와 출처·기준일을 명시한다.
   - 대외 표기 금지어(`KWM`/`케이웨이브`, `"C급 배우"` → `Rising / Commercial-Ready Tier`, `"왜곡 0%"`/`"유출 0%"` → `SSIM ≥ 0.98` / `VRAM 인메모리 격리`)를 문서·출력에 사용하지 않는다.

---

## 3. 개발·검증 게이트

- **런타임**: Node.js `>= 22.13.0` (ESM), TypeScript `strict: true`, `npm`, `vitest`, `zod@^4`, `eslint@^9`.
- **필수 검증 명령**:
  ```bash
  npm run check
  # = npm run lint && npm run typecheck && npm run test && npm run build
  ```
- **브랜치 규칙**: `main` 직접 수정 금지. 주제별 브랜치(`feat/*`, `fix/*`, `chore/*`)에서 작업하고 독립 리뷰(Codex) 통과 후 PR/병합을 진행한다.
