// Block 2 (16 Dec 2026): upper/lower days, travel versions, weeks back after time away, fewer warm-up sets.
import { describe, expect, it } from 'vitest';
import { autoSwaps, buildPlan } from './plan';
import { buildSchedule } from './engine/schedule';
import { buildRun } from './runplan';
import type { AppState, Program, SessionLog, SetLog } from './store';
import { bringForward, nextEarly } from './store';

const gym = (id: string, step = 2.5) => ({ id, name: id, dumbbellStep: step, smallestPlate: 1.25, kettlebells: [], machineSteps: { leg_extension: 2.5 } });
const st = (sets: number, a: number, b: number) => ({ t: 'straight' as const, sets, range: [a, b] as [number, number] });
const program = {
  block: 2, start: '2026-12-21', weeks: 12, deloadWeek: null, rampLimit: 2, reentryWeeks: [1, 5],
  order: ['gymC', 'gymB', 'intervals', 'gymA', 'gymD', 'threshold', 'easy'],
  rirByWeek: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), '2'])), weekNotes: {},
  warmup: [], stretches: [], lateralBendStages: [], legRaiseLevels: [], stints: [], days: {}, doubleUps: [],
  exercises: {
    db_bench: { name: 'Flat Dumbbell Bench Press', equip: 'dumbbell' },
    cs_row: { name: 'Chest-Supported Dumbbell Row', equip: 'dumbbell' },
    pull_up: { name: 'Pull-Up', equip: 'bodyweight' },
    db_shoulder_press: { name: 'Seated Dumbbell Shoulder Press', equip: 'dumbbell' },
    leg_extension: { name: 'Leg Extension', equip: 'machine' },
    deadlift: { name: 'Deadlift', equip: 'barbell_heavy' },
    t_pushup: { name: 'Push-Up', equip: 'bodyweight' },
    t_band_row: { name: 'Band Row', equip: 'bodyweight' },
  },
  sessions: {
    gymC: { name: 'Lower 1', short: 'L1', items: [{ ex: 'deadlift', scheme: { t: 'rpt', reps: [6, 8, 10] } }, { ex: 'leg_extension', scheme: st(3, 10, 12) }] },
    gymB: { name: 'Upper 1', short: 'U1', items: [
      { ex: 'db_bench', scheme: { t: 'rpt', reps: [6, 8, 10] } }, { ex: 'cs_row', scheme: { t: 'rpt', reps: [8, 10, 12] } },
      { ex: 'pull_up', scheme: { t: 'pullup' } }, { ex: 'db_shoulder_press', scheme: { t: 'rpt', reps: [6, 8, 10] } },
    ] },
  },
  swaps: [
    { when: 'week:1', from: 'deadlift', to: '__drop', label: 'First week back' },
    { when: 'travel', from: 'db_bench', to: 't_pushup', label: 'Travel', scheme: st(3, 10, 20) },
    { when: 'travel', from: 'cs_row', to: 't_band_row', label: 'Travel', scheme: st(3, 12, 20) },
  ],
} as unknown as Program;

let n = 0;
function state(history: { date: string; gymId: string; type: string; week: number; sets: [string, number | null, number][] }[]): AppState {
  const sessions: SessionLog[] = [], sets: SetLog[] = [];
  for (const h of history) {
    const id = `s${++n}`;
    sessions.push({ id, slotIdx: null, type: h.type, date: h.date, gymId: h.gymId, week: h.week, swaps: {}, warmup: [], startedAt: Date.parse(h.date), finishedAt: Date.parse(h.date) + 1 });
    const count: Record<string, number> = {};
    for (const [exId, weight, reps] of h.sets) {
      count[exId] = (count[exId] ?? 0) + 1;
      sets.push({ id: `${id}-${exId}-${count[exId]}`, sessionId: id, exId, plannedExId: exId, setNo: count[exId], weight, reps, rir: 2, suggestedWeight: null, suggestedReps: null, ts: 0 });
    }
  }
  return { program, profiles: [gym('adelaide'), gym('fifo', 2), { ...gym('travel'), name: 'Travel' }], sessions, sets, checkins: [], reductions: [], tempSwaps: [], restOverrides: {}, schedule: [] } as unknown as AppState;
}
const session = (s: AppState, type: string, week: number, gymId = 'adelaide', date = '2026-12-22'): SessionLog => {
  const out: SessionLog = { id: 'now', slotIdx: null, type, date, gymId, week, swaps: autoSwaps(s, gymId, week), warmup: [], startedAt: Date.parse(date) + 5 };
  return out;
};
const before = { date: '2026-11-19', gymId: 'adelaide', type: 'gymB', week: 7, sets: [
  ['db_bench', 37.5, 6], ['db_bench', 32.5, 10], ['db_bench', 27.5, 12],
  ['cs_row', 25, 8], ['cs_row', 22.5, 10], ['cs_row', 20, 12],
  ['pull_up', null, 6], ['pull_up', null, 5], ['pull_up', null, 4],
  ['db_shoulder_press', 30, 8], ['db_shoulder_press', 27.5, 9], ['db_shoulder_press', 25, 11],
] as [string, number | null, number][] };

describe('block 2', () => {
  it('builds the week in the new order, numbered from 1000', () => {
    const s = buildSchedule('2026-12-21', 2, program.order, 1000);
    expect(s.slice(0, 7).map(x => x.type)).toEqual(program.order);
    expect(s[0]).toMatchObject({ idx: 1000, date: '2026-12-21', week: 1 });
    expect(s[7]).toMatchObject({ idx: 1007, week: 2 });
  });

  it('week 1 back: no deadlift, and weighted lifts 10% under the last weights at the scheme\'s reps', () => {
    const s = state([before, { date: '2026-11-20', gymId: 'adelaide', type: 'gymC', week: 7, sets: [['deadlift', 105, 8], ['leg_extension', 72.5, 12], ['leg_extension', 72.5, 12], ['leg_extension', 72.5, 12]] }]);
    const lower = buildPlan(s, session(s, 'gymC', 1));
    expect(lower.map(p => p.ex)).toEqual(['leg_extension']);
    expect(lower[0].targets.map(t => t.weight)).toEqual([65, 65, 65]);
    const upper = buildPlan(s, session(s, 'gymB', 1));
    const bench = upper.find(p => p.ex === 'db_bench')!;
    expect(bench.targets[0]).toEqual({ weight: 32.5, reps: 6 });
    expect(bench.reason).toMatch(/10% under/);
    expect(upper.find(p => p.ex === 'db_shoulder_press')!.targets[0].weight).toBe(27.5);
    const s2 = state([{ ...before, gymId: 'fifo', sets: [['db_shoulder_press', 32, 6], ['db_shoulder_press', 28, 8], ['db_shoulder_press', 24, 10]] }]);
    expect(buildPlan(s2, session(s2, 'gymB', 1)).find(p => p.ex === 'db_shoulder_press')!.targets[0].weight).toBe(27.5);
  });

  it('week 1 back: weighted dips stay a reverse pyramid', () => {
    const p2 = { ...program, exercises: { ...program.exercises, dips: { name: 'Dips', equip: 'bodyweight' } }, sessions: { ...program.sessions, gymD: { name: 'Upper 2', items: [{ ex: 'dips', scheme: { t: 'dips', sets: 3, range: [8, 10] } }] } } } as unknown as Program;
    const s = { ...state([{ date: '2026-11-25', gymId: 'fifo', type: 'gymD', week: 7, sets: [['dips', 15, 8], ['dips', 10, 10], ['dips', 5, 11]] }]), program: p2 };
    const dips = buildPlan(s, session(s, 'gymD', 1))[0];
    expect(dips.targets).toEqual([{ weight: 12.5, reps: 6 }, { weight: 7.5, reps: 8 }, { weight: 2.5, reps: 10 }]);
  });

  it('a normal week progresses as usual, and only the first two weighted lifts get warm-up sets', () => {
    const s = state([before]);
    const upper = buildPlan(s, session(s, 'gymB', 2, 'adelaide', '2026-11-26'));
    expect(upper.find(p => p.ex === 'db_bench')!.targets[0].weight).toBeGreaterThanOrEqual(37.5);
    expect(upper.filter(p => p.ramp.length).map(p => p.ex)).toEqual(['db_bench', 'cs_row']);
    expect(upper.find(p => p.ex === 'db_shoulder_press')!.ramp).toEqual([]);
  });

  it('pull-ups after block 1: three sets, one more rep each than last time', () => {
    const s = state([before]);
    const pu = buildPlan(s, session(s, 'gymB', 9)).find(p => p.ex === 'pull_up')!;
    expect(pu.targets.map(t => t.reps)).toEqual([7, 6, 5]);
  });

  it('travel: each lift swaps to its band version, with one more rep each time and a heavier band at the top', () => {
    const s = state([before]);
    const plan = buildPlan(s, session(s, 'gymB', 3, 'travel', '2027-01-05'));
    expect(plan.slice(0, 2).map(p => p.ex)).toEqual(['t_pushup', 't_band_row']);
    expect(plan[0].targets).toEqual([{ weight: null, reps: 10 }, { weight: null, reps: 10 }, { weight: null, reps: 10 }]);
    expect(plan[0].ramp).toEqual([]);
    const s2 = state([before, { date: '2027-01-05', gymId: 'travel', type: 'gymB', week: 3, sets: [['t_pushup', null, 15], ['t_pushup', null, 13], ['t_pushup', null, 12], ['t_band_row', null, 20], ['t_band_row', null, 20], ['t_band_row', null, 20]] }]);
    const next = buildPlan(s2, session(s2, 'gymB', 4, 'travel', '2027-01-12'));
    expect(next[0].targets.map(t => t.reps)).toEqual([16, 14, 13]);
    expect(next[1].targets.map(t => t.reps)).toEqual([12, 12, 12]);
    expect(next[1].reason).toMatch(/heavier tube or band/);
  });

  it('an easy run can stand in the intervals slot', () => {
    const p = { ...program, running: { incline: '1%', speeds: { intervals: 13, threshold: 12.3, recovery: 7, thresholdRecovery: 7, strides: 15.5, strideRecovery: 9, cooldown: 8.5 }, weeks: { '1': { easy: { min: 30, speed: 10 }, intervals: { easyMin: 25 }, threshold: { easyKm: 4, speed: 10 } } } } } as Program;
    const run = buildRun(p, 1, 'intervals')!;
    expect(run.title).toBe('Easy Run');
    expect(run.asks).toBe(false);
    expect(run.summary).toMatch(/^25 min at 10 km\/h/);
  });
});

describe('restarting an exercise (17 Dec 2026)', () => {
  it('side plank: sessions before the restart date are ignored, and it starts at 10 dips with a 30 s hold', async () => {
    const { pastFor, sidePlankAim } = await import('./plan');
    const s = state([{ date: '2026-11-10', gymId: 'adelaide', type: 'mobility', week: 4, sets: [['side_plank', null, 15]] }]);
    const now = session(s, 'mobility', 1, 'adelaide', '2026-12-18');
    expect(pastFor(s, 'side_plank', now)).toHaveLength(1);
    const r = { ...s, program: { ...program, restarts: [{ ex: 'side_plank', from: '2026-12-17' }] } } as AppState;
    expect(pastFor(r, 'side_plank', now)).toHaveLength(0);
    const item = { ex: 'side_plank', scheme: { t: 'stage', sets: 3, range: [10, 15], hold: true }, level: 1, targets: [] } as never;
    expect(sidePlankAim(item, undefined, 10, [])).toMatchObject({ reps: 10, hold: 30 });
  });
});

describe('where Brad says he is training (17 Dec 2026)', () => {
  it('the switch decides the gym from its date on, in place of the planned stints', async () => {
    const { gymForDate } = await import('./store');
    const s = { ...state([]), stints: [{ location: 'NZ', start: '2027-01-01', end: '2027-01-31', gym: 'travel' }] } as AppState;
    expect(gymForDate(s, '2027-01-10').id).toBe('travel');
    const w = { ...s, where: { gym: 'fifo', from: '2027-01-05' } } as AppState;
    expect(gymForDate(w, '2027-01-04').id).toBe('travel');
    expect(gymForDate(w, '2027-01-10').id).toBe('fifo');
  });

  it('back at a gym after the band version: 10% under, outside the planned weeks back', async () => {
    const { backFromAway } = await import('./plan');
    const s = state([before, { date: '2026-11-26', gymId: 'travel', type: 'gymB', week: 3, sets: [['t_pushup', null, 15]] }]);
    const now = session(s, 'gymB', 3, 'fifo', '2026-12-03');
    expect(backFromAway(s, now)).toBe(true);
    expect(buildPlan(s, now).find(p => p.ex === 'db_bench')!.targets[0]).toEqual({ weight: 34, reps: 6 });
    // A normal week later at the gym: no reduction.
    const s2 = state([before]);
    expect(backFromAway(s2, session(s2, 'gymB', 3, 'adelaide', '2026-11-26'))).toBe(false);
    // More than 10 days since the last time: back from away.
    expect(backFromAway(s2, session(s2, 'gymB', 3, 'adelaide', '2026-12-01'))).toBe(true);
  });
});

describe('starting early and easy runs by time (20 Dec 2026)', () => {
  it('an easy run in the threshold slot is set in minutes at the easy speed', () => {
    const p = { ...program, running: { incline: '1%', speeds: { intervals: 13, threshold: 12.3, recovery: 7, thresholdRecovery: 7, strides: 15.5, strideRecovery: 9, cooldown: 8.5 }, weeks: { '1': { easy: { min: 30, speed: 10 }, intervals: { easyMin: 25 }, threshold: { easyMin: 25 } } } } } as Program;
    const run = buildRun(p, 1, 'threshold', { easy: 9.8 } as never)!;
    expect(run.title).toBe('Easy Run');
    expect(run.summary).toMatch(/^25 min at 9.8 km\/h/);
  });

  it('the next session can start today: it and every later one come forward, and the block starts today', () => {
    const s = { program: structuredClone({ ...program, restarts: [{ ex: 'side_plank', from: '2026-12-21' }] }), schedule: buildSchedule('2026-12-21', 2, program.order, 1000), days: {} } as unknown as AppState;
    expect(nextEarly(s, '2026-12-20')?.idx).toBe(1000);
    bringForward(s, 1000, '2026-12-20');
    expect(s.schedule.slice(0, 3).map(x => x.date)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22']);
    expect(s.program!.start).toBe('2026-12-20');
    expect(s.program!.restarts![0].from).toBe('2026-12-20');
    // Something still open today: nothing later can be started early.
    expect(nextEarly(s, '2026-12-20')).toBeUndefined();
  });
});

describe('technique session (20 Dec 2026)', () => {
  it('shows about 60% with no warm-up sets, and the next session ignores it and starts 10% under', () => {
    const s = state([before]);
    const now = { ...session(s, 'gymB', 1, 'adelaide', '2026-12-20'), technique: true };
    const bench = buildPlan(s, now).find(p => p.ex === 'db_bench')!;
    expect(bench.targets[0].weight).toBe(17.5);
    expect(bench.ramp).toEqual([]);
    expect(bench.reason).toMatch(/Technique/);
    const s2 = state([before, { date: '2026-12-20', gymId: 'adelaide', type: 'gymB', week: 1, sets: [['db_bench', 17.5, 6], ['db_bench', 15, 8], ['db_bench', 12.5, 10]] }]);
    s2.sessions.at(-1)!.technique = true;
    const next = buildPlan(s2, session(s2, 'gymB', 2, 'adelaide', '2026-12-27')).find(p => p.ex === 'db_bench')!;
    expect(next.targets[0]).toEqual({ weight: 32.5, reps: 6 });
  });
});
