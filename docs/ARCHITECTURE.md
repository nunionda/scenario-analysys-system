# ARCHITECTURE — `@marionette/scenario-analysis-engine`

- **기준일**: 2026-12-08 (KST)
- **아키텍처 확정안**: `marionette-ai`와 대칭되는 **독립 어댑터 서비스 저장소** (프로젝트 오너 확정)

## 1. 마리오네트 생태계 내 역할 및 경계

```mermaid
flowchart LR
  subgraph OS["marionette-production-os (System of Record)"]
    UI["apps/web UI (/script, /prep, /finance)"]
    BFF["Production OS BFF + 80직무 RBAC + Approval Ledger"]
    OSDB["SQLite / Neon Postgres (정본)"]
    UI --> BFF --> OSDB
  end

  subgraph Engine["@marionette/scenario-analysis-engine (Execution Engine)"]
    HTTP["HTTP Adapter (Node 22 + Zod v4)<br/>GET /api/health<br/>POST /api/v1/analyses<br/>GET /api/v1/analyses/:jobId"]
    NORM["Multi-Format Normalizer<br/>(FDX / Chungmuro / Fountain / PDF)"]
    CORE["Deterministic Analyzers<br/>(Creative NLP / Market KMRB·KOFIC / Feasibility)"]
    STORE["Local Job Store (node:sqlite STRICT)<br/>Advisory Artifact Cache Only"]
    HTTP --> NORM --> CORE --> STORE
  end

  subgraph SkillOS["senarion-ai / Skill OS (Tier 1~2 Writers' Room)"]
    PY["evaluate_script_intelligence.py<br/>(Stage 07 오프라인 CLI 평가기)"]
  end

  BFF -- "ScriptVersionRecord + Idempotency-Key" --> HTTP
  HTTP -- "advisoryOnly: true 리포트 (장애 시 502 격리)" --> BFF
```

### 소유권 매트릭스

| 계층 | 소유 저장소 | 비고 |
|---|---|---|
| UI (`/script`, `/prep`, `/finance`) | `marionette-production-os/apps/web` | 본 저장소에 `src/ui/` 신설 금지 |
| 대본·브레이크다운·예산·승인 정본 | `marionette-production-os` | append-only 승인 원장, 80직무 RBAC |
| 시나리오 집필·Stage 07~11 스킬 CLI | `senarion-ai`, `optimizing-marionette-agent-skills` | Stage 08 대사 감사·Stage 10 린터·Stage 11 빌드 중복 구현 금지 |
| 다중 포맷 정규화·결정론 분석·HTTP 어댑터 | `@marionette/scenario-analysis-engine` (본 저장소) | `advisoryOnly: true` 강제, `sceneId` 불변 보존 |

## 2. 프로필 정책 (확정)

- **기본 프로필 (`kr_feature`)**: 한국 실사 장편영화 기준 — **KMRB(영상물등급위원회)** 등급 신호 및 **KOFIC(KRW)** 시장/제작 타당성 지표 우선.
- **글로벌 옵션 (`global_hollywood`)**: **MPAA** 등급 신호 및 **USD** 보조 지표 활성화.

## 3. 보안·신뢰 경계·표기 가드레일

- **내부 전용 네트워크 경계**: 기본 바인딩은 `127.0.0.1`(loopback)이며, 비-loopback 바인딩 시 `SCENARIO_ENGINE_SERVICE_TOKEN` 없이 기동을 차단한다. 모든 잡과 멱등 키는 `projectId` 단위로 격리한다.
- **최소 DTO 매핑**: Production OS BFF는 전체 `ScriptVersionRecord`를 `mapScriptVersionToAnalysisRequest`로 변환해 최소 분석 DTO(`CreateAnalysisRequest`)만 전달한다.
- 미공개 시나리오 원문 및 대사 텍스트는 에러 로그·응답 메타에 노출하지 않는다(`projectId`, `scriptVersionId`, `sourceSha256`, 에러 코드만 기록).
- `MASTER_CONTEXT.md` v4.1의 대외 표기 금지어 및 법무 가드레일(개인정보보호법 제23조, 부정경쟁방지법 인격표지권, AI 기본법 고지)을 준수한다.
