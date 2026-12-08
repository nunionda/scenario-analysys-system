import type {
  AnalysisProfile,
  MarketAnalysis,
  RatingSignalScene,
} from "../contracts/analysis.js";
import type { ScriptSceneRecord } from "../contracts/script.js";

const VIOLENCE_STRONG_KW = [
  "시체", "처형", "신체 절단", "참수", "고문", "피투성이", "검붉은 피", "핏물", "살점",
  "corpse", "decapitat", "torture", "bloodbath", "dismember", "gore",
];

const VIOLENCE_MODERATE_KW = [
  "총성", "권총", "소총", "방아쇠", "총격", "총탄", "폭파", "폭발", "C4", "화염", "화상",
  "골절", "단검", "피가", "피를", "출혈", "추락", "충돌",
  "gunshot", "pistol", "rifle", "trigger", "gunfire", "explosion", "stab", "bleed", "wound",
];

const PROFANITY_PATTERNS: ReadonlyArray<{
  label: string;
  severity: "mild" | "moderate" | "strong";
  regex: RegExp;
}> = [
  { label: "씨발/시발", severity: "strong", regex: /(?:씨발|시발|씨팔|ㅅㅂ)/u },
  { label: "개새끼", severity: "strong", regex: /개새끼/u },
  { label: "병신", severity: "strong", regex: /병신/u },
  { label: "미친놈/미친년", severity: "moderate", regex: /미친(?:놈|년|새끼)/u },
  {
    label: "새끼",
    severity: "moderate",
    regex: /(?<!개)(?:이\s*새끼|저\s*새끼|그\s*새끼|새끼야|새끼들)/u,
  },
  { label: "빌어먹을", severity: "mild", regex: /빌어먹을/u },
  { label: "젠장", severity: "mild", regex: /젠장/u },
  {
    label: "꺼져(모욕)",
    severity: "mild",
    regex:
      /(?:^|[\s,"'‘“])(?<!불빛이\s)(?<!불이\s)(?<!전원이\s)(?<!화면이\s)(?<!모니터가\s)(?<!엔진이\s)(?<!신호가\s)(?<!조명이\s)(?<!LED가\s)꺼져(?:요|라|버려|[.!?,"'’”\s]|$)/u,
  },
  { label: "놈들", severity: "mild", regex: /(?:^|[\s,"'‘“])(?:이|저|그|개)?놈들/u },
  { label: "fuck", severity: "strong", regex: /\bfuck(?:ing|ed|er|s)?\b/i },
  { label: "shit", severity: "moderate", regex: /\bshit(?:ty|ting|s)?\b/i },
  {
    label: "bitch/bastard",
    severity: "moderate",
    regex: /\b(?:bitch|bastard|asshole)s?\b/i,
  },
  {
    label: "damn/hell",
    severity: "mild",
    regex: /\b(?:goddamn|damn\s+it|what\s+the\s+hell)\b/i,
  },
];

const DRUG_SEX_PATTERNS: ReadonlyArray<{
  label: string;
  severity: "mild" | "strong";
  regex: RegExp;
}> = [
  {
    label: "마약/약물",
    severity: "strong",
    regex:
      /(?:마약|코카인|헤로인|필로폰|대마초|대마흡연|cocaine|heroin|methamphetamine|narcotics)/iu,
  },
  {
    label: "선정성/성행위",
    severity: "strong",
    regex: /(?:성폭행|성폭력|강간|나체|알몸|정사|섹스|\bsex\b|\bnude\b|\bnaked\b|\brape\b)/iu,
  },
  {
    label: "경미한 로맨스/음주",
    severity: "mild",
    regex: /(?:입을\s*맞추|만취|술에\s*취|\bkiss(?:es|ing)?\b|\bdrunk\b)/iu,
  },
];

export interface MarketPredictionOptions {
  profile: AnalysisProfile;
  vfxTier3Count?: number;
  vfxTier2Count?: number;
}

export function predictMarket(
  scenes: readonly ScriptSceneRecord[],
  options: MarketPredictionOptions,
): MarketAnalysis {
  const violenceScenes: RatingSignalScene[] = [];
  const profanityScenes: RatingSignalScene[] = [];
  const drugSexScenes: RatingSignalScene[] = [];

  let strongVCount = 0;
  let strongPCount = 0;
  let moderatePCount = 0;
  let strongDsCount = 0;

  for (const sc of scenes) {
    const fullTxt = sc.blocks.map((b) => b.text).join("\n");
    const fullLower = fullTxt.toLowerCase();
    // STRICTLY dialogue blocks only for profanity scanning (prevents action false positives)
    const dialogueOnlyTxt = sc.blocks
      .filter((b) => b.type === "Dialogue")
      .map((b) => b.text)
      .join("\n");

    const vStrong = VIOLENCE_STRONG_KW.filter((kw) =>
      fullLower.includes(kw.toLowerCase()),
    );
    const vMod = VIOLENCE_MODERATE_KW.filter((kw) =>
      fullLower.includes(kw.toLowerCase()),
    );
    if (vStrong.length > 0 || vMod.length > 0) {
      strongVCount += vStrong.length;
      violenceScenes.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        severity: vStrong.length > 0 ? "strong" : "moderate",
        hits: Array.from(new Set([...vStrong, ...vMod])).sort(),
      });
    }

    if (dialogueOnlyTxt) {
      const pHits: string[] = [];
      let pMaxSev: "mild" | "moderate" | "strong" = "mild";
      for (const pat of PROFANITY_PATTERNS) {
        if (pat.regex.test(dialogueOnlyTxt)) {
          pHits.push(pat.label);
          if (pat.severity === "strong") {
            pMaxSev = "strong";
            strongPCount += 1;
          } else if (pat.severity === "moderate" && pMaxSev !== "strong") {
            pMaxSev = "moderate";
            moderatePCount += 1;
          }
        }
      }
      if (pHits.length > 0) {
        profanityScenes.push({
          sceneId: sc.sceneId,
          sceneNumber: sc.sceneNumber,
          severity: pMaxSev,
          hits: pHits,
        });
      }
    }

    const dsHits: string[] = [];
    let dsMaxSev: "mild" | "moderate" | "strong" = "mild";
    for (const pat of DRUG_SEX_PATTERNS) {
      if (pat.regex.test(fullTxt)) {
        dsHits.push(pat.label);
        if (pat.severity === "strong") {
          dsMaxSev = "strong";
          strongDsCount += 1;
        }
      }
    }
    if (dsHits.length > 0) {
      drugSexScenes.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        severity: dsMaxSev,
        hits: dsHits,
      });
    }
  }

  const vCnt = violenceScenes.length;
  const pCnt = profanityScenes.length;
  const dsCnt = drugSexScenes.length;

  let estimatedKmrb: MarketAnalysis["estimatedKmrb"];
  let estimatedMpaa: MarketAnalysis["estimatedMpaa"];
  let rationale: string;

  if (strongPCount >= 2 || strongDsCount >= 2 || strongVCount >= 8) {
    estimatedKmrb = "청소년관람불가";
    estimatedMpaa = "R";
    rationale =
      "High-severity violence/gore, repeated strong profanity, or explicit drug/sexual signals.";
  } else if (
    vCnt >= 5 ||
    strongVCount >= 1 ||
    moderatePCount >= 1 ||
    strongPCount === 1 ||
    strongDsCount === 1
  ) {
    estimatedKmrb = "15세이상관람가";
    estimatedMpaa = "PG-13";
    rationale =
      "Sustained action/thriller violence or moderate dialogue language aligned with 15+ / PG-13.";
  } else if (vCnt >= 1 || pCnt >= 1 || dsCnt >= 1) {
    estimatedKmrb = "12세이상관람가";
    estimatedMpaa = "PG";
    rationale =
      "Mild action tension, mild dialogue language, or light thematic signals.";
  } else {
    estimatedKmrb = "전체관람가";
    estimatedMpaa = "G";
    rationale =
      "No violence, dialogue profanity, or drug/sexual rating signals detected.";
  }

  const t3 = options.vfxTier3Count ?? 0;
  const t2 = options.vfxTier2Count ?? 0;
  const scaleTier: MarketAnalysis["advisoryScaleBand"]["tier"] =
    t3 >= 3 || scenes.length >= 90
      ? "tentpole_high"
      : t3 >= 1 || t2 >= 4 || scenes.length >= 45
        ? "mid_commercial"
        : "indie_low";

  const isKoreaDefault = options.profile === "kr_feature";
  const budgetRanges = isKoreaDefault
    ? {
        indie_low: [500_000_000, 2_500_000_000],
        mid_commercial: [3_500_000_000, 9_000_000_000],
        tentpole_high: [12_000_000_000, 25_000_000_000],
      }
    : {
        indie_low: [1_000_000, 5_000_000],
        mid_commercial: [10_000_000, 35_000_000],
        tentpole_high: [50_000_000, 150_000_000],
      };

  const [budgetMin, budgetMax] = budgetRanges[scaleTier];

  return {
    primaryMarket: isKoreaDefault ? "kr_kofic" : "global_mpaa",
    currency: isKoreaDefault ? "KRW" : "USD",
    estimatedKmrb,
    estimatedMpaa,
    rationale,
    profanityScanScope: "dialogue_only",
    violenceScenes,
    profanityScenes,
    drugSexScenes,
    advisoryScaleBand: {
      tier: scaleTier,
      estimatedProductionBudgetMin: budgetMin ?? 0,
      estimatedProductionBudgetMax: budgetMax ?? 0,
      currency: isKoreaDefault ? "KRW" : "USD",
      note: isKoreaDefault
        ? "[가정/추정] 참고용(Advisory) 한국 상업/독립 장편영화 제작 규모 구간 추정치 — KOFIC/프로듀서 정본 예산이 아닙니다."
        : "[가정/추정] Advisory global production scale reference band — not an approved production budget.",
    },
    methodology: {
      evidenceStatus: "가정/추정",
      referenceDate: "2026-12-08",
      ruleVersion: "market-heuristic-v1.0",
      source: isKoreaDefault
        ? "내부 결정론 휴리스틱 (KMRB/MPAA 대사·폭력 시그널 임곗값 + 한국 실사 장편 규모 구간 가정치; 사내 회계/법무 기준 아님)"
        : "Internal deterministic heuristic (KMRB/MPAA rating thresholds + global feature scale assumptions; not an approved studio budget policy)",
    },
  };
}
