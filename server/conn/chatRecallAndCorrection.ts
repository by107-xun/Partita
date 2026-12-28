import { embedReady, embedText } from "../embed";
import {
  type Episode,
  notePicked,
  queryBigramsOf,
  recallEpisodesHybrid,
  recallEpisodesScored,
  recentOwnerMatters,
  removeEpisode,
  recallMissedTheWords,
} from "../memory";
import {
  askedAboutObserved,
  countBlockedLocalOnly,
  pickObserved,
} from "../observed/recall";
import { looksLikeCorrection, pickCorrectionTarget } from "../observed/revise";
import {
  clearSurfaced,
  correctObserved,
  listObserved,
  markObservedRecalled,
  noteSurfaced,
  observedForPeople,
  observedForRecall,
  observedIdOfEpisode,
  recentlySurfaced,
  unlinkOwnerEpisode,
} from "../observed/store";
import { openJobView } from "../openJob";
import { peopleMentioned, personAllNames } from "../peopleGraph";
import { focus } from "../state/focus";
import { lastWork } from "../state/recentWork";

export interface TurnRecallAndCorrectionResult {
  correctionNote: string;
  recalls: Episode[];
  mentionedPeopleHits: ReturnType<typeof peopleMentioned>;
  resolvedMentions: ReturnType<typeof peopleMentioned>;
  mentionedPersonNames: string[];
  homophoneFixes: ReturnType<typeof peopleMentioned>;
  effectiveObsText: string;
  askedObs: ReturnType<typeof askedAboutObserved>;
  observedPicks: ReturnType<typeof pickObserved>;
  blockedLocalOnlyCount: number;
}

export async function runTurnRecallAndCorrection(params: {
  userText: string;
  queryText: string;
  qvec: Float32Array | null;
  proactive: boolean;
  isInstantL1FastTurn: boolean;
  personaScope: string;
}): Promise<TurnRecallAndCorrectionResult> {
  const { userText, queryText, qvec, proactive, isInstantL1FastTurn, personaScope } = params;

  let correctionNote = "";
  const corr = proactive ? null : looksLikeCorrection(userText);
  const lastShown = corr?.wrong ? recentlySurfaced() : null;
  if (corr?.wrong && lastShown) {
    const mineTargets = pickCorrectionTarget(
      userText,
      lastShown.ownerEpisodes.map((e) => ({ id: String(e.id), statement: e.content })),
    );
    if (lastShown.ownerEpisodes.length && mineTargets.length && (corr.notMine || !lastShown.observed.length)) {
      for (const sid of mineTargets) {
        const oid = observedIdOfEpisode(Number(sid));
        if (oid) {
          if (corr.notMine) unlinkOwnerEpisode(oid, userText);
          else correctObserved(oid, userText, corr.givesFix);
        }
        removeEpisode(Number(sid));
      }
      correctionNote = corr.notMine
        ? "主人刚说你提的那件事不是他的，已经从「他的事」里撤掉了。大方认一下就好，别再坚持是他的。"
        : "主人刚说你提的那件事不对，已经作废了；以他说的为准，大方认一下，别再坚持原来的说法。";
    } else if (!corr.notMine && lastShown.observed.length) {
      const groups = [...new Set(lastShown.observed.map((o) => o.groupId).filter((g): g is string => !!g))];
      const sameGroup = groups
        .flatMap((g) => listObserved({ groupId: g }))
        .filter((x) => x.status === "active" && !lastShown.observed.some((o) => o.id === x.id));
      const ids = pickCorrectionTarget(
        userText,
        lastShown.observed,
        sameGroup.map((x) => ({ id: x.id, statement: x.statement })),
      );
      for (const id of ids) {
        const ep = correctObserved(id, userText, corr.givesFix)?.episodeId;
        if (ep != null) removeEpisode(ep);
      }
      correctionNote = ids.length
        ? `主人刚说你提的${ids.length > 1 ? "那几条" : "那条"}见闻不对，已经作废${corr.givesFix ? "，照他的原话另记了一条" : ""}；以他说的为准，大方认一下，别再坚持原来的说法。`
        : "主人说你刚才提的见闻不对，但听不出指的是哪一条 —— 问他一句是哪条，别自己挑一条认错。";
    }
    if (correctionNote) {
      console.log(`[见闻] ${correctionNote}`);
      clearSurfaced();
    }
  }

  let recalls: Episode[];
  if (isInstantL1FastTurn || personaScope === "isolated") {
    recalls = [];
    if (personaScope === "isolated") {
      console.log("[人格·记忆隔离] 当前人格卡启用独立视野：跳过共享个人经历与见闻召回");
    }
  } else if (proactive) {
    recalls = queryText ? recallEpisodesHybrid(queryText, qvec, 3) : [];
  } else {
    let picked = recallEpisodesScored(userText, qvec, 3);
    const onHand = [focus.currentFocus, openJobView(lastWork.lastDshJob)?.goal ?? ""].filter(Boolean).join(" ").trim();
    if (onHand && recallMissedTheWords(picked)) {
      const q2 = `${onHand} ${userText}`;
      const v2 = embedReady() ? await embedText(q2) : null;
      const again = recallEpisodesScored(q2, v2, 3);
      if (again.some((x) => x.hit > 0)) {
        console.log(`[向量] 这句话没词可查（全靠语义蹭），改用手上这件活重捞：${onHand.slice(0, 40)}`);
        picked = again;
      }
    }
    recalls = notePicked(picked);
  }

  const mentionedPeopleHits = proactive || isInstantL1FastTurn || personaScope === "isolated"
    ? []
    : peopleMentioned(userText, 3);
  const resolvedMentions = mentionedPeopleHits.filter((m) => m.id > 0 && !m.others.length && !m.ambiguousMulti);
  const mentionedPersonNames = [...new Set(
    resolvedMentions.flatMap((m) => [m.label, ...personAllNames(m.id)]),
  )].filter((n) => n.length >= 2);
  const homophoneFixes = resolvedMentions.filter((m) => m.homophone && m.as !== m.label);
  let effectiveObsText = userText;
  for (const h of homophoneFixes) effectiveObsText = effectiveObsText.split(h.as).join(h.label);
  if (homophoneFixes.length) {
    console.log(`[人物·同音纠偏] ${homophoneFixes.map((h) => `「${h.as}」→「${h.label}」`).join(" / ")}`);
  }

  const askedObs = proactive || personaScope === "isolated" ? { asked: false, mine: false } : askedAboutObserved(effectiveObsText);
  if (askedObs.mine) {
    const mine = recentOwnerMatters(3).filter((e) => !recalls.some((r) => r.id === e.id));
    if (mine.length) {
      console.log(`[见闻] 他在问派给他的事 → 直接给最近 ${mine.length} 条「他的事」`);
      recalls = [...mine, ...recalls].slice(0, 4);
    }
  }
  const baseObsPool = proactive || isInstantL1FastTurn || personaScope === "isolated"
    ? []
    : observedForRecall(askedObs.asked ? askedObs.channel : undefined, { text: effectiveObsText, vec: qvec });
  const peopleObsPool = !proactive && !isInstantL1FastTurn && personaScope !== "isolated" && mentionedPersonNames.length && (!askedObs.asked || !askedObs.channel)
    ? observedForPeople(mentionedPersonNames)
    : [];
  const obsPool = peopleObsPool.length
    ? [...new Map([...baseObsPool, ...peopleObsPool].map((it) => [it.id, it])).values()]
    : baseObsPool;
  const obsQuery = {
    bigrams: queryBigramsOf(effectiveObsText),
    vec: qvec,
    asked: askedObs,
    now: Date.now(),
    proactive,
    targetModel: "cloud" as const,
    ...(mentionedPersonNames.length ? { mentionedPeople: mentionedPersonNames } : {}),
  };
  const observedPicks = proactive ? [] : pickObserved(obsPool, obsQuery);
  const blockedLocalOnlyCount = proactive ? 0 : countBlockedLocalOnly(obsPool, obsQuery);
  if (blockedLocalOnlyCount > 0) {
    console.log(`[见闻·不出云闸] 有 ${blockedLocalOnlyCount} 条标记为「仅本机」的记录未送入云端模型`);
  }
  if (observedPicks.length) {
    markObservedRecalled(observedPicks.map((p) => p.item.id));
    console.log(`[见闻] ${askedObs.asked ? "他在问" : mentionedPersonNames.length ? `点名人物(${resolvedMentions.map((m) => m.label).join("/")})` : "话题对上了"} → 带上 ${observedPicks.length} 条：${observedPicks.map((p) => p.item.statement.slice(0, 20)).join(" / ")}`);
  }
  if (!proactive) {
    noteSurfaced(
      observedPicks.map((p) => ({ id: p.item.id, statement: p.item.statement, groupId: p.item.groupId })),
      recalls.filter((e) => e.kind === "他的事").map((e) => ({ id: e.id, content: e.content })),
    );
  }

  return {
    correctionNote,
    recalls,
    mentionedPeopleHits,
    resolvedMentions,
    mentionedPersonNames,
    homophoneFixes,
    effectiveObsText,
    askedObs,
    observedPicks,
    blockedLocalOnlyCount,
  };
}
