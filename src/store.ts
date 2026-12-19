// Everything is saved on the phone first (IndexedDB); the outbox lists what still has to upload.
import { get, set } from 'idb-keyval';
import { useSyncExternalStore } from 'react';
import type { Equip, GymProfile } from './engine/weights';
import { applyDoubleUp, BLOCK1_ORDER, buildSchedule, SessionType, shiftFrom, Slot } from './engine/schedule';

export type Scheme =
  | { t: 'rpt'; reps: number[] }
  | { t: 'straight'; sets: number; range: [number, number] }
  | { t: 'fixed'; sets: number; reps: number; unit?: string }
  | { t: 'log'; sets: number; reps: number }
  | { t: 'pullup' }
  | { t: 'legraise' }
  | { t: 'dips'; sets: number; range: [number, number] }
  | { t: 'nordic'; sets: number; range: [number, number] }
  /** Bodyweight until every set hits the top of the range and felt easy (RIR 3+), then loaded in 2.5 kg steps. */
  | { t: 'bwload'; sets: number; range: [number, number] }
  /** Progresses by stage (hand position), not weight. stages: this exercise's own stages (the lateral bend
   *  uses the program's lateralBendStages), each with its own set count if given. hold: a hold until
   *  fatigue follows the reps, and its seconds are logged (side plank, 27 Oct 2026). */
  | { t: 'stage'; sets: number; range: [number, number]; stages?: { name: string; sets?: number }[]; hold?: boolean };

/** In a swap, "leave this exercise out" in place of a replacement. */
export const DROP = '__drop';
/** The program session holding the side plank, done after the evening stretches (5 Nov 2026). Logged as its own
 *  session so its history feeds the stage rule, but it is never a gym session: no check-in, calendar entry or review count. */
export const MOBILITY = 'mobility';

export interface Exercise {
  name: string; equip: Equip; eachSide?: boolean; plateLoaded?: boolean;
  /** A machine with a separate arm each side: the weight logged is what is on one side. */
  perSide?: boolean;
  tags?: string[]; main?: string[]; helper?: string[]; note?: string;
  /** Done with the resistance tubes (17 Dec 2026): the tubes to start with, e.g. "H+U". Each set records the tubes used. */
  tubes?: string;
  /** YouTube (17 Dec 2026): a chosen video, or else what to search for (the name without the brackets if neither). */
  video?: string; videoSearch?: string;
}
export interface ProgramItem {
  ex: string; scheme: Scheme; pair?: string; before?: string;
  /** A different scheme and/or RIR target in particular weeks (e.g. the graded return to deadlifting). */
  byWeek?: { weeks: number[]; scheme?: Scheme; rir?: string }[];
  /** A warm-up exercise: logged, but never counted in sets, progression or charts. */
  warmup?: boolean;
  /** Label for an uncounted exercise that isn't a warm-up, e.g. "Practice" or "Power". */
  tag?: string;
  /** Weight to pre-fill the first time this lift is done (otherwise week 1 is "find your load"). */
  startWeight?: number;
}
/** The block's deload week, or null when it has none. */
export const deloadWeekOf = (p: { deloadWeek?: number | null } | null | undefined) => (p?.deloadWeek === undefined ? 8 : p.deloadWeek);

export interface Program {
  block: number; start: string; weeks: number;
  /** The lighter week of the block. Leave out for week 8; null means none (10 Dec 2026: block 1's was swapped for a
   *  normal week, because a forced week off had already done its job). */
  deloadWeek?: number | null;
  rirByWeek: Record<string, string>; weekNotes: Record<string, string>;
  warmup: { name: string; dose: string; how: string }[];
  /** Evening mobility routine. physio = prescribed by the physio, done first. */
  stretches: { name: string; why?: string; dose?: string; physio?: boolean }[];
  /** Mobility sessions to aim for each week, e.g. [4, 5]. */
  mobilityTarget?: [number, number];
  lateralBendStages?: string[];
  exercises: Record<string, Exercise>;
  /** short: the calendar label, e.g. "U1". */
  sessions: Record<string, { name: string; short?: string; note?: string; items: ProgramItem[] }>;
  /** The week's session order from the block start (block 2, Dec 2026: Lower 1, Upper 1, intervals, Lower 2, Upper 2,
   *  threshold, easy). Left out: the standard order. */
  order?: SessionType[];
  /** Weeks back after time away (block 2: the return from the back spasm, New Zealand and South Africa): weighted lifts
   *  start 10% under the last weights logged, at the scheme's own reps. */
  reentryWeeks?: number[];
  /** Only the first this-many weighted lifts of a session get warm-up sets (block 2: 2, to keep sessions near an hour). */
  rampLimit?: number;
  /** Start an exercise again from a date: sessions before it are ignored for its aims and stage (17 Dec 2026). */
  restarts?: { ex: string; from: string }[];
  /** scheme: how a swapped-in exercise with no place of its own in the program is done (e.g. leg curl for Nordics). */
  swaps: { when: string; from: string; to: string; label: string; scheme?: Scheme }[];
  legRaiseLevels: { level: number; name: string; sets: number; range: [number, number] }[];
  /** Weights agreed at a review: used instead of the suggestion until the lift is next done after `from` (at that gym, if named). */
  coachWeights?: { ex: string; kg: number; gym?: string; from: string }[];
  stints: Stint[]; days: Record<string, string>; doubleUps: string[];
  running?: RunningPlan;
}
export interface RunWeek {
  easy: { min: number; speed: number; strides?: boolean };
  /** easyAfterMin: easy running at the week's easy speed between the main set and the cool-down. */
  /** easyMin: an easy run in the intervals slot (block 2's first weeks back: easy running only). */
  intervals: { reps: number; km: number; recMin: number; note?: string; easyAfterMin?: number } | { timeTrial: true } | { easyMin: number; strides?: boolean };
  threshold: { reps: number; min: number; recMin?: number; easyAfterMin?: number } | { easyKm: number; speed: number; strides?: boolean } | { easyMin: number; strides?: boolean };
}
export interface RunningPlan {
  incline: string;
  /** Warn when a run's total distance goes over this (default 8). */
  maxKm?: number;
  speeds: { intervals: number; threshold: number; recovery: number; thresholdRecovery: number; strides: number; strideRecovery: number; cooldown: number };
  /** Speeds reset at a review. Each is applied once, when the app first sees it; the weekly rules carry on from there. */
  resets?: { from: string; intervals?: number; threshold?: number }[];
  weeks: Record<string, RunWeek>;
}
export interface Stint { location: string; start: string; end: string; gym: string }

export interface SessionLog {
  id: string; slotIdx: number | null; type: string; date: string; gymId: string; week: number;
  /** Before the block starts: a trial run that never feeds suggestions or charts. */
  practice?: boolean;
  swaps: Record<string, string>;
  warmup: number[];
  badDay?: boolean; readinessAccepted?: boolean; notes?: string;
  /** Technique session (Brad, 20 Dec 2026): about 60% weights, and left out when working out later weights. */
  technique?: boolean;
  /** Garmin Training Readiness that morning and whether the suggested adjustment was accepted. */
  readiness?: { score: number; accepted: boolean };
  /** Readiness under 25, accepted: warm-up and stretching only. */
  warmupOnly?: boolean;
  startedAt: number; finishedAt?: number;
}
export interface SetLog {
  id: string; sessionId: string; exId: string; plannedExId: string;
  setNo: number; side?: 'L' | 'R';
  weight: number | null; reps: number; rir: number | null;
  rampUp?: boolean; extra?: boolean; controlled?: boolean; assist?: string; level?: number;
  /** Seconds held at the end of the set (side plank). */
  holdSec?: number;
  /** Resistance tubes clipped on, e.g. "M+H" (UL, L, M, H, U). */
  tubes?: string;
  suggestedWeight: number | null; suggestedReps: number | null;
  ts: number;
}
export type RunType = 'easy' | 'intervals' | 'threshold';
export interface RunSegLog { section: string; text: string; detail?: string; work: boolean; prescribed?: number; actual?: number; km?: number; done: boolean }
export interface RunLog {
  id: string; slotIdx: number | null; type: RunType; date: string; week: number; title: string;
  /** A trial run-through: never changes speeds, the schedule or charts. */
  practice?: boolean;
  segs: RunSegLog[];
  /** "Could you have done 1 more rep at this speed?" */
  answer?: 'yes' | 'no' | 'dnf';
  timeTrial?: boolean; timeTrialSec?: number;
  readiness?: { score: number; accepted: boolean };
  adjust?: RunAdjust;
  speedBefore?: number; speedAfter?: number;
  /** Asked when the run is finished (12 Oct 2026): how warm it was, and whether there was a fan or breeze. */
  conditions?: 'cool' | 'warm' | 'hot'; fan?: boolean;
  /** Easy runs: the speed dropped to part-way, to keep heart rate down. The logged speed stays the one started at. */
  slowedTo?: number;
  startedAt: number; finishedAt?: number;
}
export interface Speeds {
  intervals: number; threshold: number; strides: number;
  /** Set by a time trial: the most easy speed may ever be (time-trial speed minus 3.25). */
  easyCeiling?: number;
  /** Easy speed once Brad has accepted a heart-rate-based change; until then the plan's speed is used. */
  easy?: number;
  /** Review resets already applied (their dates), so each happens once. */
  resets?: string[];
}
export interface Alert { id: string; kind: 'intervals-slipping' | 'rhr-high' | 'easy-pace'; date: string; status: 'open' | 'accepted' | 'ignored' }

/**
 * Morning check answer. 'stiff' (added 14 Oct 2026) is the usual next-day tightness from training that eases
 * with movement: recorded, but treated like OK by every rule. Only 'worse' changes anything.
 * 'better' and 'same' are from the first version of the check-in and both mean OK.
 */
export type Feel = 'ok' | 'stiff' | 'worse' | 'better' | 'same';
type Offer = 'pending' | 'yes' | 'no';
/** Morning-after check-in for one gym session, plus what was offered and whether Brad took it. */
export interface Checkin {
  id: string; sessionId: string; date: string; knee: Feel; back: Feel;
  reduce?: Offer; backFlare?: Offer; blockPull?: Offer;
}
/** "10% lighter next time" on one lift, confirmed after a "worse" check-in. Used once. */
export interface Reduction { id: string; exId: string; createdAt: number; because: 'knee' | 'back' }
/** A swap that applies by rule: back flare for the rest of a week, or block pulls at the next deadlift session. */
export interface TempSwap { id: string; kind: 'back-flare' | 'block-pull'; week?: number; createdAt: number }
export interface Notice { id: string; date: string; text: string }
/** Readiness-based changes to a run, when accepted. */
export interface RunAdjust { speedDelta?: number; fewerReps?: number; easy30?: boolean }

/**
 * The phone is the only logging device (spec 0, 5.9). On a computer (mouse, wide window) the app is
 * for viewing charts and reviewing sessions, so logging controls are hidden there.
 */
export const VIEW_ONLY = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches && window.innerWidth >= 900;

export const SHIFTS: { id: string; label: string; hours: string; short: string }[] = [
  { id: 'early', label: 'Early', hours: '07:30–17:30', short: 'E' },
  { id: 'mid', label: 'Mid', hours: '08:30–18:30', short: 'M' },
  { id: 'day', label: 'Day', hours: '10:00–20:00', short: 'D' },
  { id: 'late', label: 'Late', hours: '12:30–22:30', short: 'L' },
  { id: 'night', label: 'Night', hours: '22:00–07:30', short: 'N' },
  { id: 'adelaide-ed', label: 'Adelaide ED', hours: '09:00–17:00', short: 'ED' },
  { id: 'off', label: 'Off', hours: 'No shift', short: 'Off' },
  { id: 'travel-train', label: 'Travel — train before', hours: 'Morning session still happens', short: '✈' },
  { id: 'travel-none', label: 'Travel — no training', hours: 'No session this day', short: '✈' },
];

/** Current run speeds: the block's starting speeds until a run answer or time trial changes them. */
export function currentSpeeds(s: AppState): Speeds {
  const p = s.program!.running!.speeds;
  return s.speeds ?? { intervals: p.intervals, threshold: p.threshold, strides: p.strides };
}

export interface GarminDay {
  date: string; restingHr: number | null; hrv: number | null; sleepHours: number | null; sleepScore: number | null; readiness: number | null; trainingLoad: number | null;
  /** From 14 Oct 2026: steps, Garmin's calorie-burn estimate, and calories eaten as logged in MyFitnessPal (linked to Garmin). */
  steps?: number | null; kcalOut?: number | null; kcalActive?: number | null; kcalBmr?: number | null; kcalIn?: number | null;
}
export interface GarminActivity extends RunForm {
  id: number; type: 'run' | 'strength'; startLocal: string; date: string; durationSec: number;
  avgHr: number | null; maxHr: number | null; trainingLoad: number | null; distanceKm: number;
  laps: ({ sec: number; km: number; avgHr: number | null } & RunForm)[];
}
/** Running form from 8 Nov 2026, kept for the coach's reviews (not shown in the app). Missing when the watch didn't record it. */
export interface RunForm { cadence?: number; strideCm?: number; vertOscCm?: number; vertRatio?: number; gctMs?: number; gctBalance?: number; power?: number; elevGainM?: number }
export interface GarminStatus { ok: boolean; lastSync?: string; lastAttempt?: string; error?: string | null }

export interface AppState {
  /** Body weight, typed in weekly. One entry per date. */
  weights: { date: string; kg: number }[];
  /** Protein eaten per day in grams, typed in from MyFitnessPal (Garmin only passes on calories). */
  /** skipIntake (17 Nov 2026): days whose food log was incomplete, left out of every calorie figure. */
  nutrition: { protein: Record<string, number>; skipIntake?: string[]; waist?: Record<string, number> };
  /** Evening stretch: which of the six were ticked, per date. */
  stretch: Record<string, number[]>;
  physio: { id: string; date: string; text: string }[];
  checkins: Checkin[];
  reductions: Reduction[];
  tempSwaps: TempSwap[];
  notices: Notice[];
  /** Read-only copies of what the daily Garmin pull wrote to the database. */
  garminDays: Record<string, GarminDay>;
  garminActs: GarminActivity[];
  garminStatus: GarminStatus | null;
  runs: RunLog[];
  speeds: Speeds | null;
  alerts: Alert[];
  activeRunId: string | null;
  program: Program | null;
  profiles: GymProfile[];
  stints: Stint[];
  /** Where Brad says he is training (17 Dec 2026): from this date on it decides the gym, in place of the planned stints. */
  where?: { gym: string; from: string } | null;
  days: Record<string, string>;
  schedule: Slot[];
  sessions: SessionLog[];
  sets: SetLog[];
  restOverrides: Record<string, number>;
  activeSessionId: string | null;
}

const KEY = 'training-app-state-v1';
let state: AppState;
const listeners = new Set<() => void>();

/** Away with no gym (16 Dec 2026): every session swaps to its band and bodyweight version (program swaps 'travel'). */
/** A YouTube link for an exercise: the chosen video, or a search for its form. */
export function videoUrl(ex: Exercise): string {
  if (ex.video) return ex.video;
  const q = ex.videoSearch ?? `${ex.name.replace(/\s*\(.*?\)\s*/g, ' ').trim()} proper form`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

/** The three places Brad trains, for the home screen switch (17 Dec 2026). */
export const PLACES = [{ gym: 'adelaide', label: 'Adelaide', long: 'Adelaide gym' }, { gym: 'fifo', label: 'Port Hedland', long: 'Port Hedland gym' }, { gym: 'travel', label: 'Travel', long: 'Travelling: band and tube sessions' }];
export const TRAVEL_PROFILE: GymProfile = { id: 'travel', name: 'Travel', dumbbellStep: 2, smallestPlate: null, kettlebells: [], machineSteps: {} };

function fresh(): AppState {
  return {
    program: null,
    profiles: [
      { id: 'adelaide', name: 'Adelaide', dumbbellStep: 2.5, smallestPlate: null, kettlebells: [], machineSteps: {} },
      { id: 'fifo', name: 'FIFO', dumbbellStep: 2, smallestPlate: null, kettlebells: [], machineSteps: {} },
      TRAVEL_PROFILE,
    ],
    stints: [], days: {}, schedule: [], sessions: [], sets: [], restOverrides: {}, activeSessionId: null,
    runs: [], speeds: null, alerts: [], activeRunId: null,
    garminDays: {}, garminActs: [], garminStatus: null,
    checkins: [], reductions: [], tempSwaps: [], notices: [],
    weights: [], stretch: {}, physio: [], nutrition: { protein: {} },
  };
}

/** "Seated dumbbell shoulder press" -> "Seated Dumbbell Shoulder Press". */
export function titleCase(text: string): string {
  return text.replace(/(^|[\s\-(/])([a-z])/g, (_m, lead: string, ch: string) => lead + ch.toUpperCase());
}

/** Exercise names are always shown with capital first letters. */
export function tidyProgram(p: Program): Program {
  for (const ex of Object.values(p.exercises)) ex.name = titleCase(ex.name);
  return p;
}

/** Swap in a new or corrected program file. The schedule is only built the first time. */
export function setProgram(s: AppState, p: Program) {
  if (s.schedule.length && s.program?.block === p.block) s.program = tidyProgram(p);
  else loadProgram(s, p);
}

/** The next session, when it is on a later day and nothing is still open before it: the one that can be started early. */
export function nextEarly(s: AppState, t: string): Slot | undefined {
  const next = s.schedule.filter(x => !x.done && !x.skipped && x.date >= t)
    .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)[0];
  const pending = s.schedule.some(x => !x.done && !x.skipped && x.date <= t);
  return next && next.date > t && !pending ? next : undefined;
}

/** Start early (Brad, 20 Dec 2026): the session moves to today and every later session comes forward by the same
 *  number of days, so the rest days between them stay. Before a block has begun, the block starts today instead. */
export function bringForward(s: AppState, slotIdx: number, t: string) {
  const slot = s.schedule.find(x => x.idx === slotIdx);
  if (!slot || slot.date <= t) return;
  const gap = Math.round((Date.parse(slot.date) - Date.parse(t)) / 86400000);
  s.schedule = shiftFrom(s.schedule, slot.date, -gap);
  const p = s.program;
  if (p && t < p.start) {
    for (const r of p.restarts ?? []) if (r.from === p.start) r.from = t;
    p.start = t;
  }
}

export function loadProgram(s: AppState, p: Program) {
  s.program = tidyProgram(p);
  s.stints = p.stints;
  s.days = { ...p.days };
  let sched = buildSchedule(p.start, p.weeks, p.order ?? (p.block === 1 ? BLOCK1_ORDER : undefined), (p.block - 1) * 1000);
  for (const d of p.doubleUps) sched = applyDoubleUp(sched, d);
  // A new block keeps the earlier blocks' finished slots, so past days still show in the calendar (16 Dec 2026).
  const base = (p.block - 1) * 1000;
  s.schedule = [...s.schedule.filter(x => x.idx < base && (x.done || x.skipped)), ...sched];
}

export async function initStore() {
  // Spread over a fresh state so data saved by an older version of the app gains any new fields.
  state = { ...fresh(), ...((await get(KEY)) ?? {}) };
  if (state.program) tidyProgram(state.program);
  if (!state.profiles.some(p => p.id === 'travel')) state = { ...state, profiles: [...state.profiles, TRAVEL_PROFILE] };
  if (!state.program && import.meta.env.DEV && new URLSearchParams(location.search).has('local')) {
    // Development only: the program file is not shipped with the app's code.
    // ?local&seed=block2 picks a particular file (16 Dec 2026); otherwise the first one.
    const files = import.meta.glob('../seed/*.json', { eager: true }) as Record<string, { default: Program }>;
    const pick = new URLSearchParams(location.search).get('seed');
    const local = (pick ? Object.entries(files).find(([k]) => k.endsWith(`/${pick}.json`))?.[1] : undefined) ?? Object.values(files)[0];
    if (local) update(s => loadProgram(s, local.default));
  }
  navigator.storage?.persist?.();
}

export const getState = () => state;

const BASE_NAMES: Record<string, string> = { easy: 'Easy Run', intervals: 'Intervals', threshold: 'Threshold Run', gymA: 'Gym A', gymB: 'Gym B', gymC: 'Gym C', gymD: 'Gym D' };
const BASE_SHORT: Record<string, string> = { easy: 'Easy', intervals: 'Int', threshold: 'Thr', gymA: 'A', gymB: 'B', gymC: 'C', gymD: 'D' };
/** A session's name comes from the program (block 2: Lower 1, Upper 1, ...); runs keep their fixed names. */
export const sessionName = (type: string) => state?.program?.sessions[type]?.name ?? BASE_NAMES[type] ?? type;
export const sessionShort = (type: string) => state?.program?.sessions[type]?.short ?? BASE_SHORT[type] ?? type;

export function update(fn: (s: AppState) => void) {
  const next = structuredClone(state);
  fn(next);
  state = next;
  set(KEY, state);
  listeners.forEach(l => l());
}

/** Change a saved record. Uploading is worked out separately by comparing with what the database has. */
export function write(_table: string, _id: string, fn: (s: AppState) => void) {
  update(fn);
}

export function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useStore(): AppState {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, getState);
}

export const uid = () => crypto.randomUUID();

export function today(): string {
  // Development only: ?local&today=2026-10-14 pretends it is another day, for testing date-driven screens.
  const fake = import.meta.env.DEV ? new URLSearchParams(location.search).get('today') : null;
  if (fake) return fake;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function gymForDate(s: AppState, date: string): GymProfile {
  const stint = s.stints.find(t => date >= t.start && date <= t.end);
  const id = s.where && date >= s.where.from ? s.where.gym : stint ? stint.gym : 'adelaide';
  return s.profiles.find(p => p.id === id) ?? (id === 'travel' ? TRAVEL_PROFILE : s.profiles.find(p => p.id === 'adelaide')!);
}
