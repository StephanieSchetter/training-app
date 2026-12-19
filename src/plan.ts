// Turns the program + logged history into what the gym screens show for one session.
import type { Equip, GymProfile } from './engine/weights';
import { gridStep, nudge, oneStepUp, roundDown, roundNearest } from './engine/weights';
import {
  backExtensionGoWeighted, deloadSetCount, rampSets, dipsGoWeighted, lateralBendStageUp, legRaiseLevelUp, LiftCtx, NORDIC_LEVELS, nordicLevelUp, PastResult,
  parseRir, PULLUP_WEEKS, PULLUP_WEIGHTED, pullupsGoWeighted, reduceTenPercent, rptSets, SetTarget, sizedStep, suggestRpt, suggestStraight, usableHistory,
} from './engine/progression';
import { deloadWeekOf, DROP, MOBILITY } from './store';
import type { AppState, Exercise, Program, ProgramItem, Scheme, SessionLog, SetLog } from './store';

export interface PlanItem {
  plannedEx: string;
  ex: string;
  info: Exercise;
  /** Name shown on screen (leg raises show the current level's name). */
  title: string;
  scheme: Scheme;
  pair?: string;
  before?: string;
  swapLabel?: string;
  equip: Equip;
  usesWeight: boolean;
  targets: SetTarget[];
  repsLabel: string[];
  reason: string;
  rest: number;
  isMain: boolean;
  /** A one-off question to ask before the first set on this equipment at this gym. */
  setup?: 'machine' | 'plate' | 'kettlebell';
  level?: number;
  assist?: string;
  /** Extra reps in reserve on top sets today, from an accepted readiness suggestion. */
  rirExtra: number;
  /** RIR target for this exercise this week (the week's default unless the program overrides it). */
  rir: string;
  /** A warm-up exercise: never counted in sets or progression. */
  warmup: boolean;
  /** Short label for an uncounted exercise: "Warm-up", "Practice" or "Power". */
  tag?: string;
  /** Ramp-up sets to do before the first working set of a main lift. Empty until there is a weight to work from. */
  ramp: SetTarget[];
}

export const LATERAL_BEND_STAGES = ['Hands by sides', 'Hands crossed over chest', 'Hands above head'];

/** Stage names for a stage exercise: its own if the program gives them, otherwise the lateral bend's. */
export function stageNames(program: Program, scheme: Scheme): string[] {
  if (scheme.t === 'stage' && scheme.stages?.length) return scheme.stages.map(s => s.name);
  return program.lateralBendStages ?? LATERAL_BEND_STAGES;
}

/** The scheme an exercise uses in a given week (the graded deadlift return changes by week). */
function schemeIn(item: ProgramItem, week: number): Scheme {
  return item.byWeek?.find(b => b.weeks.includes(week))?.scheme ?? item.scheme;
}

/** True when Brad accepted the back-flare changes for this training week. */
export function flareWeek(state: AppState, week: number): boolean {
  return state.tempSwaps.some(t => t.kind === 'back-flare' && t.week === week);
}

/** True for a session done under the back-flare changes: in a flare week, after the flare was accepted. */
function easedOff(state: AppState, s: SessionLog): boolean {
  return state.tempSwaps.some(t => t.kind === 'back-flare' && t.week === s.week && s.startedAt >= t.createdAt);
}

/** The morning check after a session: 'worse' if knee or back was worse, 'none' if it wasn't answered. */
export function checkAfter(state: AppState, sessionId: string): { any: 'ok' | 'worse' | 'none'; backWorse: boolean } {
  const c = state.checkins.find(x => x.sessionId === sessionId);
  if (!c) return { any: 'none', backWorse: false };
  return { any: c.knee === 'worse' || c.back === 'worse' ? 'worse' : 'ok', backWorse: c.back === 'worse' };
}

/** Exercises left out of this session by a swap rule (e.g. kettlebell swings in a back-flare week). */
export function leftOut(state: AppState, session: SessionLog): string[] {
  return state.program!.sessions[session.type].items.filter(i => session.swaps[i.ex] === DROP).map(i => state.program!.exercises[i.ex].name);
}

/** Why exercises are left out today, from the rule that dropped them (back flare, travel, first week back). */
export function leftOutWhy(state: AppState, session: SessionLog): string {
  const p = state.program!;
  const whens = [session.gymId, `week:${session.week}`, 'back-flare'];
  const dropped = p.sessions[session.type].items.filter(i => session.swaps[i.ex] === DROP).map(i => i.ex);
  const labels = [...new Set(dropped.map(ex => p.swaps.find(s => s.from === ex && s.to === DROP && whens.includes(s.when))?.label).filter(Boolean))];
  return labels.length ? labels.join('; ') : 'Left out today';
}

/** Swaps that apply without Brad choosing them: FIFO equipment, a back flare this week, block pulls after a sore knee. */
export function autoSwaps(state: AppState, gymId: string, week: number): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (when: string) => { for (const sw of state.program!.swaps) if (sw.when === when) out[sw.from] = sw.to; };
  // Each gym's own swaps: FIFO equipment, and the band and bodyweight version of every session when travelling
  // (16 Dec 2026). Then any swaps for this week of the block (block 2 week 1: no deadlift while the back settles).
  add(gymId);
  add(`week:${week}`);
  const deadliftSince = (t: number) => state.sessions.some(s => !s.practice && s.startedAt > t && state.sets.some(x => x.sessionId === s.id && (x.plannedExId === 'deadlift')));
  for (const t of state.tempSwaps) {
    if (t.kind === 'block-pull' && !deadliftSince(t.createdAt)) add('knee-after-deadlift');
  }
  // A back flare outranks the block pull: no deadlift variation at all that week.
  for (const t of state.tempSwaps) if (t.kind === 'back-flare' && t.week === week) add('back-flare');
  return out;
}

/** Working sets of one exercise in one session, grouped by set number. */
function sessionResult(sets: SetLog[], session: SessionLog, worseBefore: boolean, deloadWeek: number | null): PastResult | null {
  const work = sets.filter(s => !s.rampUp && !s.extra).sort((a, b) => a.setNo - b.setNo);
  if (!work.length) return null;
  const bySet = new Map<number, SetLog[]>();
  for (const s of work) bySet.set(s.setNo, [...(bySet.get(s.setNo) ?? []), s]);
  return {
    gymId: session.gymId,
    weight: work[0].weight ?? 0,
    // each-leg lifts: both legs have to get there, so the lower side counts
    reps: [...bySet.values()].map(g => Math.min(...g.map(x => x.reps))),
    excused: !!(session.badDay || session.readinessAccepted || session.readiness?.accepted || worseBefore),
    deload: session.week === deloadWeek,
    topRir: work.filter(s => s.setNo === work[0].setNo).reduce<number | null>((low, s) => (s.rir === null || low === null ? null : Math.min(low, s.rir)), Infinity),
    weights: [...bySet.values()].map(g => g[0].weight ?? 0),
    rirs: [...bySet.values()].map(g => (g.some(x => x.rir == null) ? null : Math.min(...g.map(x => x.rir as number)))),
  };
}

export interface Past { session: SessionLog; sets: SetLog[]; result: PastResult }

export function pastFor(state: AppState, exId: string, before: SessionLog): Past[] {
  const real = state.sessions.filter(s => !s.practice).sort((a, b) => a.startedAt - b.startedAt);
  // A miss is excused when the check-in the morning after the previous gym session was "worse" (6.6).
  const worseBefore = (s: SessionLog) => {
    const prev = real.filter(p => p.type !== MOBILITY && p.startedAt < s.startedAt).at(-1);
    const c = prev && state.checkins.find(x => x.sessionId === prev.id);
    return !!c && (c.knee === 'worse' || c.back === 'worse');
  };
  return real
    .filter(s => s.id !== before.id && s.startedAt < before.startedAt && !s.technique)
    .filter(s => !state.program?.restarts?.some(r => r.ex === exId && s.date < r.from))
    .map(session => {
      const sets = state.sets.filter(x => x.sessionId === session.id && x.exId === exId);
      const result = sessionResult(sets, session, worseBefore(session), deloadWeekOf(state.program));
      return result ? { session, sets, result } : null;
    })
    .filter((x): x is Past => x !== null);
}

/** A machine Brad has marked as the same at both gyms (on either gym's settings). */
export const sharedMachine = (state: AppState, ex: string) => state.profiles.some(p => p.sharedMachines?.includes(ex));

/** Same machine at both gyms: every past session counts as if done at this gym. */
export function asThisGym(past: Past[], gymId: string): Past[] {
  return past.map(p => (p.session.gymId === gymId ? p : { ...p, session: { ...p.session, gymId }, result: { ...p.result, gymId } }));
}

/** Machines differ between gyms, so weights aren't copied across (23 Nov 2026). When the latest session of a machine
 *  lift was at the other gym, the weights last used at this gym go up by the percentage gained there since leaving
 *  (never down), and the session aims to match those reps rather than adding a step on top of the estimate. */
export function carryAcrossGyms(past: Past[], gym: GymProfile, ex: string, equip: string): Past[] {
  if (equip !== 'machine') return past;
  const real = past.filter(p => !p.result.deload);
  const latest = real.at(-1);
  if (!latest || latest.session.gymId === gym.id) return past;
  const idx = real.map(p => p.session.gymId).lastIndexOf(gym.id);
  if (idx < 0) return past;
  const here = real[idx];
  const strength = (p: Past) => Math.max(...p.sets.filter(s => s.weight != null && !s.rampUp && !s.extra).map(s => s.weight! * (1 + s.reps / 30)));
  const ratio = Math.max(1, strength(latest) / strength(real[idx + 1]));
  // A lighter opening set (a leftover warm-up) counts as the heavier set after it. The estimate never passes the
  // heavier of this gym's last weight and the weight just lifted at the other gym, so the jump stays sensible.
  const latestTop = Math.max(...latest.sets.filter(s => s.weight != null && !s.rampUp && !s.extra).map(s => s.weight!));
  const scaled = (w: number) => roundNearest(Math.min(w * ratio, Math.max(w, latestTop)), equip as never, gym, ex);
  const hereWeights = here.result.weights ?? [here.result.weight];
  const levelled = hereWeights.map((_, i) => Math.max(...hereWeights.slice(i)));
  const sets = here.sets.map(s => (s.weight == null || s.rampUp || s.extra ? s : { ...s, weight: scaled(levelled[s.setNo - 1] ?? s.weight), reps: Math.max(1, s.reps - 1), rir: null }));
  const weights = levelled.map(scaled);
  return [...past, {
    session: { ...latest.session, gymId: gym.id },
    sets,
    result: { ...here.result, gymId: gym.id, weight: weights[0], weights, reps: here.result.reps.map(r => Math.max(1, r - 1)), rirs: weights.map(() => null), topRir: null, excused: true },
  }];
}

/** Side plank holds aim no higher than this. */
export const HOLD_CAP = 45;

/** Side plank aim for one set and side (Brad, 5 Nov 2026): one thing at a time. Each hold builds 5 seconds a time
 *  (same set and side as last time) up to 45 s, with the dips unchanged until every set and side held 45 s last time;
 *  then every set aims one more dip (to the top of the range), the holds staying at 45 s. A stage that only adds a set
 *  carries the other sets' aims on, and the new set starts at the bottom of the range with a 30 s hold; a stage with a
 *  new movement (the top-leg lift) starts the dips again at the bottom. lastTime: every set of the last session. */
export function sidePlankAim(item: PlanItem, last: SetLog | undefined, fallbackReps: number, lastTime: SetLog[] = []) {
  const sc = item.scheme;
  if (sc.t !== 'stage') return { reps: fallbackReps, hold: null, sameStage: false, note: '' };
  const setsAt = (n: number | undefined) => (n ? sc.stages?.[n - 1]?.sets : undefined) ?? sc.sets;
  const sameStage = !!last && last.level === item.level;
  const addsSets = !!last && !sameStage && (last.level ?? 1) < (item.level ?? 1) && setsAt(item.level) > setsAt(last.level);
  const carry = sameStage || addsSets;
  const work = lastTime.filter(s => !s.rampUp && !s.extra);
  const allHeld = work.length > 0 && work.every(s => s.holdSec == null || s.holdSec >= HOLD_CAP);
  const top = sc.range[1];
  const reps = last && carry ? Math.min(top, Math.max(sc.range[0], last.reps + (sameStage && allHeld ? 1 : 0))) : fallbackReps;
  const newSet = !last && work.length > 0;
  const hold = last?.holdSec != null ? Math.min(HOLD_CAP, last.holdSec + (carry ? 5 : 0)) : newSet || sc.hold ? 30 : null;
  const note = !last ? (newSet ? 'a new set: build the hold to 45 s first, then the dips' : sc.hold ? 'starting fresh: the hold builds 5 s a time to 45 s, then the dips' : '')
    : !carry ? 'new stage: the dips start again at the bottom'
    : reps === top && hold === HOLD_CAP && last.reps >= top ? `${top} dips and 45 s: the top of this stage`
    : sameStage && allHeld ? 'every set held 45 s last time, so one more dip'
    : 'same dips until every set and side holds 45 s; 5 s more hold than last time';
  return { reps, hold, sameStage, note };
}

/** Most recent logged set for "last time" under the target. */
export function lastSet(state: AppState, exId: string, setNo: number, side: string | undefined, session: SessionLog, perGym: boolean): SetLog | undefined {
  const past = pastFor(state, exId, session).filter(p => !perGym || sharedMachine(state, exId) || p.session.gymId === session.gymId);
  return past.at(-1)?.sets.find(s => s.setNo === setNo && s.side === side && !s.rampUp && !s.extra);
}

const range = (r: [number, number]) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`);

/** Progressive overload on every exercise (Brad, 9 Nov 2026): each set aims for one more rep than the same set
 *  last time (the lower side for each-side moves), kept within the range. No comparable last time -> the bottom. */
function moreReps(last: { sets: SetLog[] } | undefined, n: number, r: [number, number]): number[] {
  return Array.from({ length: n }, (_, i) => {
    const done = last?.sets.filter(x => x.setNo === i + 1 && !x.rampUp && !x.extra) ?? [];
    return done.length ? Math.min(r[1], Math.max(r[0], Math.min(...done.map(x => x.reps)) + 1)) : r[0];
  });
}
const aimLabel = (reps: number, r: [number, number]) => (reps > r[0] ? String(reps) : range(r));

/** Back in a gym after time away (Brad, 17 Dec 2026): the last time this session was done it was the band version,
 *  or it was more than 10 days ago (a normal week is 7). The first session of each gym day then starts 10% under. */
export function backFromAway(state: AppState, session: SessionLog): boolean {
  if ((state.program?.block ?? 1) < 2 || session.gymId === 'travel' || !session.type.startsWith('gym')) return false;
  const prev = state.sessions
    .filter(s => !s.practice && !s.technique && s.type === session.type && s.id !== session.id && s.startedAt < session.startedAt && s.finishedAt)
    .sort((a, b) => a.startedAt - b.startedAt).at(-1);
  if (!prev) return false;
  if (prev.gymId === 'travel') return true;
  return (Date.parse(session.date) - Date.parse(prev.date)) / 86400000 > 10;
}

export function buildPlan(state: AppState, session: SessionLog): PlanItem[] {
  const program = state.program!;
  const gym: GymProfile = state.profiles.find(p => p.id === session.gymId)!;
  const week = session.week;
  const deload = week === deloadWeekOf(program);
  const flare = flareWeek(state, week);
  const everyItem = Object.values(program.sessions).flatMap(s => s.items);

  let mainLiftsSoFar = 0;
  let rampedSoFar = 0;
  return program.sessions[session.type].items.filter(item => session.swaps[item.ex] !== DROP).map(item => {
    const ex = session.swaps[item.ex] ?? item.ex;
    const swapped = ex !== item.ex;
    const info = program.exercises[ex];
    const past = info.equip === 'machine' && sharedMachine(state, ex)
      ? asThisGym(pastFor(state, ex, session), session.gymId)
      : carryAcrossGyms(pastFor(state, ex, session), state.profiles.find(p => p.id === session.gymId)!, ex, info.equip);
    // The deadlift follows the physio's graded return, so "felt very easy" never speeds it up.
    const graded = ex === 'deadlift' || ex === 'block_pull';
    const history = past.map(p => (graded ? { ...p.result, topRir: null } : p.result));
    const byWeek = item.byWeek?.find(b => b.weeks.includes(week));
    let equip = info.equip;
    let scheme = schemeIn(item, week);
    let title = info.name;
    let level: number | undefined;
    let assist: string | undefined;
    if (swapped) {
      // A swapped-in exercise that has its own place in the program brings its own scheme (back extension);
      // any other bodyweight move keeps the set count and has no weight rules.
      const home = everyItem.find(i => i.ex === ex && !i.warmup);
      const viaSwap = program.swaps.find(s => s.from === item.ex && s.to === ex && s.scheme)?.scheme;
      if (home) scheme = schemeIn(home, week);
      else if (viaSwap) scheme = viaSwap;
      else if (info.equip === 'bodyweight') scheme = { t: 'log', sets: setCount(scheme), reps: 10 };
    }

    let targets: SetTarget[] = [];
    let repsLabel: string[] = [];
    // Back-off weights earned last time, before they are stepped under this session's top set.
    let earned: SetTarget[] | null = null;
    let reason = '';
    // The scheme the session screen works with, when it differs from the program's (weighted lateral bend).
    let shown: typeof scheme | undefined;
    const ctx = (): LiftCtx => ({ exId: ex, equip, gym, week, rirTarget: parseRir(byWeek?.rir ?? program.rirByWeek[week]) });

    switch (scheme.t) {
      case 'rpt': {
        const s = suggestRpt(scheme.reps, history, ctx());
        targets = s.sets; reason = s.reason; repsLabel = scheme.reps.map(String);
        // First reverse-pyramid week after straight-set weeks (deadlift, week 3): one step up only if
        // every straight set was completed; either way the top set starts at the bottom of the range.
        const prev = past.filter(p => !p.result.deload).at(-1);
        const before = prev && !swapped ? schemeIn(item, prev.session.week) : undefined;
        if (prev && before && (before.t === 'fixed' || before.t === 'straight') && week > 1) {
          const need = before.t === 'fixed' ? before.reps : before.range[1];
          const earned = prev.result.reps.length >= before.sets && prev.result.reps.every(r => r >= need);
          const top = earned ? oneStepUp(prev.result.weight, equip, gym, ex) : roundNearest(prev.result.weight, equip, gym, ex);
          targets = rptSets(top, scheme.reps, scheme.reps[0], ctx());
          reason = earned ? 'All straight sets done: one step up, now reverse pyramid' : 'Same weight, now reverse pyramid';
        } else {
          // Back-off sets never go below what was already done for their reps last time (15 Oct 2026: the
          // 10% drops from an unchanged top set were suggesting less than Brad had just lifted). Hit the
          // target -> keep that weight; 2 or more reps over -> one step up. Never above the top set.
          const last = past.filter(p => !p.result.deload && (equip !== 'machine' || p.session.gymId === gym.id)).at(-1);
          const wasRpt = !!last && schemeIn(item, last.session.week).t === 'rpt';
          const top = targets[0]?.weight;
          if (last && wasRpt && top != null) {
            targets = targets.map((t, i) => {
              if (i === 0 || t.weight === null) return t;
              const done = last.sets.filter(x => x.setNo === i + 1 && !x.rampUp && !x.extra && x.weight != null);
              if (!done.length) return t;
              const w = Math.min(...done.map(x => x.weight!));
              const reps = Math.min(...done.map(x => x.reps));
              const rir = Math.min(...done.map(x => x.rir ?? 0));
              const rirKnown = done.every(x => x.rir != null) ? rir : null;
              const want = scheme.reps[i];
              const same = roundNearest(w, equip, gym, ex);
              // 10 Nov 2026 (Brad, iso row: 30 x 10 and 25 x 10 last time, then asked for 35 x 10 and 30 x 12):
              // a back-off set short of its target stays at the weight it was done at, for one more rep. The
              // 10%-drop formula never pushes it above what was actually managed.
              if (reps < want) {
                const weight = Math.min(top, same);
                const aim = weight === w ? reps + 1 : want;
                repsLabel[i] = String(aim);
                return { ...t, weight, reps: aim };
              }
              // 27 Oct 2026: back-off sets progress like the top set. At the top of their range (2 over the
              // target) or with 4+ in reserve, one step up; otherwise the same weight for one more rep.
              const up = reps >= want + 2 || rir >= 4;
              const weight = Math.min(top, up ? sizedStep(w, reps, rirKnown, want, ctx()) : same);
              // One more rep only at exactly the weight done last time. A different weight (e.g. 16 kg at Port
              // Hedland rounding to 15 in Adelaide) aims for the set's own target (28 Oct 2026).
              const aim = weight === w ? Math.min(want + 2, reps + 1) : want;
              repsLabel[i] = String(aim);
              return { ...t, weight, reps: aim };
            });
            earned = targets.slice();
            // Each back-off set stays lighter than the set before it: when rounding to this gym's steps makes
            // two sets the same (16 and 14 both becoming 15), the later one goes one step down (28 Oct 2026).
            for (let i = 1; i < targets.length; i++) {
              const prevW = targets[i - 1].weight, t = targets[i];
              if (prevW == null || t.weight == null || t.weight < prevW) continue;
              const down = nudge(prevW, -1, equip, gym, ex);
              if (down >= prevW || down <= 0) continue;
              targets[i] = { ...t, weight: down, reps: scheme.reps[i] };
              repsLabel[i] = String(scheme.reps[i]);
            }
          }
        }
        // The top set's "one more rep" shows on screen too (9 Nov 2026), not only the scheme's own number.
        if (targets[0] && targets[0].reps > scheme.reps[0]) repsLabel[0] = String(targets[0].reps);
        break;
      }
      case 'bwload': {
        const sets = scheme.sets;
        const top = scheme.range[1];
        const steady = past.filter(p => !easedOff(state, p.session));
        const loaded = steady.filter(p => p.sets.some(s => s.weight));
        const ready = loaded.length > 0 || steady.some(p => backExtensionGoWeighted(p.sets.filter(s => !s.rampUp && !s.extra).map(s => ({ reps: s.reps, rir: s.rir })), sets, top));
        let weight: number | null = null;
        if (flare) {
          // Back-flare week: bodyweight, or the last load that wasn't followed by a "back worse" morning.
          const calm = [...past].reverse().find(p => !checkAfter(state, p.session.id).backWorse);
          weight = calm?.sets.find(s => s.setNo === 1 && !s.rampUp && !s.extra)?.weight || null;
          reason = 'Back-flare week: no increase';
        } else if (ready) {
          const s = suggestStraight(sets, scheme.range, loaded.map(p => p.result), { exId: ex, equip: 'added', gym, week: Math.max(week, 2) }, true);
          weight = loaded.length ? s.sets[0].weight : 2.5;
          reason = loaded.length ? s.reason : '3 × 12 felt easy: now holding a plate';
        }
        if (weight) { equip = 'added'; title = `${info.name} (weighted)`; }
        const r = scheme.range;
        // Same load as last time -> one more rep per set; a new load starts at the bottom of the range.
        const prevBw = steady.at(-1);
        const prevW = prevBw?.sets.find(x => !x.rampUp && !x.extra)?.weight ?? null;
        const aims = !flare && prevW === weight ? moreReps(prevBw, sets, r) : Array(sets).fill(r[0]);
        targets = aims.map(reps => ({ weight, reps }));
        repsLabel = aims.map(x => aimLabel(x, r));
        if (!reason && !flare && prevW === weight && aims.some(x => x > r[0])) reason = 'Same load, one more rep on each set';
        break;
      }
      case 'stage': {
        const sc = scheme;
        const names = stageNames(program, sc);
        const setsAt = (n: number) => sc.stages?.[n - 1]?.sets ?? sc.sets;
        let stage = 1;
        let topDone = false;
        for (const p of past) {
          if (easedOff(state, p.session)) continue; // an eased-off session never counts towards moving up
          const at: number = p.sets[0]?.level ?? stage;
          // Brad can move himself up a stage on the day (27 Oct 2026); the logged stage then stands.
          if (at > stage) stage = Math.min(at, names.length);
          const rows = p.sets.filter(s => !s.rampUp && !s.extra).map(s => ({ setNo: s.setNo, side: s.side, reps: s.reps, controlled: !!s.controlled }));
          const passed = lateralBendStageUp(rows, setsAt(at), sc.range[1]);
          if (at === stage && stage < names.length && passed) stage++;
          else if (at === names.length && stage === names.length && passed) topDone = true;
        }
        // Lateral bend after the last stage (Brad, 9 Nov 2026): a plate or dumbbell hugged to the chest, 5 kg at
        // first, then straight sets that go up 2.5 kg once every set, both sides, reaches the top of the range.
        const loaded = past.filter(p => !easedOff(state, p.session) && p.sets.some(s => s.weight));
        if (!sc.hold && !flare && (topDone || loaded.length)) {
          const sets = setsAt(names.length);
          equip = 'added';
          const s = loaded.length ? suggestStraight(sets, sc.range, loaded.map(p => p.result), { ...ctx(), equip, week: Math.max(week, 2) }, true) : null;
          targets = s ? s.sets : Array.from({ length: sets }, () => ({ weight: 5, reps: sc.range[0] }));
          reason = s ? s.reason : `Stage ${names.length} done at ${sc.range[1]} on every set: now holding a weight`;
          title = `${info.name} (weighted, hug the weight to your chest)`;
          shown = { t: 'straight', sets, range: sc.range };
          repsLabel = targets.map(t => (t.reps > sc.range[0] ? String(t.reps) : range(sc.range)));
          break;
        }
        level = flare ? Math.max(1, stage - 1) : stage;
        title = `${info.name} · Stage ${level}: ${names[level - 1]}`;
        const atLevel = sc.hold ? undefined : past.filter(p => !easedOff(state, p.session) && (p.sets[0]?.level ?? 1) === level).at(-1);
        const stAims = moreReps(atLevel, setsAt(level), sc.range);
        targets = stAims.map(reps => ({ weight: null, reps }));
        repsLabel = stAims.map(x => (sc.hold ? range(sc.range) : aimLabel(x, sc.range)) + (sc.hold ? ' + hold' : ''));
        reason = flare && stage > 1 ? 'Back-flare week: one stage easier' : '';
        break;
      }
      case 'straight': case 'fixed': case 'log': {
        const r: [number, number] = scheme.t === 'straight' ? scheme.range : [scheme.reps, scheme.reps];
        if (scheme.t === 'straight' && equip === 'bodyweight' && !item.warmup) {
          // Band and bodyweight moves (travel, 16 Dec 2026): one more rep on each set than last time, up to the top
          // of the range. Every set at the top last time: a heavier band (or slower lowering), back to the bottom.
          const last = past.at(-1);
          const topped = !!last && last.result.reps.length >= scheme.sets && last.result.reps.every(x => x >= r[1]);
          const aims = topped ? Array(scheme.sets).fill(r[0]) : moreReps(last, scheme.sets, r);
          targets = aims.map(reps => ({ weight: null, reps }));
          reason = topped ? `Every set reached ${r[1]} last time: use a heavier tube or band (or add load), and start again at ${r[0]}` : aims.some(x => x > r[0]) ? 'One more rep on each set' : '';
        } else if (scheme.t === 'log' || equip === 'bodyweight') {
          targets = Array.from({ length: scheme.sets }, () => ({ weight: null, reps: r[0] }));
          reason = '';
        } else {
          const s = suggestStraight(scheme.sets, r, history, ctx(), false, scheme.t === 'straight');
          targets = s.sets; reason = s.reason;
        }
        const unit = scheme.t === 'fixed' && scheme.unit ? ` ${scheme.unit}` : '';
        // A set aiming above the bottom of the range shows that aim (9 Nov 2026); otherwise the range.
        repsLabel = targets.map(t => (t.reps > r[0] ? String(t.reps) : range(r)) + unit);
        break;
      }
      case 'pullup': {
        const bw = past.filter(p => p.sets.every(s => !s.weight));
        if (pullupsGoWeighted(bw.map(p => p.result.reps))) {
          equip = 'added';
          const weighted = history.filter(h => h.weight > 0);
          const sc = PULLUP_WEIGHTED.scheme;
          if (!weighted.length) {
            targets = sc.map(reps => ({ weight: PULLUP_WEIGHTED.startAddedKg, reps }));
            reason = '3 × 8 strict done: now weighted';
          } else {
            const s = suggestRpt(sc, weighted, { ...ctx(), week: Math.max(week, 2) });
            targets = s.sets; reason = s.reason;
          }
          repsLabel = sc.map(String);
          title = 'Pull-up (weighted)';
        } else {
          const row = program.block === 1 ? PULLUP_WEEKS[week] : undefined;
          if (row) {
            targets = Array.from({ length: row.sets }, () => ({ weight: null, reps: row.reps[0] }));
            repsLabel = targets.map(() => range(row.reps) + (row.note ? ` ${row.note}` : ''));
          } else {
            // After block 1's weekly table: 3 sets, one more rep on each than last time, until 3 × 8 makes them weighted.
            const pr: [number, number] = [4, 8];
            const aims = moreReps(bw.at(-1), 3, pr);
            targets = aims.map(reps => ({ weight: null, reps }));
            repsLabel = aims.map(x => aimLabel(x, pr));
          }
        }
        break;
      }
      case 'legraise': {
        const levels = program.legRaiseLevels;
        level = 1;
        for (const p of past) {
          const cur = levels[level - 1];
          const lv: number = p.sets[0]?.level ?? level;
          if (lv === level && level < levels.length && legRaiseLevelUp(p.sets.map(s => ({ reps: s.reps, controlled: !!s.controlled })), cur.range[1])) level++;
        }
        const cur = levels[level - 1];
        title = `Level ${level}: ${cur.name}`;
        const lrAims = moreReps(past.filter(p => (p.sets[0]?.level ?? 1) === level).at(-1), cur.sets, cur.range);
        targets = lrAims.map(reps => ({ weight: null, reps }));
        repsLabel = lrAims.map(x => aimLabel(x, cur.range));
        break;
      }
      case 'dips': {
        // Bodyweight until 4 x 10 (or a weight agreed at a review), then weighted as a reverse pyramid
        // 6/8/10 like weighted pull-ups (changed 18 Oct 2026 from weighted straight sets).
        const bw = past.filter(p => p.sets.every(s => !s.weight));
        const weighted = history.filter(h => h.weight > 0);
        // The latest weight agreed at a review stands until dips are next done after that review (28 Oct 2026).
        const start = program.coachWeights?.filter(c => c.ex === ex && session.date > c.from).at(-1);
        const doneSince = !!start && past.some(p => p.session.date > start.from && p.sets.some(s => s.weight));
        if (weighted.length || start || bw.some(p => dipsGoWeighted(p.result.reps))) {
          equip = 'added';
          const sc = PULLUP_WEIGHTED.scheme;
          if (!weighted.length || (start && !doneSince)) {
            targets = rptSets(start?.kg ?? 2.5, sc, sc[0], { ...ctx(), equip });
            reason = start ? `Agreed at your review on ${new Date(start.from + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}: now weighted` : '4 × 10 done: now weighted';
          } else {
            const s = suggestRpt(sc, weighted, { ...ctx(), equip, week: Math.max(week, 2) });
            targets = s.sets; reason = s.reason;
          }
          repsLabel = sc.map(String);
          title = 'Dips (weighted)';
        } else {
          const dr = (scheme as { range: [number, number] }).range;
          const dAims = moreReps(bw.at(-1), scheme.sets, dr);
          targets = dAims.map(reps => ({ weight: null, reps }));
          repsLabel = dAims.map(x => aimLabel(x, dr));
        }
        break;
      }
      case 'nordic': {
        let li = 0;
        for (const p of past) {
          const at = p.sets.every(s => s.assist === NORDIC_LEVELS[li]);
          if (at && li < NORDIC_LEVELS.length - 1 && nordicLevelUp(p.result.reps)) li++;
        }
        assist = NORDIC_LEVELS[li];
        const nr = (scheme as { range: [number, number] }).range;
        const nAims = moreReps(past.filter(p => p.sets.every(s => s.assist === assist)).at(-1), scheme.sets, nr);
        targets = nAims.map(reps => ({ weight: null, reps }));
        repsLabel = nAims.map(x => aimLabel(x, nr));
        break;
      }
    }

    // A starting weight set in the program replaces "find your load" the first time the lift is done.
    // It is only a pre-fill: whatever is actually logged is what progression works from.
    if (item.startWeight != null && !swapped && !past.length && equip !== 'bodyweight' && targets.length && targets.every(t => t.weight === null)) {
      const w = roundNearest(item.startWeight, equip, gym, ex);
      targets = scheme.t === 'rpt' ? rptSets(w, targets.map(t => t.reps), targets[0].reps, ctx()) : targets.map(t => ({ ...t, weight: w }));
      reason = 'Starting weight from your program';
    }

    // A weight agreed at a review stands in for the suggestion until the lift is next done. After that,
    // progression carries on from whatever was actually logged.
    // Only for sessions after the review it was agreed at.
    const agreed = program.coachWeights?.filter(c => c.ex === ex && (!c.gym || c.gym === gym.id) && session.date > c.from).at(-1);
    // 10 Nov 2026: an agreed weight already lifted last time is spent; it never pulls the reps back to the bottom.
    const lastAt = past.filter(p => !agreed?.gym || !p.session.gymId || p.session.gymId === agreed.gym).at(-1);
    const lastTop = lastAt?.sets.find(s => !s.rampUp && !s.extra)?.weight ?? null;
    const spent = !!agreed && lastTop != null && roundNearest(lastTop, equip, gym, ex) === roundNearest(agreed.kg, equip, gym, ex);
    if (agreed && !spent && scheme.t !== 'dips' && !deload && equip !== 'bodyweight' && targets.length && !past.some(p => p.session.date > agreed.from && (!agreed.gym || !p.session.gymId || p.session.gymId === agreed.gym))) {
      const w = roundNearest(agreed.kg, equip, gym, ex);
      const before = earned ?? targets;
      // A fresh agreed top set aims for the scheme's own reps, not the "one more rep" carried from last time.
      if (scheme.t === 'rpt') { targets = rptSets(w, scheme.reps, scheme.reps[0], ctx()); repsLabel = scheme.reps.map(String); }
      else targets = targets.map(t => ({ ...t, weight: w }));
      // Back-off sets keep what last time earned when that is heavier (28 Oct 2026: 50 kg x 12 on every leg
      // curl set, then a 57.5 top set agreed, should not send the last set back to 47.5), still under the set before.
      if (scheme.t === 'rpt') {
        for (let i = 1; i < targets.length; i++) {
          const b = before[i], t = targets[i], prev = targets[i - 1].weight;
          if (!b || b.weight == null || t.weight == null || prev == null || b.weight <= t.weight || b.weight >= prev) continue;
          targets[i] = b;
          repsLabel[i] = String(b.reps);
        }
      }
      reason = `Agreed at your review on ${new Date(agreed.from + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}`;
    }

    // Week 8: half the sets at week 7's weights; nothing here feeds progression.
    if (deload && scheme.t !== 'pullup') {
      const last = usableHistory(history, ctx()).at(-1);
      const lastSets = past.filter(p => !p.result.deload && (equip !== 'machine' || p.session.gymId === gym.id)).at(-1)?.sets ?? [];
      const n = deloadSetCount(targets.length);
      targets = targets.slice(0, n).map((t, i) => {
        const prev = lastSets.find(s => s.setNo === i + 1 && !s.rampUp && !s.extra)?.weight ?? last?.weight ?? null;
        return { reps: t.reps, weight: prev === null || equip === 'bodyweight' ? t.weight : roundNearest(prev, equip, gym, ex) };
      });
      repsLabel = repsLabel.slice(0, n);
      reason = 'Deload: week 7 weights, half the sets';
    }

    // Morning check (physio, Oct 2026): "worse" after the last session with this main lift holds its weight
    // next time. Deadlift is stricter: no answered check-in also holds.
    const lastTime = past.at(-1);
    const isDeadlift = ex === 'deadlift' || ex === 'block_pull';
    if (!deload && item.scheme.t === 'rpt' && lastTime && targets[0]?.weight != null) {
      const check = checkAfter(state, lastTime.session.id).any;
      const held = roundNearest(lastTime.result.weight, equip, gym, ex);
      if ((check === 'worse' || (isDeadlift && check === 'none')) && targets[0].weight > held) {
        targets = scheme.t === 'rpt' ? rptSets(held, targets.map(t => t.reps), targets[0].reps, ctx()) : targets.map(t => ({ ...t, weight: held }));
        reason = check === 'worse' ? 'Held: knee or back was worse the next morning' : 'Held: no morning check-in after the last deadlift session';
      }
    }

    // Next-morning rule (6.7): a confirmed "10% lighter next time" applies until this lift is next logged.
    const reduction = deload ? undefined : state.reductions.find(r => r.exId === ex && !past.some(p => p.session.startedAt > r.createdAt));
    if (reduction && targets[0]?.weight != null) {
      const c = ctx();
      const top = reduceTenPercent(targets[0].weight, c);
      targets = scheme.t === 'rpt' || equip === 'added' && item.scheme.t === 'pullup'
        ? rptSets(top, targets.map(t => t.reps), targets[0].reps, c)
        : targets.map(t => ({ ...t, weight: t.weight === null ? null : reduceTenPercent(t.weight, c) }));
      reason = `10% lighter after your ${reduction.because} check-in`;
    }

    // Back after time away (block 2): weighted lifts start 10% under the last weights logged, at the scheme's own reps,
    // so the first week back is comfortably inside what was done before the break.
    // (Weights from the result, which carries machine weights across gyms.)
    const lastWeights = (past.at(-1)?.result.weights ?? []).filter(w => w > 0);
    if (!reduction && (program.reentryWeeks?.includes(week) || backFromAway(state, session)) && lastWeights.length && targets[0]?.weight != null) {
      const c = ctx();
      // About 10% under: when rounding lands within 7.5% of the last weight, one step lighter (32 kg -> 27.5, not 30).
      const under = (w: number) => {
        const x = reduceTenPercent(w, c);
        const down = nudge(x, -1, equip, gym, ex);
        return x > w * 0.925 + 1e-6 && down > 0 && down < x ? down : x;
      };
      const top = under(lastWeights[0]);
      // Weighted dips and pull-ups are a reverse pyramid too (6/8/10), each set 5 kg under the one before.
      const pyramid = scheme.t === 'rpt' ? scheme.reps : equip === 'added' && (scheme.t === 'dips' || scheme.t === 'pullup') ? PULLUP_WEIGHTED.scheme : null;
      if (pyramid) { targets = rptSets(top, pyramid, pyramid[0], c); repsLabel = pyramid.map(String); }
      else {
        const r0 = scheme.t === 'straight' ? scheme.range[0] : scheme.t === 'fixed' || scheme.t === 'log' ? scheme.reps : targets[0].reps;
        targets = targets.map((t, i) => ({ weight: under(lastWeights[i] ?? lastWeights[0]), reps: r0 }));
        repsLabel = targets.map(() => (scheme.t === 'straight' ? range(scheme.range) : String(r0)));
      }
      reason = 'First week back: 10% under your last weights, stopping well short of failure';
    }

    // Accepted readiness adjustment (8.1): 25–49 drops one set from main lifts; 50–74 and 25–49 add 1 RIR.
    const isMainLift = item.scheme.t === 'rpt';
    const ready = session.readiness?.accepted ? session.readiness.score : null;
    if (ready !== null && ready < 50 && isMainLift && targets.length > 1) {
      targets = targets.slice(0, -1);
      repsLabel = repsLabel.slice(0, -1);
    }
    const rirExtra = ready !== null && ready < 75 ? 1 : 0;

    const usesWeight = equip !== 'bodyweight';
    // Technique session (20 Dec 2026): about 60% of the weights, rounded down; no warm-up sets needed.
    if (session.technique && usesWeight) {
      targets = targets.map(t => {
        if (t.weight === null) return t;
        const raw = t.weight * 0.6;
        const w = roundDown(raw, equip, gym, ex);
        return { ...t, weight: Math.abs(w - raw) < 1e-6 ? Math.floor(raw / 2.5) * 2.5 : w };
      });
      reason = 'Technique session: about 60%, smooth reps, 4+ in reserve';
    }
    let setup: PlanItem['setup'];
    if (equip === 'machine' && gridStep(equip, gym, ex) === null) setup = 'machine';
    else if ((equip === 'barbell' || equip === 'barbell_heavy') && gym.smallestPlate === null) setup = 'plate';
    else if (equip === 'kettlebell' && !gym.kettlebells.length) setup = 'kettlebell';

    const isMain = item.scheme.t === 'rpt';
    const top = targets[0]?.weight ?? null;
    // Every weighted lift gets ramp-up sets; not warm-up items, kettlebells or weight hung on a bodyweight move.
    const rampable = usesWeight && top !== null && !item.warmup && equip !== 'kettlebell' && equip !== 'added'
      // Block 2 (16 Dec 2026): warm-up sets on the first lifts only, to keep the session near an hour.
      && (program.rampLimit === undefined || rampedSoFar < program.rampLimit);
    const ramp = !rampable || session.technique ? [] : rampSets(top, isMain ? (mainLiftsSoFar === 0 ? 'first' : 'main') : 'other', ctx());
    if (isMain && usesWeight) mainLiftsSoFar++;
    if (ramp.length) rampedSoFar++;
    return {
      plannedEx: item.ex, ex, info, title, scheme: shown ?? scheme, pair: item.pair, before: item.before,
      swapLabel: swapped ? `Swapped from ${program.exercises[item.ex].name}` : undefined,
      equip, usesWeight, targets, repsLabel, reason,
      rest: state.restOverrides[ex] ?? (isMain ? 180 : 90),
      isMain, setup, level, assist, rirExtra, ramp,
      rir: byWeek?.rir ?? program.rirByWeek[week], warmup: !!item.warmup, tag: item.warmup ? item.tag ?? 'Warm-up' : undefined,
    };
  });
}

function setCount(s: Scheme): number {
  return 'sets' in s ? s.sets : 3;
}

export interface Step { item: PlanItem; round: number; side?: 'L' | 'R'; done?: SetLog }

/** Groups pairs (A1/A2) into one block; everything else is a block of one. */
export function blocks(plan: PlanItem[]): PlanItem[][] {
  const out: PlanItem[][] = [];
  for (const p of plan) {
    const prev = out.at(-1);
    if (p.pair && prev && prev[0].pair === p.pair) prev.push(p);
    else out.push([p]);
  }
  return out;
}

/** Order of sets in a block: A1 set 1, A2 set 1, A1 set 2 ... and left then right for each-leg lifts. */
export function stepsFor(block: PlanItem[], sets: SetLog[]): Step[] {
  const out: Step[] = [];
  const rounds = Math.max(...block.map(i => i.targets.length));
  for (let r = 0; r < rounds; r++) {
    for (const item of block) {
      if (r >= item.targets.length) continue;
      for (const side of item.info.eachSide ? (['L', 'R'] as const) : [undefined]) {
        const done = sets.find(s => s.exId === item.ex && s.setNo === r + 1 && s.side === side && !s.rampUp && !s.extra);
        out.push({ item, round: r, side, done });
      }
    }
  }
  return out;
}
