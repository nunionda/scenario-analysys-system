import type {
  CharacterSnaMetric,
  CreativeAnalysis,
  SaggingZone,
  SequenceMetric,
  TurningPoint,
} from "../contracts/analysis.js";
import type { ScriptSceneRecord } from "../contracts/script.js";

export interface CreativeAnalysisOptions {
  act1EndSceneId?: string;
  act2EndSceneId?: string;
  codaStartSceneId?: string;
}

const TENSION_KEYWORDS = [
  "총", "탄", "피", "폭", "경보", "경고", "추락", "충돌", "절단",
  "비명", "불꽃", "화염", "사이렌", "카운트", "차단", "죽", "위험", "긴급",
  "급강하", "탈취", "스파크", "C4", "화상", "수갑", "포위", "침투", "해킹",
  "폭발", "방아쇠", "처형", "추격", "함정", "도주", "붕괴",
  "gun", "shot", "blood", "explod", "alarm", "warning", "crash", "impact",
  "scream", "fire", "flame", "siren", "countdown", "kill", "danger", "emergency",
  "hijack", "spark", "trap", "chase", "breach", "detonat", "ambush", "dead",
];

const EMOTION_KEYWORDS = [
  "눈물", "울", "어머니", "엄마", "딸", "아버지", "아빠", "가족",
  "약속", "스승", "자유", "미소", "사랑", "용서", "미안", "고마",
  "기억", "추억", "희생", "지켜", "믿어", "손을 잡", "포옹",
  "tear", "cry", "mother", "mom", "daughter", "father", "dad", "family",
  "promise", "freedom", "smile", "love", "forgive", "sorry", "thank",
  "memory", "sacrifice", "trust", "embrace", "hug", "grief", "hope",
];

interface SceneStats {
  scene: ScriptSceneRecord;
  fullText: string;
  actionChars: number;
  charsNoSpace: number;
  dialogues: Array<{ speaker: string; text: string }>;
  tensionRate: number;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function countNonSpaceChars(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function countKeywordHits(text: string, keywords: readonly string[]): number {
  const lower = text.toLowerCase();
  let total = 0;
  for (const kw of keywords) {
    const needle = kw.toLowerCase();
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      total += 1;
      idx = lower.indexOf(needle, idx + needle.length);
    }
  }
  return total;
}

function extractSceneDialogues(
  scene: ScriptSceneRecord,
): Array<{ speaker: string; text: string }> {
  const dialogues: Array<{ speaker: string; text: string }> = [];
  let currentSpeaker = "";
  for (const block of scene.blocks) {
    if (block.type === "Character") {
      currentSpeaker = block.text.trim();
    } else if (block.type === "Dialogue" && currentSpeaker) {
      dialogues.push({ speaker: currentSpeaker, text: block.text.trim() });
    } else if (block.type === "Action") {
      currentSpeaker = "";
    }
  }
  return dialogues;
}

function closestIndexByPct(cumPcts: readonly number[], targetPct: number): number {
  let bestIdx = 0;
  let bestDiff = Math.abs((cumPcts[0] ?? 0) - targetPct);
  for (let i = 1; i < cumPcts.length; i += 1) {
    const diff = Math.abs((cumPcts[i] ?? 0) - targetPct);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function sceneIndexById(
  scenes: readonly ScriptSceneRecord[],
  sceneId: string | undefined,
  fallbackIdx: number,
): number {
  if (!sceneId) return fallbackIdx;
  const idx = scenes.findIndex((s) => s.sceneId === sceneId);
  return idx >= 0 ? idx : fallbackIdx;
}

function splitRange(
  lo: number,
  hi: number,
  parts: number,
): Array<[number, number]> {
  if (hi < lo || parts <= 0) return [];
  const length = hi - lo + 1;
  const out: Array<[number, number]> = [];
  for (let p = 0; p < parts; p += 1) {
    const s = lo + Math.floor((p * length) / parts);
    const e = lo + Math.floor(((p + 1) * length) / parts) - 1;
    if (e >= s) {
      out.push([s, e]);
    }
  }
  return out;
}

function beatStatus(
  pct: number,
  lo: number,
  hi: number,
): "EARLY" | "IN_BAND" | "LATE" {
  if (pct < lo) return "EARLY";
  if (pct > hi) return "LATE";
  return "IN_BAND";
}

function detectDominantRegister(joinedText: string, turns: number): string {
  const hasHangul = /[가-힣]/.test(joinedText);
  if (!hasHangul) {
    const words = joinedText.match(/[A-Za-z']+/g) ?? [];
    const avgWords = turns > 0 ? words.length / turns : 0;
    if (avgWords < 8) return "terse";
    if (avgWords <= 18) return "balanced";
    return "expansive";
  }

  const scores: Record<string, number> = {
    hapsyo_formal: (
      joinedText.match(/(?:습니다|ㅂ니다|십니다|십시오|겠습니까|습니까)[.?!]?/gu) ?? []
    ).length,
    yo_polite: (
      joinedText.match(/(?:에요|예요|어요|아요|죠|세요|군요|네요)[.?!]?/gu) ?? []
    ).length,
    banmal_casual: (
      joinedText.match(/(?:어|아|야|지|다|라|냐|네|군|자)[.?!](?:\s|$)/gu) ?? []
    ).length,
  };

  let bestKey = "neutral";
  let bestVal = 0;
  for (const [k, v] of Object.entries(scores)) {
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  return bestKey;
}

export function analyzeCreative(
  scenes: readonly ScriptSceneRecord[],
  options: CreativeAnalysisOptions = {},
): {
  creative: CreativeAnalysis;
  totalBodyNonSpaceChars: number;
  totalDialogueTurns: number;
} {
  const stats: SceneStats[] = scenes.map((scene) => {
    const fullText = scene.blocks.map((b) => b.text).join("\n");
    const actionText = scene.blocks
      .filter((b) => b.type === "Action")
      .map((b) => b.text)
      .join(" ");
    const charsNoSpace = countNonSpaceChars(fullText);
    const tensionHits = countKeywordHits(fullText, TENSION_KEYWORDS);
    return {
      scene,
      fullText,
      actionChars: countNonSpaceChars(actionText),
      charsNoSpace,
      dialogues: extractSceneDialogues(scene),
      tensionRate: (tensionHits / Math.max(charsNoSpace, 1)) * 1000,
    };
  });

  const n = stats.length;
  const totalBodyNonSpaceChars = stats.reduce(
    (sum, s) => sum + s.charsNoSpace,
    0,
  );
  const safeTotalChars = Math.max(totalBodyNonSpaceChars, 1);

  const cumPcts: number[] = [];
  let runningChars = 0;
  for (const st of stats) {
    runningChars += st.charsNoSpace;
    cumPcts.push(roundTo((runningChars / safeTotalChars) * 100, 2));
  }

  const idxOpen = 0;
  const idxAct1End = sceneIndexById(
    scenes,
    options.act1EndSceneId,
    closestIndexByPct(cumPcts, 25),
  );
  let idxAct2End = sceneIndexById(
    scenes,
    options.act2EndSceneId,
    closestIndexByPct(cumPcts, 75),
  );
  if (idxAct2End < idxAct1End) {
    idxAct2End = Math.min(n - 1, idxAct1End);
  }
  let idxCoda = sceneIndexById(
    scenes,
    options.codaStartSceneId,
    closestIndexByPct(cumPcts, 93),
  );
  if (idxCoda < idxAct2End) {
    idxCoda = Math.min(n - 1, idxAct2End);
  }

  const pickHighestTension = (lo: number, hi: number, fallback: number): number => {
    if (lo > hi || lo < 0 || hi >= n) return fallback;
    let best = lo;
    let bestVal = stats[lo]?.tensionRate ?? -1;
    for (let i = lo + 1; i <= hi; i += 1) {
      const val = stats[i]?.tensionRate ?? -1;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    }
    return best;
  };

  const incitingHi = Math.max(
    1,
    Math.min(idxAct1End, closestIndexByPct(cumPcts, 15)),
  );
  const idxInciting =
    n > 1 ? pickHighestTension(1, Math.min(n - 1, incitingHi), 0) : 0;
  const idxMidpoint = closestIndexByPct(cumPcts, 50);
  const crisisLo = Math.min(closestIndexByPct(cumPcts, 65), idxAct2End);
  const idxCrisis = pickHighestTension(crisisLo, idxAct2End, idxAct2End);
  const idxAct3 = idxAct2End + 1 < n ? idxAct2End + 1 : idxAct2End;
  const climaxHi = idxCoda > idxAct3 ? idxCoda - 1 : idxCoda;
  const idxClimax = pickHighestTension(
    idxAct3,
    Math.min(n - 1, climaxHi),
    idxAct3,
  );
  const idxFinal = n - 1;

  const makeBeat = (idx: number, lo: number, hi: number): TurningPoint => {
    const sc = scenes[idx] ?? scenes[0]!;
    const pct = cumPcts[idx] ?? 0;
    return {
      sceneId: sc.sceneId,
      sceneNumber: sc.sceneNumber,
      cumulativePct: pct,
      targetBandPct: [lo, hi],
      status: beatStatus(pct, lo, hi),
    };
  };

  const turningPoints: Record<string, TurningPoint> = {
    Opening: makeBeat(idxOpen, 0, 5),
    Inciting: makeBeat(idxInciting, 4, 15),
    Act2: makeBeat(idxAct1End, 20, 30),
    Midpoint: makeBeat(idxMidpoint, 45, 55),
    Crisis: makeBeat(idxCrisis, 68, 78),
    Act3: makeBeat(idxAct3, 72, 82),
    Climax: makeBeat(idxClimax, 82, 95),
    Coda: makeBeat(idxCoda, 90, 98),
    Final: makeBeat(idxFinal, 99, 100),
  };

  const sumChars = (lo: number, hi: number): number => {
    let total = 0;
    for (let i = Math.max(0, lo); i <= Math.min(n - 1, hi); i += 1) {
      total += stats[i]?.charsNoSpace ?? 0;
    }
    return total;
  };

  const actProportionsPct = {
    act1: roundTo((sumChars(0, idxAct1End) / safeTotalChars) * 100, 2),
    act2: roundTo(
      (sumChars(idxAct1End + 1, idxAct2End) / safeTotalChars) * 100,
      2,
    ),
    act3: roundTo((sumChars(idxAct2End + 1, n - 1) / safeTotalChars) * 100, 2),
    coda: roundTo((sumChars(idxCoda, n - 1) / safeTotalChars) * 100, 2),
  };

  let seqSlices: Array<[number, number]>;
  if (n < 8) {
    seqSlices = Array.from({ length: n }, (_, i) => [i, i]);
  } else {
    const a1 = splitRange(0, idxAct1End, 2);
    const a2 = splitRange(idxAct1End + 1, idxAct2End, 4);
    const a3PreEnd = idxCoda > idxAct2End + 1 ? idxCoda - 1 : idxAct2End + 1;
    const a3: Array<[number, number]> = [];
    if (idxAct2End + 1 <= a3PreEnd && a3PreEnd < n) {
      a3.push([idxAct2End + 1, a3PreEnd]);
    }
    const lastA3End = a3[a3.length - 1]?.[1] ?? -1;
    if (idxCoda < n && (a3.length === 0 || idxCoda > lastA3End)) {
      a3.push([idxCoda, n - 1]);
    }
    const combined = [...a1, ...a2, ...a3];
    seqSlices = combined.length === 8 ? combined : splitRange(0, n - 1, 8);
  }

  const sequences: SequenceMetric[] = seqSlices.map(([lo, hi], idx) => {
    const sub = stats.slice(lo, hi + 1);
    const chars = sub.reduce((acc, s) => acc + s.charsNoSpace, 0);
    const actionChars = sub.reduce((acc, s) => acc + s.actionChars, 0);
    const combinedTxt = sub.map((s) => s.fullText).join("\n");
    const tHits = countKeywordHits(combinedTxt, TENSION_KEYWORDS);
    const eHits = countKeywordHits(combinedTxt, EMOTION_KEYWORDS);
    const tRate = roundTo((tHits / Math.max(chars, 1)) * 1000, 2);
    const eRate = roundTo((eHits / Math.max(chars, 1)) * 1000, 2);
    const firstSc = sub[0]!.scene;
    const lastSc = sub[sub.length - 1]!.scene;
    return {
      seqIndex: idx + 1,
      sceneIds: sub.map((s) => s.scene.sceneId),
      sceneRange: `${firstSc.sceneNumber}~${lastSc.sceneNumber}`,
      sceneCount: sub.length,
      pctLength: roundTo((chars / safeTotalChars) * 100, 2),
      dialogueTurns: sub.reduce((acc, s) => acc + s.dialogues.length, 0),
      actionRatioPct: roundTo((actionChars / Math.max(chars, 1)) * 100, 1),
      tensionPer1k: tRate,
      emotionPer1k: eRate,
      compositeIntensity: roundTo(tRate + 1.5 * eRate, 2),
    };
  });

  const saggingZones: SaggingZone[] = [];
  if (sequences.length >= 4) {
    const avgT =
      sequences.reduce((acc, s) => acc + s.tensionPer1k, 0) / sequences.length;
    const avgE =
      sequences.reduce((acc, s) => acc + s.emotionPer1k, 0) / sequences.length;
    const sortedComp = [...sequences]
      .map((s) => s.compositeIntensity)
      .sort((a, b) => a - b);
    const medComp = sortedComp[Math.floor(sortedComp.length / 2)] ?? 0;

    sequences.forEach((st, idx) => {
      const isLast = idx === sequences.length - 1;
      const reasons: string[] = [];
      if (
        !isLast &&
        avgT > 0 &&
        st.tensionPer1k < avgT * 0.65 &&
        st.emotionPer1k < Math.max(avgE * 0.8, 0.5)
      ) {
        reasons.push(
          `Low tension (${st.tensionPer1k}/1k < 65% avg ${avgT.toFixed(2)}) without emotional compensation`,
        );
      }
      if (
        st.pctLength > 18 &&
        medComp > 0 &&
        st.compositeIntensity < medComp * 0.8
      ) {
        reasons.push(
          `Overlong sequence (${st.pctLength}% > 18%) with below-median intensity`,
        );
      }
      if (isLast && st.pctLength > 12) {
        reasons.push(`Extended resolution/coda (${st.pctLength}% > 12%)`);
      }
      if (reasons.length > 0) {
        const severity: "LOW" | "MEDIUM" | "HIGH" =
          reasons.length >= 2
            ? "HIGH"
            : st.seqIndex >= 3 && st.seqIndex <= 6
              ? "MEDIUM"
              : "LOW";
        saggingZones.push({
          seqIndex: st.seqIndex,
          sceneIds: st.sceneIds,
          sceneRange: st.sceneRange,
          severity,
          reasons,
        });
      }
    });
  }

  // Character SNA & Voice Distinctiveness
  const spTurns = new Map<string, number>();
  const spChars = new Map<string, number>();
  const spScenes = new Map<string, Set<string>>();
  const spTexts = new Map<string, string[]>();

  let totalDialogueTurns = 0;
  let totalDialogueChars = 0;

  for (const st of stats) {
    for (const d of st.dialogues) {
      if (!d.speaker) continue;
      totalDialogueTurns += 1;
      const dChars = countNonSpaceChars(d.text);
      totalDialogueChars += dChars;
      spTurns.set(d.speaker, (spTurns.get(d.speaker) ?? 0) + 1);
      spChars.set(d.speaker, (spChars.get(d.speaker) ?? 0) + dChars);
      const set = spScenes.get(d.speaker) ?? new Set<string>();
      set.add(st.scene.sceneId);
      spScenes.set(d.speaker, set);
      const list = spTexts.get(d.speaker) ?? [];
      list.push(d.text);
      spTexts.set(d.speaker, list);
    }
  }

  const tracked = [...spTurns.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name]) => name);

  const coOcc = new Map<string, Map<string, number>>();
  for (const name of tracked) {
    coOcc.set(name, new Map<string, number>());
  }

  for (const st of stats) {
    const present = new Set<string>();
    for (const d of st.dialogues) {
      if (coOcc.has(d.speaker)) present.add(d.speaker);
    }
    for (const cname of tracked) {
      if (st.fullText.includes(cname)) {
        present.add(cname);
        const set = spScenes.get(cname) ?? new Set<string>();
        set.add(st.scene.sceneId);
        spScenes.set(cname, set);
      }
    }
    const list = [...present].sort();
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!;
        const b = list[j]!;
        const mapA = coOcc.get(a)!;
        const mapB = coOcc.get(b)!;
        mapA.set(b, (mapA.get(b) ?? 0) + 1);
        mapB.set(a, (mapB.get(a) ?? 0) + 1);
      }
    }
  }

  // Power iteration for Eigenvector Centrality
  let vec = new Map<string, number>(tracked.map((c) => [c, 1]));
  for (let iter = 0; iter < 50; iter += 1) {
    const nxt = new Map<string, number>();
    let sumSq = 0;
    for (const c of tracked) {
      const neighbors = coOcc.get(c)!;
      let val = 0;
      for (const other of tracked) {
        val += (neighbors.get(other) ?? 0) * (vec.get(other) ?? 0);
      }
      nxt.set(c, val);
      sumSq += val * val;
    }
    const norm = Math.sqrt(sumSq);
    if (norm === 0) {
      vec = new Map<string, number>(tracked.map((c) => [c, 0]));
      break;
    }
    vec = new Map<string, number>(
      tracked.map((c) => [c, (nxt.get(c) ?? 0) / norm]),
    );
  }

  const charactersSna: CharacterSnaMetric[] = tracked
    .map((cname) => {
      const turns = spTurns.get(cname) ?? 0;
      const dChars = spChars.get(cname) ?? 0;
      const joined = (spTexts.get(cname) ?? []).join(" ");
      return {
        character: cname,
        sceneCount: spScenes.get(cname)?.size ?? 0,
        turns,
        dialogueChars: dChars,
        dialogueSharePct: roundTo(
          (dChars / Math.max(totalDialogueChars, 1)) * 100,
          1,
        ),
        avgTurnChars: turns > 0 ? roundTo(dChars / turns, 1) : 0,
        eigenvectorCentrality: roundTo(vec.get(cname) ?? 0, 3),
        dominantRegister: detectDominantRegister(joined, turns),
      };
    })
    .sort(
      (a, b) =>
        b.eigenvectorCentrality - a.eigenvectorCentrality || b.turns - a.turns,
    );

  const pairSeen = new Set<string>();
  const coOccurrenceTopPairs: Array<{
    pair: [string, string];
    sharedScenes: number;
  }> = [];
  for (const a of tracked) {
    for (const [b, cnt] of coOcc.get(a)!.entries()) {
      const ordered: [string, string] = a < b ? [a, b] : [b, a];
      const key = `${ordered[0]}\0${ordered[1]}`;
      if (cnt > 0 && !pairSeen.has(key)) {
        pairSeen.add(key);
        coOccurrenceTopPairs.push({ pair: ordered, sharedScenes: cnt });
      }
    }
  }
  coOccurrenceTopPairs.sort((a, b) => b.sharedScenes - a.sharedScenes);

  const active3 = charactersSna.filter((c) => c.turns >= 3);
  const active =
    active3.length >= 2 ? active3 : charactersSna.filter((c) => c.turns >= 1);
  let voiceDistinctivenessScore = 0;
  if (active.length >= 2) {
    const lens = active.map((c) => c.avgTurnChars);
    const mean = lens.reduce((acc, v) => acc + v, 0) / lens.length;
    const variance =
      lens.reduce((acc, v) => acc + (v - mean) ** 2, 0) / lens.length;
    const cv = Math.sqrt(variance) / Math.max(mean, 1);
    const uniqueRegs = new Set(active.map((c) => c.dominantRegister)).size;
    voiceDistinctivenessScore = roundTo(
      Math.min(100, cv * 100 + (uniqueRegs / active.length) * 60),
      1,
    );
  }

  return {
    creative: {
      actProportionsPct,
      turningPoints,
      sequences,
      saggingZones,
      charactersSna,
      coOccurrenceTopPairs: coOccurrenceTopPairs.slice(0, 15),
      voiceDistinctivenessScore,
    },
    totalBodyNonSpaceChars,
    totalDialogueTurns,
  };
}
