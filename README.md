# `@marionette/scenario-analysis-engine`

Marionette Production OS 생태계에서 시나리오 정규화 및 결정론적 분석(Creative NLP · Market Intelligence · Production Feasibility)을 담당하는 **어댑터 격리형 Script Intelligence 분석 엔진**입니다.

> 본 저장소는 **비승인 권고(Advisory-Only)** 분석 실행 엔진이며, UI·승인 원장·80직무 RBAC 등 제작 운영 정본(System of Record)은 `marionette-production-os`가 단독 소유합니다.

## Getting Started

- **요구 환경**: Node.js `>= 22.13.0`, npm

```bash
npm install
npm run check
```

## Scripts

| 명령 | 설명 |
|---|---|
| `npm run lint` | ESLint 9 (`eslint.config.mjs`) 정적 검사 |
| `npm run typecheck` | TypeScript (`tsc --noEmit`) 엄격 타입 검사 |
| `npm run test` | Vitest 단위·통합 테스트 (`vitest run`) |
| `npm run build` | TypeScript 빌드 산출물 생성 (`dist/`) |
| `npm run check` | `lint && typecheck && test && build` 전체 게이트 |

## Documentation

- [`AGENTS.md`](./AGENTS.md) — 저장소 운영 헌법, 6대 불변 원칙, 시스템 경계
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — Production OS · Skill OS · `marionette-ai` 대칭 아키텍처
- [`docs/TECH_STACK.md`](./docs/TECH_STACK.md) — Node 22 / TypeScript / Zod v4 / Vitest / `unpdf` / `node:sqlite` 스택
- [`docs/API_AND_DOMAIN_CONTRACT.md`](./docs/API_AND_DOMAIN_CONTRACT.md) — HTTP API, `Idempotency-Key`, Zod DTO, 에러 코드 규약
- [`docs/AUTORESEARCH_GUIDE.md`](./docs/AUTORESEARCH_GUIDE.md) — 오프라인 모델 최적화 루프 가이드
- [`docs/research/HOLLYWOOD_SCRIPT_INTELLIGENCE_REFERENCE.md`](./docs/research/HOLLYWOOD_SCRIPT_INTELLIGENCE_REFERENCE.md) — 외부 참고 리서치 (사내 정책 비승격)
