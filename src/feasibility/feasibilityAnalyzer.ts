import type {
  FeasibilityAnalysis,
  VfxSceneTier,
} from "../contracts/analysis.js";
import type { ScriptSceneRecord } from "../contracts/script.js";

/**
 * Generalized regional classification rules (story-specific proper nouns removed).
 */
const REGION_RULES: ReadonlyArray<{ region: string; keywords: readonly string[] }> = [
  {
    region: "항공/기내",
    keywords: [
      "조종실", "조종석", "상공", "기내", "비행기", "활주로", "공항",
      "AIRCRAFT", "COCKPIT", "CABIN", "AIRSPACE", "RUNWAY", "AIRPORT",
    ],
  },
  {
    region: "서울/수도권 (한국)",
    keywords: [
      "서울", "강남", "여의도", "마포", "인천", "경기", "성남", "구로", "종로", "남산",
      "SEOUL", "INCHEON", "GANGNAM",
    ],
  },
  {
    region: "지방/기타 (한국)",
    keywords: ["부산", "대구", "대전", "광주", "제주", "파주", "전주", "BUSAN", "JEJU"],
  },
  {
    region: "해상/항만",
    keywords: ["부두", "항구", "선박", "갑판", "바다", "해상", "HARBOR", "PORT", "OCEAN", "SHIP"],
  },
  {
    region: "북미",
    keywords: [
      "뉴욕", "로스앤젤레스", "워싱턴", "시카고", "알래스카", "미국", "캐나다",
      "NEW YORK", "LOS ANGELES", "WASHINGTON", "CHICAGO", "ALASKA", "USA",
    ],
  },
  {
    region: "유럽",
    keywords: ["런던", "파리", "베를린", "뮌헨", "유럽", "LONDON", "PARIS", "BERLIN", "MUNICH"],
  },
  {
    region: "아시아 기타",
    keywords: ["도쿄", "오사카", "베이징", "상하이", "홍콩", "싱가포르", "TOKYO", "BEIJING", "SHANGHAI"],
  },
  {
    region: "중동",
    keywords: ["두바이", "아부다비", "DUBAI", "ABU DHABI"],
  },
];

const SCREEN_UI_LINE_RE =
  /(?:모니터|스크린|화면|단말기|태블릿|전광판|CCTV|계기판|영상|그래픽|시뮬레이션|지도|로그|터미널|노트북|스마트폰|액정|콘솔|프로젝터|자막\.|^\s*\[|^\s*>>>|monitor|screen|display|terminal|dashboard|tablet|hud|radar\s+screen|footage|simulation)/iu;

const VFX_T3_HIGH_IMPACT_RE: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "기체/구조물 반파", regex: /(?:반파|동체[^.\n]{0,30}(?:갈라|부서|파손)|날개[^.\n]{0,20}부러)/u },
  { label: "유리 파편/산산조각", regex: /(?:유리\s*파편|산산조각|강화유리[^.\n]{0,20}(?:깨|파열|산산))/u },
  { label: "폭발/화염", regex: /(?:C4[^.\n]{0,20}(?:폭|점화|기폭|터지)|폭발(?:한다|하며|음|의)|화염(?:이|에|을)\s*(?:치솟|뿜|삼키|휩싸)|불기둥|거대한\s*폭음)/u },
  { label: "아크 불꽃/스파크 폭발", regex: /(?:아크\s*불꽃|스파크가\s*폭발|고압[^.\n]{0,20}아크)/u },
  { label: "항공기 급강하/충돌/추락", regex: /(?:급강하|급선회|활주로[^.\n]{0,20}(?:충돌|미끄러|이탈)|기체[^.\n]{0,20}(?:추락|기울며|스치))/u },
  { label: "대규모 기상/재난", regex: /(?:눈보라[^.\n]{0,20}(?:난타|몰아치)|폭풍우[^.\n]{0,20}(?:몰아치|덮치)|건물[^.\n]{0,20}붕괴)/u },
  { label: "EN_T3_SPECTACLE", regex: /\b(?:explosion|fireball|nosedive|shatters\s+into|crashes\s+into|collapses|blizzard\s+batters)\b/i },
];

const VFX_T3_SECONDARY_KW = [
  "화염", "눈보라", "폭음", "전소", "붕괴", "충격파",
  "fireball", "blizzard", "skyscraper", "collapse",
];

const VFX_T2_PHYSICAL_KW = [
  "총탄", "총격", "총구", "섬광", "방폭", "플라즈마", "모터보트", "헬기", "드론",
  "연막", "파편", "불꽃", "스파크", "화상", "충격파",
  "gunfire", "muzzle flash", "smoke grenade", "helicopter", "drone", "speedboat", "sparks", "shockwave",
];

const VFX_T2_3D_HUD_KW = [
  "3차원", "3D", "레이더", "위성", "열화상", "시뮬레이션", "홀로그램",
  "3d ", "radar", "satellite", "thermal", "hologram", "simulation",
];

const VFX_T1_UI_KW = [
  "모니터", "스크린", "단말기", "계기판", "전광판", "CCTV", "태블릿", "터미널", "액정", "노트북", "화면",
  "monitor", "screen", "terminal", "dashboard", "tablet", "cctv", "laptop", "display", "hud",
];

function classifyTimeOfDay(tod: string): string {
  const t = tod.trim();
  const tl = t.toLowerCase();
  if (["밤", "심야", "자정"].some((k) => t.includes(k)) || ["night", "midnight"].some((k) => tl.includes(k))) {
    return "밤/심야";
  }
  if (["새벽", "아침", "이른"].some((k) => t.includes(k)) || ["dawn", "morning", "sunrise"].some((k) => tl.includes(k))) {
    return "새벽/아침";
  }
  if (["해질녘", "황혼", "노을", "저녁"].some((k) => t.includes(k)) || ["dusk", "sunset", "twilight", "magic hour", "evening"].some((k) => tl.includes(k))) {
    return "해질녘/저녁";
  }
  if (["낮", "오후", "정오"].some((k) => t.includes(k)) || ["day", "afternoon", "noon"].some((k) => tl.includes(k))) {
    return "낮/오후";
  }
  return "기타/미상";
}

function classifyRegion(heading: string, location: string): string {
  const combinedUpper = `${heading} ${location}`.toUpperCase();
  for (const rule of REGION_RULES) {
    if (rule.keywords.some((kw) => combinedUpper.includes(kw.toUpperCase()))) {
      return rule.region;
    }
  }
  return "실내/세트/기타";
}

export function analyzeFeasibility(
  scenes: readonly ScriptSceneRecord[],
): FeasibilityAnalysis {
  const regionCounts: Record<string, number> = {};
  const timeOfDayCounts: Record<string, number> = {};
  const vfxScenes: VfxSceneTier[] = [];
  const dialogueOnlyVfxMentions: FeasibilityAnalysis["dialogueOnlyVfxMentions"] =
    [];

  let tier1Count = 0;
  let tier2Count = 0;
  let tier3Count = 0;

  for (const sc of scenes) {
    const region = classifyRegion(sc.heading, sc.location);
    regionCounts[region] = (regionCounts[region] ?? 0) + 1;

    const todCat = classifyTimeOfDay(sc.timeOfDay);
    timeOfDayCounts[todCat] = (timeOfDayCounts[todCat] ?? 0) + 1;

    const physicalLines: string[] = [];
    const screenLines: string[] = [];
    const dialogueLines: string[] = [];

    for (const block of sc.blocks) {
      if (block.type === "Action") {
        if (SCREEN_UI_LINE_RE.test(block.text)) {
          screenLines.push(block.text);
        } else {
          physicalLines.push(block.text);
        }
      } else if (block.type === "Dialogue") {
        dialogueLines.push(block.text);
      }
    }

    const physTxt = physicalLines.join("\n");
    const scrTxt = screenLines.join("\n");
    const dlgTxt = dialogueLines.join("\n");
    const actionAllLower = `${scrTxt}\n${physTxt}`.toLowerCase();
    const physLower = physTxt.toLowerCase();

    const t3HighHits = VFX_T3_HIGH_IMPACT_RE.filter((p) =>
      p.regex.test(physTxt),
    ).map((p) => p.label);
    const t3SecHits = VFX_T3_SECONDARY_KW.filter((kw) =>
      physLower.includes(kw.toLowerCase()),
    );

    const t2PhysHits = VFX_T2_PHYSICAL_KW.filter((kw) =>
      physLower.includes(kw.toLowerCase()),
    );
    const t2HudHits = VFX_T2_3D_HUD_KW.filter((kw) =>
      actionAllLower.includes(kw.toLowerCase()),
    );
    const t3OnScreenOnly = VFX_T3_HIGH_IMPACT_RE.filter(
      (p) => p.regex.test(scrTxt) && !t3HighHits.includes(p.label),
    ).map((p) => `screen:${p.label}`);

    const t1Hits = VFX_T1_UI_KW.filter((kw) =>
      actionAllLower.includes(kw.toLowerCase()),
    );

    const dlgOnlyHits = VFX_T3_HIGH_IMPACT_RE.filter(
      (p) => p.regex.test(dlgTxt) && !t3HighHits.includes(p.label),
    ).map((p) => p.label);
    if (dlgOnlyHits.length > 0) {
      dialogueOnlyVfxMentions.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        cues: dlgOnlyHits,
      });
    }

    if (t3HighHits.length > 0 || t3SecHits.length >= 2) {
      tier3Count += 1;
      vfxScenes.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        location: sc.location,
        tier: "tier3",
        cues: Array.from(new Set([...t3HighHits, ...t3SecHits])).sort(),
      });
    } else if (
      t2PhysHits.length > 0 ||
      t2HudHits.length > 0 ||
      t3OnScreenOnly.length > 0 ||
      t3SecHits.length === 1
    ) {
      tier2Count += 1;
      vfxScenes.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        location: sc.location,
        tier: "tier2",
        cues: Array.from(
          new Set([...t2PhysHits, ...t2HudHits, ...t3OnScreenOnly, ...t3SecHits]),
        ).sort(),
      });
    } else if (t1Hits.length > 0) {
      tier1Count += 1;
      vfxScenes.push({
        sceneId: sc.sceneId,
        sceneNumber: sc.sceneNumber,
        location: sc.location,
        tier: "tier1",
        cues: Array.from(new Set(t1Hits)).sort(),
      });
    }
  }

  const totalScenes = Math.max(scenes.length, 1);
  const timeOfDayPct: Record<string, number> = {};
  for (const [k, v] of Object.entries(timeOfDayCounts)) {
    timeOfDayPct[k] = Math.round((v / totalScenes) * 1000) / 10;
  }

  return {
    regions: regionCounts,
    timeOfDayCounts,
    timeOfDayPct,
    vfxScanPolicy: "physical_action_separated_from_dialogue_and_screen_ui",
    vfxTierCounts: {
      tier1: tier1Count,
      tier2: tier2Count,
      tier3: tier3Count,
    },
    estimatedVfxHoursBand: {
      minHours: tier1Count * 20 + tier2Count * 40 + tier3Count * 80,
      maxHours: tier1Count * 40 + tier2Count * 80 + tier3Count * 200,
    },
    vfxScenes,
    dialogueOnlyVfxMentions,
    methodology: {
      evidenceStatus: "가정/추정",
      referenceDate: "2026-12-08",
      ruleVersion: "feasibility-vfx-tier-v1.0",
      source:
        "내부 결정론 휴리스틱 (Tier 1: 20~40h / Tier 2: 40~80h / Tier 3: 80~200h+ 물리 액션·화면·대사 분리 기준 가정치; 프로덕션 정본 브레이크다운 아님)",
    },
  };
}
