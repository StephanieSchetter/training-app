// Gym session flow (spec 5.2): start -> warm-up -> one exercise per screen -> finish.
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { kettlebellOnly, nudge, roundNearest } from './engine/weights';
import { NORDIC_LEVELS } from './engine/progression';
import { readinessSuggestion } from './engine/running';
import type { SessionType, Slot } from './engine/schedule';
import { autoSwaps, blocks, buildPlan, lastSet, leftOut, leftOutWhy, pastFor, PlanItem, sidePlankAim, stageNames, Step, stepsFor } from './plan';
import { AppState, DROP, gymForDate, videoUrl, SessionLog, SetLog, today, uid, update, useStore, write } from './store';
import { AppBar, clock, Dock, Elapsed, Icon, Segmented, Sheet, Stepper } from './ui';

type Phase = 'start' | 'warmup' | 'lifts' | 'finish';
const RIRS = ['0', '1', '2', '3', '4+'];
const fmtKg = (w: number | null) => (w === null ? '—' : `${w} kg`);
const sideName = (s?: 'L' | 'R') => (s === 'L' ? 'Left' : s === 'R' ? 'Right' : '');
const setText = (s: SetLog) => `${s.tubes ? `${tubeName(s.tubes)} × ` : ''}${s.weight != null ? `${s.weight} kg × ` : ''}${s.reps}${s.holdSec != null ? ` + ${s.holdSec} s hold` : ''}${s.rir != null ? ` · RIR ${RIRS[s.rir]}` : ''}`;
/** The five resistance tubes in the travel kit, lightest first (17 Dec 2026). */
const TUBES = [{ id: 'UL', short: 'U-light', name: 'Ultra light' }, { id: 'L', short: 'Light', name: 'Light' }, { id: 'M', short: 'Medium', name: 'Medium' }, { id: 'H', short: 'Heavy', name: 'Heavy' }, { id: 'U', short: 'Ultimate', name: 'Ultimate' }];
/** Brad's long loop bands (Meteor power bands), lightest first (17 Dec 2026). Ids start with "b" to keep them apart from the tubes. */
const LOOPS = [{ id: 'bY', short: 'Yellow', name: 'Yellow band' }, { id: 'bR', short: 'Red', name: 'Red band' }, { id: 'bK', short: 'Black', name: 'Black band' }, { id: 'bP', short: 'Purple', name: 'Purple band' }, { id: 'bG', short: 'Green', name: 'Green band' }];
const KIT = [...TUBES, ...LOOPS];
const parseTubes = (s: string) => s.split('+').map(x => x.trim()).filter(x => KIT.some(t => t.id === x));
const tubeName = (s: string) => parseTubes(s).map(x => KIT.find(t => t.id === x)!.name).join(' + ');
/** Tubes or loop bands, from the exercise's starting setting. */
const kitFor = (start: string) => (start.split('+').some(x => x.trim().startsWith('b')) ? { list: LOOPS, label: 'Bands used', tip: 'Tap each band you used.' } : { list: TUBES, label: 'Tubes used', tip: 'Tap each tube clipped on. Same marked spot every time.' });
/** A small 'how to do it' link to YouTube, for exercise lists before the workout. */
export const VideoLink = ({ info }: { info: PlanItem['info'] }) => <a className="small vlink" href={videoUrl(info)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>▶ How to do it (YouTube)</a>;
export const schemeText = (p: PlanItem) => (p.scheme.t === 'rpt' || new Set(p.repsLabel).size > 1 ? `${p.targets.length} sets · ${p.repsLabel.join(' / ')}` : `${p.targets.length} × ${p.repsLabel[0] ?? ''}`) + (p.info.eachSide ? ' each side' : '');

export function useWakeLock() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const ask = () => navigator.wakeLock?.request('screen').then(l => { lock = l; }).catch(() => {});
    const onVis = () => { if (document.visibilityState === 'visible') ask(); };
    ask();
    document.addEventListener('visibilitychange', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); lock?.release().catch(() => {}); };
  }, []);
}

function buzz() {
  // Vibration only: Brad asked for no sound in the gym.
  navigator.vibrate?.([400, 150, 400, 150, 400]);
}

interface Timer { end: number; total: number }

function RestTimer({ timer, onAdd, onClose }: { timer: Timer; onAdd: () => void; onClose: () => void }) {
  const [now, setNow] = useState(Date.now());
  const fired = useRef(false);
  useEffect(() => { fired.current = false; }, [timer.end]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.ceil((timer.end - now) / 1000));
  useEffect(() => {
    if (left === 0 && !fired.current) { fired.current = true; buzz(); }
  }, [left]);
  const pct = Math.max(0, Math.min(100, ((timer.end - now) / (timer.total * 1000)) * 100));
  return (
    <div className={'timer' + (left === 0 ? ' over' : '')} role="timer">
      <div className="timer-bar"><div style={{ width: `${pct}%` }} /></div>
      <div className="timer-row">
        <div>
          <div className="overline">{left === 0 ? 'Rest over' : 'Rest'}</div>
          <div className="timer-num">{left === 0 ? 'Go' : clock(left)}</div>
        </div>
        <div className="timer-btns">
          {left > 0 && <button onClick={onAdd}>+30 sec</button>}
          <button onClick={onClose}>{left === 0 ? 'Close' : 'Skip'}</button>
        </div>
      </div>
    </div>
  );
}

/** Begin a gym session today. No slot means a practice run-through that never counts. */
export function startGym(state: AppState, type: string, slot: Slot | null) {
  const date = today();
  const gym = gymForDate(state, date);
  const week = slot ? slot.week : 1;
  const session: SessionLog = {
    id: uid(), slotIdx: slot ? slot.idx : null, type, date, gymId: gym.id, week,
    practice: !slot, swaps: autoSwaps(state, gym.id, slot ? week : -1), warmup: [], startedAt: Date.now(),
  };
  write('sessions', session.id, s => { s.sessions.push(session); s.activeSessionId = session.id; });
}

/** Today's Garmin readiness and the suggestion that goes with it (spec 8.1). Brad accepts or ignores; the choice is stored. */
export function ReadinessCard({ score, type, choice, onChoose }: { score: number | null; type: string; choice: boolean | null; onChoose: (score: number, accepted: boolean) => void }) {
  if (score === null) return <div className="card muted">No readiness score from Garmin for today yet. Train as planned.</div>;
  const s = readinessSuggestion(score, type as SessionType);
  if (s.band === '75+' || (s.band === '50-74' && !type.startsWith('gym'))) {
    return <div className="card"><div className="row"><span>Readiness <b>{score}</b></span><span className="ok">As planned</span></div></div>;
  }
  return (
    <div className="card alert-card">
      <div className="row"><span>Readiness <b>{score}</b></span><span className="overline">Suggestion</span></div>
      <b>{s.text}</b>
      <div className="grid2">
        <button className={'btn' + (choice === false ? ' on' : '')} aria-pressed={choice === false} onClick={() => onChoose(score, false)}>Ignore</button>
        <button className={'btn' + (choice === true ? ' on' : '')} aria-pressed={choice === true} onClick={() => onChoose(score, true)}>Accept</button>
      </div>
      {choice === null && <div className="muted small">Your choice is saved either way. Accepting means a miss today won't count against you.</div>}
    </div>
  );
}

function discard(sessionId: string) {
  update(s => {
    s.sessions = s.sessions.filter(x => x.id !== sessionId);
    s.sets = s.sets.filter(x => x.sessionId !== sessionId);
    s.activeSessionId = null;
  });
}

export function GymSession({ sessionId }: { sessionId: string }) {
  const state = useStore();
  const session = state.sessions.find(s => s.id === sessionId)!;
  const sets = state.sets.filter(s => s.sessionId === sessionId);
  const [phase, setPhase] = useState<Phase>(sets.length ? 'lifts' : 'start');
  const [leaving, setLeaving] = useState(false);
  useWakeLock();

  const plan = useMemo(() => buildPlan(state, session), [state, session]);
  const program = state.program!;
  const gym = state.profiles.find(p => p.id === session.gymId)!;
  const name = program.sessions[session.type].name + (session.practice ? ' · practice' : '');
  const sub = <>Week {session.week} · {gym.name}</>;
  const closeBtn = <button className="icon-btn" aria-label="Leave session" onClick={() => (sets.length || session.warmup.length ? setLeaving(true) : discard(session.id))}><Icon name="x" /></button>;

  const leaveSheet = leaving && (
    <Sheet title="Leave this session?" onClose={() => setLeaving(false)}>
      <p className="muted">Everything you've logged is saved. You can pick it up again from the home screen.</p>
      <button className="btn" onClick={() => update(s => { s.activeSessionId = null; })}>Leave and resume later</button>
      <button className="btn danger" onClick={() => discard(session.id)}>Delete this session</button>
      <button className="btn ghost" onClick={() => setLeaving(false)}>Keep going</button>
    </Sheet>
  );

  if (phase === 'start') {
    const swapped = plan.filter(p => p.swapLabel);
    const dropped = leftOut(state, session);
    return (
      <div className="screen">
        <AppBar title={name} sub={sub} left={closeBtn} />
        <main className="page">
          <div className="stats">
            <div><div className="overline">Week</div><b>{session.week} of {program.weeks}</b></div>
            <div><div className="overline">RIR target</div><b>{program.rirByWeek[session.week]}{plan[0]?.rirExtra ? ' +1' : ''}</b></div>
            <div><div className="overline">Gym</div><b>{gym.name}</b></div>
          </div>
          <p className="lead">{program.weekNotes[session.week]}{program.sessions[session.type].note ? ` ${program.sessions[session.type].note}` : ''}</p>

          <h2>Readiness</h2>
          <ReadinessCard score={state.garminDays[session.date]?.readiness ?? null} type={session.type}
            choice={session.readiness ? session.readiness.accepted : null}
            onChoose={(score, accepted) => write('sessions', session.id, s => {
              const x = s.sessions.find(z => z.id === session.id)!;
              x.readiness = { score, accepted };
              x.warmupOnly = accepted && readinessSuggestion(score, session.type as SessionType).replaceWith === 'warmup-and-stretch' ? true : undefined;
            })} />

          <h2>Technique session</h2>
          <div className="card">
            <button className={'btn' + (session.technique ? ' on' : '')} aria-pressed={!!session.technique}
              onClick={() => write('sessions', session.id, s => { const x = s.sessions.find(z => z.id === session.id)!; x.technique = !x.technique || undefined; })}>
              {session.technique ? 'Technique session ✓' : 'Make this a technique session'}</button>
            <div className="muted small">Light weights (about 60%), smooth reps, 4+ in reserve. The app leaves this session out when it works out your next weights. You can also switch it on or off during the session.</div>
          </div>

          {swapped.length + dropped.length > 0 && (
            <>
              <h2>Swaps at this gym</h2>
              <div className="card list">
                {swapped.map(p => (
                  <div className="line" key={p.ex}>
                    <div><div className="strike muted small">{program.exercises[p.plannedEx].name}</div><div>{p.info.name}</div></div>
                    <Icon name="swap" />
                  </div>
                ))}
                {dropped.map(name => (
                  <div className="line" key={name}>
                    <div><div className="strike muted small">{name}</div><div>{leftOutWhy(state, session)}</div></div>
                    <Icon name="minus" />
                  </div>
                ))}
              </div>
            </>
          )}

          <h2>Today's exercises</h2>
          <div className="card list">
            {plan.map(p => (
              <div className="line" key={p.ex}>
                <div>
                  <div>{p.pair ? <span className="tag">{p.pair}{blocks(plan).find(b => b.includes(p))!.indexOf(p) + 1}</span> : null}{p.tag ? <span className="tag">{p.tag}</span> : null}{p.title}</div>
                  <div className="muted small">{schemeText(p)}{p.rir !== program.rirByWeek[session.week] ? ` · RIR ${p.rir}` : ''}</div>
                  <VideoLink info={p.info} />
                </div>
                <div className="muted nowrap">{p.usesWeight ? (p.targets[0]?.weight != null ? fmtKg(p.targets[0].weight) : 'Find load') : 'Bodyweight'}</div>
              </div>
            ))}
          </div>
        </main>
        <Dock><button className="btn primary" onClick={() => setPhase('warmup')}>Start warm-up</button></Dock>
        {leaveSheet}
      </div>
    );
  }

  if (phase === 'warmup') {
    const n = session.warmup.length;
    return (
      <div className="screen">
        <AppBar title="Warm-up" sub={`${n} of ${program.warmup.length} done · about 6 min`} left={closeBtn}
          right={<button className="link" onClick={() => setPhase('lifts')}>Skip</button>} />
        <div className="segs">{program.warmup.map((_, i) => <span key={i} className={session.warmup.includes(i) ? 'full' : ''} />)}</div>
        <main className="page">
          {program.warmup.map((d, i) => {
            const on = session.warmup.includes(i);
            return (
              <button key={i} className={'check' + (on ? ' on' : '')} aria-pressed={on} onClick={() => write('sessions', session.id, s => {
                const x = s.sessions.find(z => z.id === session.id)!;
                x.warmup = on ? x.warmup.filter(k => k !== i) : [...x.warmup, i];
              })}>
                <span className="circle">{on && <Icon name="check" size={18} />}</span>
                <span className="check-body">
                  <span className="check-top"><b>{d.name}</b><span className="dose">{d.dose}</span></span>
                  <span className="small muted">{d.how}</span>
                </span>
              </button>
            );
          })}
          <p className="lead">{session.warmupOnly ? 'Readiness is very low, so today is warm-up and stretching only.' : 'Each lift then starts with its own warm-up sets, with the weights to use. Log them with Done like any set; they never count.'}</p>
        </main>
        <Dock><button className="btn primary" onClick={() => setPhase(session.warmupOnly ? 'finish' : 'lifts')}>{session.warmupOnly ? 'Done for today' : 'Start lifting'}</button></Dock>
        {leaveSheet}
      </div>
    );
  }

  if (phase === 'finish') {
    // Warm-up exercises (the Thursday back-extension primer) are logged but never counted.
    const counted = plan.filter(p => !p.warmup);
    const work = sets.filter(s => !s.rampUp && !s.extra && counted.some(p => p.ex === s.exId));
    const mins = Math.round((Date.now() - session.startedAt) / 60000);
    const doneEx = counted.filter(p => work.some(s => s.exId === p.ex)).length;
    return (
      <div className="screen">
        <AppBar title="Session summary" sub={name} left={<button className="icon-btn" aria-label="Back to exercises" onClick={() => setPhase('lifts')}><Icon name="left" /></button>} />
        <main className="page">
          <div className="stats">
            <div><div className="overline">Time</div><b>{mins} min</b></div>
            <div><div className="overline">Exercises</div><b>{doneEx} of {counted.length}</b></div>
            <div><div className="overline">Sets</div><b>{work.length}</b></div>
          </div>
          {session.badDay && <div className="card warn-card"><Icon name="flag" /> Flagged as a bad day. Misses today won't count.</div>}
          <h2>What you did</h2>
          <div className="card list">
            {plan.map(p => {
              const done = work.filter(s => s.exId === p.ex).sort((a, b) => a.setNo - b.setNo || (a.side ?? '').localeCompare(b.side ?? ''));
              return (
                <div className="line top" key={p.ex}>
                  <div>
                    <div>{p.info.name}</div>
                    <div className="muted small">{done.length ? done.map(s => `${s.weight != null ? s.weight + '×' : ''}${s.reps}`).join('  ·  ') : 'Not done'}</div>
                  </div>
                  {done.length > 0 && <span className="ok"><Icon name="check" size={18} /></span>}
                </div>
              );
            })}
          </div>
          {session.notes && <><h2>Note</h2><div className="card">{session.notes}</div></>}
          <h2>Garmin</h2>
          <div className="card muted">Will match to your watch activity when synced.</div>
        </main>
        <Dock>
          <button className="btn primary" onClick={() => write('sessions', session.id, s => {
            const x = s.sessions.find(z => z.id === session.id)!;
            x.finishedAt = Date.now();
            const slot = s.schedule.find(z => z.idx === x.slotIdx);
            if (slot) slot.done = true;
            s.activeSessionId = null;
          })}>Finish session</button>
        </Dock>
      </div>
    );
  }

  return (
    <>
      <Lifts state={state} session={session} sets={sets} plan={plan} title={name} closeBtn={closeBtn} onFinish={() => setPhase('finish')} />
      {leaveSheet}
    </>
  );
}

type Panel = 'swap' | 'note' | 'pullups' | 'rest' | 'info' | null;

function Lifts({ state, session, sets, plan, title, closeBtn, onFinish }: {
  state: AppState; session: SessionLog; sets: SetLog[]; plan: PlanItem[]; title: string; closeBtn: ReactNode; onFinish: () => void;
}) {
  const bl = useMemo(() => blocks(plan), [plan]);
  const firstOpen = bl.findIndex(b => stepsFor(b, sets).some(s => !s.done));
  const [bi, setBi] = useState(firstOpen < 0 ? bl.length - 1 : firstOpen);
  const [timer, setTimer] = useState<Timer | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [note, setNote] = useState(session.notes ?? '');
  const touch = useRef<{ x: number; y: number } | null>(null);

  const block = bl[Math.min(bi, bl.length - 1)];
  const steps = stepsFor(block, sets);
  const editing = editId ? steps.find(s => s.done?.id === editId) : undefined;
  // In a pair (A1/A2), every exercise's warm-up sets come before the first working set of either (27 Oct 2026).
  const [warmSkipped, setWarmSkipped] = useState<string[]>([]);
  const needsWarm = (it: PlanItem) => it.usesWeight && it.ramp.length > 0 && !warmSkipped.includes(it.ex)
    && !sets.some(s => s.exId === it.ex && !s.rampUp && !s.extra) && sets.filter(s => s.exId === it.ex && s.rampUp).length < it.ramp.length;
  const warmFirst = !editing && block.length > 1 ? block.find(needsWarm) : undefined;
  const current: Step | undefined = editing ?? (warmFirst ? steps.find(s => s.item === warmFirst && s.round === 0 && !s.done) : undefined) ?? steps.find(s => !s.done);
  const item = current?.item ?? block[0];
  const gym = state.profiles.find(p => p.id === session.gymId)!;
  const program = state.program!;
  const last = bi === bl.length - 1;
  const go = (d: number) => { setEditId(null); setPanel(null); setBi(i => Math.max(0, Math.min(bl.length - 1, i + d))); window.scrollTo(0, 0); };
  const patchSession = (fn: (x: SessionLog) => void) => write('sessions', session.id, s => fn(s.sessions.find(z => z.id === session.id)!));
  const blockDone = (b: PlanItem[]) => stepsFor(b, sets).every(s => s.done);
  const extras = sets.filter(s => s.extra).length;
  const swaps = program.swaps.filter(sw => sw.from === item.plannedEx);

  const timerNode = timer && (
    <RestTimer timer={timer}
      onAdd={() => setTimer(t => (t ? { end: Math.max(t.end, Date.now()) + 30000, total: t.total + 30 } : t))}
      onClose={() => setTimer(null)} />
  );

  return (
    <div
      className="screen"
      onTouchStart={e => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchEnd={e => {
        if (!touch.current || panel) return;
        const dx = e.changedTouches[0].clientX - touch.current.x;
        const dy = e.changedTouches[0].clientY - touch.current.y;
        touch.current = null;
        if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 2) go(dx < 0 ? 1 : -1);
      }}
    >
      <AppBar title={title} sub={<><Icon name="clock" size={13} /> <Elapsed since={session.startedAt} />{session.badDay ? ' · bad day' : ''}</>}
        left={closeBtn} right={<button className="link" onClick={onFinish}>Finish</button>} />
      <div className="segs tap">
        {bl.map((b, i) => <button key={i} aria-label={`Exercise ${i + 1}`} className={(blockDone(b) ? 'full ' : '') + (i === bi ? 'cur' : '')} onClick={() => go(i - bi)} />)}
      </div>

      <main className="page">
        <div className="ex-head">
          <button className="icon-btn" aria-label="Previous exercise" disabled={bi === 0} onClick={() => go(-1)}><Icon name="left" /></button>
          <div className="ex-title">
            <div className="overline">Exercise {bi + 1} of {bl.length}{block.length > 1 ? ' · pair, alternate sets' : ''}</div>
            <h1>{block.length > 1 && current ? <span className="tag">{item.pair}{block.indexOf(item) + 1}</span> : null}{item.title}</h1>
          </div>
          <button className="icon-btn" aria-label="Next exercise" disabled={last} onClick={() => go(1)}><Icon name="right" /></button>
        </div>
        {item.swapLabel && <div className="notice"><Icon name="swap" size={16} /> {item.swapLabel}</div>}

        {item.setup
          ? <SetupCard item={item} gymId={gym.id} gymName={gym.name} dock={timerNode} />
          : current
            ? <SetEditor key={(current.done?.id ?? '') + item.ex + current.round + (current.side ?? '')} state={state} session={session} sets={sets}
                warmSkipped={warmSkipped.includes(item.ex)} onSkipWarm={() => setWarmSkipped(w => [...w, item.ex])}
                step={current} block={block} gymId={gym.id} timer={timerNode}
                onCancelEdit={() => setEditId(null)}
                onLogged={rest => { setEditId(null); if (rest) setTimer({ end: Date.now() + rest * 1000, total: rest }); }} />
            : (
              <>
                <div className="card done-card"><span className="ok big-ok"><Icon name="check" size={30} /></span><div><b>All sets done. Nice work.</b><div className="muted small">Tap a set below if you need to change it.</div></div></div>
                <Dock>{timerNode}<button className="btn primary" onClick={() => (last ? onFinish() : go(1))}>{last ? 'Review and finish' : 'Next exercise'}</button></Dock>
              </>
            )}

        <h2>Sets</h2>
        <div className="card list">
          {sets.filter(s => s.rampUp && block.some(b => b.ex === s.exId)).map(s => (
            <button className="setrow done" key={s.id} onClick={() => update(st => { st.sets = st.sets.filter(x => x.id !== s.id); })}>
              <span className="circle sm" /><span className="grow">Warm-up set</span><span className="muted">{s.weight} kg × {s.reps}</span><span className="muted"><Icon name="trash" size={16} /></span>
            </button>
          ))}
          {steps.map((s, i) => (
            <button key={i} className={'setrow' + (s === current ? ' cur' : '') + (s.done ? ' done' : '')} disabled={!s.done} onClick={() => { setEditId(s.done!.id); window.scrollTo(0, 0); }}>
              <span className={'circle sm' + (s.done ? ' on' : '')}>{s.done && <Icon name="check" size={14} />}</span>
              <span className="grow">{block.length > 1 ? `${s.item.pair}${block.indexOf(s.item) + 1} · ` : ''}Set {s.round + 1}{s.side ? ` · ${sideName(s.side)}` : ''}</span>
              <span>{s.done ? setText(s.done) : `${s.item.usesWeight ? fmtKg(s.item.targets[s.round].weight) + ' × ' : ''}${s.item.repsLabel[s.round]}`}</span>
            </button>
          ))}
        </div>

        <div className="actions">
          <button onClick={() => setPanel('swap')}><Icon name="swap" /><span>Swap</span></button>
          <button className={session.technique ? 'on' : ''} aria-pressed={!!session.technique} onClick={() => patchSession(x => { x.technique = !x.technique || undefined; })}><Icon name="bar" /><span>{session.technique ? 'Technique ✓' : 'Technique'}</span></button>
          <button className={session.badDay ? 'on' : ''} aria-pressed={!!session.badDay} onClick={() => patchSession(x => { x.badDay = !x.badDay; })}><Icon name="flag" /><span>{session.badDay ? 'Bad day ✓' : 'Bad day'}</span></button>
          <button className={session.notes ? 'on' : ''} onClick={() => { setNote(session.notes ?? ''); setPanel('note'); }}><Icon name="note" /><span>Note</span></button>
          <button onClick={() => setPanel('rest')}><Icon name="clock" /><span>Rest {clock(item.rest)}</span></button>
        </div>
        <button className="btn ghost" onClick={() => setPanel('info')}><Icon name="info" size={18} /> How to do it</button>

        <h2>Today's full plan</h2>
        <div className="card list">
          {bl.map((b, i) => {
            const st = stepsFor(b, sets);
            const n = st.filter(s => s.done).length;
            return (
              <button key={i} className={'setrow planrow' + (i === bi ? ' cur' : '') + (n === st.length ? ' done' : '')} onClick={() => go(i - bi)}>
                <span className={'circle sm' + (n === st.length ? ' on' : '')}>{n === st.length ? <Icon name="check" size={14} /> : null}</span>
                <span className="grow">
                  {b.map(p => (
                    <span className="plan-ex" key={p.ex}>
                      <span>{b.length > 1 ? <span className="tag">{p.pair}{b.indexOf(p) + 1}</span> : null}{p.info.name}</span>
                      <span className="muted small">{schemeText(p)}{p.usesWeight && p.targets[0]?.weight != null ? ` · ${fmtKg(p.targets[0].weight)}` : ''}</span>
                    </span>
                  ))}
                </span>
                <span className="muted small nowrap">{n === st.length ? 'Done' : n ? `${n} of ${st.length}` : i === bi ? 'Now' : ''}</span>
              </button>
            );
          })}
        </div>
        <button className="btn ghost" onClick={() => setPanel('pullups')}>Extra pull-ups{extras ? ` · ${extras} logged` : ''}</button>
      </main>

      {panel === 'swap' && (
        <Sheet title={`Swap ${program.exercises[item.plannedEx].name}`} onClose={() => setPanel(null)}>
          <p className="muted">For this session only.</p>
          {swaps.map(sw => (
            <button className="btn option" key={sw.to + sw.when} onClick={() => { patchSession(x => { x.swaps[item.plannedEx] = sw.to; }); setPanel(null); }}>
              <b>{sw.to === DROP ? 'Leave it out' : program.exercises[sw.to].name}</b><span className="small muted">{sw.label}</span>
            </button>
          ))}
          {session.swaps[item.plannedEx] && <button className="btn" onClick={() => { patchSession(x => { delete x.swaps[item.plannedEx]; }); setPanel(null); }}>Back to {program.exercises[item.plannedEx].name}</button>}
          {!swaps.length && <p className="muted">No swaps are set up for this exercise yet.</p>}
          <button className="btn ghost" onClick={() => setPanel(null)}>Cancel</button>
        </Sheet>
      )}
      {panel === 'note' && (
        <Sheet title="Session note" onClose={() => setPanel(null)}>
          <textarea rows={4} autoFocus placeholder="Anything worth remembering about today" value={note} onChange={e => setNote(e.target.value)} />
          <button className="btn primary" onClick={() => { patchSession(x => { x.notes = note.trim() || undefined; }); setPanel(null); }}>Save note</button>
        </Sheet>
      )}
      {panel === 'pullups' && (
        <Sheet title="Extra pull-ups" onClose={() => setPanel(null)}>
          <p className="muted">Easy practice sets, never to failure. They don't affect progression.</p>
          <div className="grid2">
            {[2, 3].map(reps => (
              <button className="btn" key={reps} onClick={() => {
                const id = uid();
                write('sets', id, s => { s.sets.push({ id, sessionId: session.id, exId: 'pull_up', plannedExId: 'pull_up', setNo: extras + 1, weight: null, reps, rir: null, extra: true, suggestedWeight: null, suggestedReps: null, ts: Date.now() }); });
                setPanel(null);
              }}>Log {reps} reps</button>
            ))}
          </div>
        </Sheet>
      )}
      {panel === 'rest' && (
        <Sheet title={`Rest time · ${item.info.name}`} onClose={() => setPanel(null)}>
          <Stepper label="Rest between sets" unit="min:sec" value={clock(item.rest)}
            onMinus={() => update(s => { s.restOverrides[item.ex] = Math.max(15, item.rest - 15); })}
            onPlus={() => update(s => { s.restOverrides[item.ex] = item.rest + 15; })} />
          <button className="btn primary" onClick={() => setPanel(null)}>Done</button>
        </Sheet>
      )}
      {panel === 'info' && (
        <Sheet title={item.info.name} onClose={() => setPanel(null)}>
          {item.info.note && <p>{item.info.note}</p>}
          <a className="btn" href={videoUrl(item.info)} target="_blank" rel="noopener noreferrer">Watch on YouTube</a>
          <button className="btn ghost" onClick={() => setPanel(null)}>Close</button>
        </Sheet>
      )}
    </div>
  );
}

function SetupCard({ item, gymId, gymName, dock }: { item: PlanItem; gymId: string; gymName: string; dock: ReactNode }) {
  const [v, setV] = useState('');
  // Some stacks change step part-way up (5s to 60 kg, then 10s). Optional, asked with the step.
  const [changes, setChanges] = useState(false);
  const [from, setFrom] = useState('');
  const [then, setThen] = useState('');
  const changeOk = !changes || (Number(from) > 0 && Number(then) > 0);
  const q = item.setup === 'machine'
    ? (item.info.plateLoaded ? 'What is the smallest weight jump you can make on this machine?' : 'What is the weight step on this machine?')
    : item.setup === 'plate' ? 'What is the smallest barbell plate here?' : 'Which kettlebell sizes are here?';
  const hint = item.setup === 'machine' && item.info.perSide ? 'In kg, on one side. For example 2.5 if the smallest plate you would add to one arm is 2.5 kg.' : item.setup === 'machine' && item.info.plateLoaded ? 'In kg, in total. For example 2.5 if the smallest plates are 1.25 kg and you add one each side.' : item.setup === 'machine' ? 'In kg. The gap between one pin position and the next.' : item.setup === 'plate' ? 'In kg, for a single plate.' : 'In kg, separated by commas. For example: 8, 12, 16, 20';
  const quick = item.setup === 'machine' ? ['2.5', '5', '7', '10'] : item.setup === 'plate' ? ['0.5', '1', '1.25', '2.5'] : [];
  const save = (raw: string) => {
    const nums = raw.split(/[ ,]+/).map(Number).filter(n => n > 0);
    if (!nums.length) return;
    update(s => {
      const g = s.profiles.find(p => p.id === gymId)!;
      if (item.setup === 'machine') {
        g.machineSteps[item.ex] = nums[0];
        if (changes && changeOk) g.machineChange = { ...(g.machineChange ?? {}), [item.ex]: { from: Number(from), step: Number(then) } };
      }
      else if (item.setup === 'plate') g.smallestPlate = nums[0];
      else g.kettlebells = nums.sort((a, b) => a - b);
    });
  };
  return (
    <>
      <div className="card">
        <div className="overline">One quick question · {gymName} gym</div>
        <div className="q">{q}</div>
        <div className="muted small">{hint}</div>
        {quick.length > 0 && <div className="grid4">{quick.map(x => <button className={'btn' + (changes && v === x ? ' primary' : '')} key={x} onClick={() => (changes ? setV(x) : save(x))}>{x}</button>)}</div>}
        <input inputMode={item.setup === 'kettlebell' ? 'text' : 'decimal'} value={v} onChange={e => setV(e.target.value)} placeholder={item.setup === 'kettlebell' ? '8, 12, 16, 20' : 'Another number'} />
        {item.setup === 'machine' && !changes && <button className="btn ghost" onClick={() => setChanges(true)}>The step changes higher up the stack</button>}
        {item.setup === 'machine' && changes && (
          <>
            <div className="muted small">Enter the step for the lighter part above, then where it changes. For example: 5 kg steps up to 60 kg, then 10 kg steps.</div>
            <div className="grid2">
              <input inputMode="decimal" aria-label="Step changes from" value={from} onChange={e => setFrom(e.target.value)} placeholder="Changes at (kg)" />
              <input inputMode="decimal" aria-label="Step above that" value={then} onChange={e => setThen(e.target.value)} placeholder="Step above that" />
            </div>
            <button className="btn ghost" onClick={() => setChanges(false)}>It's the same step all the way up</button>
          </>
        )}
        <div className="muted small">Asked once per gym. You can change it later in Settings.</div>
      </div>
      <Dock>{dock}<button className="btn primary" disabled={!v.trim() || !changeOk} onClick={() => save(v)}>Save and continue</button></Dock>
    </>
  );
}

function SetEditor({ state, session, sets, step, block, gymId, timer, onLogged, onCancelEdit, warmSkipped, onSkipWarm }: {
  state: AppState; session: SessionLog; sets: SetLog[]; step: Step; block: PlanItem[]; gymId: string; timer: ReactNode;
  warmSkipped: boolean; onSkipWarm: () => void;
  onLogged: (restSeconds: number | null) => void; onCancelEdit: () => void;
}) {
  const { item, round, side, done } = step;
  const target = item.targets[round];
  const gym = state.profiles.find(p => p.id === gymId)!;
  const prevThisSession = sets.filter(s => s.exId === item.ex && !s.extra).at(-1);
  const last = lastSet(state, item.ex, round + 1, side, session, item.equip === 'machine');
  const findLoad = item.usesWeight && target.weight === null;

  // With no suggestion yet (week 1), later sets follow what was just lifted; RPT back sets drop 10% each.
  const topToday = sets.find(s => s.exId === item.ex && s.setNo === 1 && !s.rampUp && !s.extra)?.weight ?? null;
  const carried = item.scheme.t === 'rpt' && topToday !== null
    ? roundNearest(topToday * Math.pow(0.9, round), item.equip, gym, item.ex)
    : prevThisSession?.weight ?? null;
  // If the first set today was logged at a different weight from the suggestion (a manual override),
  // the remaining sets follow what was actually lifted instead of going back to the suggestion.
  const firstToday = sets.find(s => s.exId === item.ex && s.setNo === 1 && !s.rampUp && !s.extra);
  const overridden = !!firstToday && item.targets[0].weight !== null && firstToday.weight !== item.targets[0].weight;
  const [weight, setWeight] = useState<number | null>(done ? done.weight : overridden ? carried : target.weight ?? carried);
  // Side plank: the hold builds to 45 s first, then the dips (3 Nov 2026).
  const holdsHere = item.scheme.t === 'stage' && !!item.scheme.hold;
  const aim = sidePlankAim(item, last, target.reps, holdsHere ? pastFor(state, item.ex, session).at(-1)?.sets : []);
  const sameStage = aim.sameStage;
  const aimReps = holdsHere ? aim.reps : target.reps;
  const aimHold = holdsHere ? aim.hold : null;
  const [reps, setReps] = useState(done ? done.reps : aimReps);
  const [rir, setRir] = useState<number | null>(done ? done.rir : null);
  const [controlled, setControlled] = useState(done ? !!done.controlled : false);
  const [assist, setAssist] = useState<string>(done?.assist ?? item.assist ?? 'band');
  // Lateral bend: the stage can be changed on the day (27 Oct 2026); it is saved on the set.
  const [stageNow, setStageNow] = useState<number | undefined>(done?.level ?? item.level);
  // Side plank: seconds held after the reps, pre-filled with last time's hold on this side.
  const holds = item.scheme.t === 'stage' && !!item.scheme.hold;
  const [holdSec, setHoldSec] = useState<number | null>(done ? done.holdSec ?? null : holds ? aimHold ?? 20 : null);
  // Resistance tubes (17 Dec 2026): pre-filled with this session's last set, else last time's, else the starting tubes.
  const tubeStart = item.info.tubes;
  const [tubes, setTubes] = useState<string[]>(() => parseTubes(done?.tubes ?? prevThisSession?.tubes ?? last?.tubes ?? tubeStart ?? ''));
  // What set 1 would be pre-filled with, to come back to after the warm-up sets.
  const working = useRef({ weight, reps });

  const bump = (dir: number) => {
    if (item.equip === 'kettlebell' && gym.kettlebells.length) {
      const bells = gym.kettlebells;
      if (weight === null) return setWeight(bells[0]);
      const i = bells.findIndex(b => b >= weight);
      const at = i < 0 ? bells.length - 1 : i;
      return setWeight(bells[Math.max(0, Math.min(bells.length - 1, bells[at] === weight ? at + dir : dir > 0 ? at : at - 1))]);
    }
    setWeight(w => nudge(w ?? 0, dir > 0 ? 1 : -1, item.equip, gym, item.ex));
  };

  const save = (rampUp: boolean) => {
    if (item.usesWeight && weight === null) return;
    navigator.vibrate?.(25);
    const id = rampUp ? uid() : done?.id ?? uid();
    const row: SetLog = {
      id, sessionId: session.id, exId: item.ex, plannedExId: item.plannedEx,
      setNo: rampUp ? 0 : round + 1, side: rampUp ? undefined : side,
      weight: item.usesWeight ? weight : null, reps, rir: rampUp ? null : rir,
      rampUp: rampUp || undefined,
      controlled: item.scheme.t === 'legraise' || item.scheme.t === 'stage' ? controlled : undefined,
      assist: item.scheme.t === 'nordic' ? assist : undefined,
      level: item.scheme.t === 'stage' ? stageNow : item.level,
      holdSec: holds && !rampUp && holdSec !== null ? holdSec : undefined,
      tubes: tubeStart && tubes.length ? tubes.join('+') : undefined,
      suggestedWeight: rampUp && pending ? pending.weight : target.weight, suggestedReps: rampUp && pending ? pending.reps : target.reps, ts: done?.ts ?? Date.now(),
    };
    write('sets', id, s => {
      const i = s.sets.findIndex(x => x.id === id);
      if (i >= 0) s.sets[i] = row; else s.sets.push(row);
    });
    if (rampUp || done) return onLogged(null);
    // Rest starts once the round is finished: after A2 in a pair, after the right side on each-leg lifts.
    const next = stepsFor(block, [...sets, row]).find(s => !s.done);
    onLogged(!next || next.round !== round ? item.rest : null);
  };

  const remove = () => {
    update(s => { s.sets = s.sets.filter(x => x.id !== done!.id); });
    onCancelEdit();
  };

  const canRamp = !done && round === 0 && side !== 'R' && item.usesWeight && !sets.some(s => s.exId === item.ex && !s.rampUp && !s.extra);
  // Warm-up sets come first (changed 15 Oct 2026): the screen shows the next one, pre-filled and editable,
  // and the main Done button logs it as a warm-up that never counts. Skip goes straight to set 1.
  const rampDone = sets.filter(s => s.exId === item.ex && s.rampUp).length;
  const showRamp = canRamp && (item.isMain || item.ramp.length > 0);
  const pending = showRamp && !warmSkipped && rampDone < item.ramp.length ? item.ramp[rampDone] : null;
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) { setWeight(pending.weight); setReps(pending.reps); }
    else if (wasPending.current) { setWeight(working.current.weight); setReps(working.current.reps); }
    wasPending.current = !!pending;
  }, [rampDone, !!pending]); // eslint-disable-line react-hooks/exhaustive-deps
  const unit = item.scheme.t === 'fixed' && item.scheme.unit ? item.scheme.unit : 'reps';

  return (
    <>
      {showRamp && (
        <div className="card">
          <div className="overline">Warm-up sets · not counted</div>
          {item.ramp.length > 0 ? (
            <>
              <div className="list">
                {item.ramp.map((t, i) => (
                  <div key={i} className={'setrow planrow' + (i < rampDone ? ' done' : '') + (pending && i === rampDone ? ' cur' : '')}>
                    <span className={'circle sm' + (i < rampDone ? ' on' : '')}>{i < rampDone && <Icon name="check" size={14} />}</span>
                    <span className="grow">{fmtKg(t.weight)} × {t.reps}{item.info.eachSide ? ' each side' : ''}</span>
                    {pending && i === rampDone && <span className="muted small">Now</span>}
                  </div>
                ))}
              </div>
              {pending && <button className="btn ghost" onClick={onSkipWarm}>Skip warm-up sets</button>}
              <div className="muted small">{item.ramp.length > 1 ? 'Easy and crisp, about a minute between them. Then rest 2–3 minutes before the first working set below.' : 'Light and easy, just to groove the movement. Then straight into the first working set below.'}</div>
            </>
          ) : (
            <div className="muted">Build up over 2–3 lighter sets: about half, then three-quarters of what you expect to lift, for a few easy reps each. Log each one with "Log as warm-up set" below, then do your first counted set.</div>
          )}
        </div>
      )}
      {pending ? (
        <div className="card target-card">
          <div className="row"><div className="overline">Warm-up set {rampDone + 1} of {item.ramp.length} · not counted</div></div>
          <div className="targ">{fmtKg(pending.weight)}<span className="times"> × {pending.reps}{item.info.eachSide ? ' each side' : ''}</span></div>
          <div className="row meta"><span className="muted">Then set 1: {findLoad ? 'find your load' : fmtKg(target.weight)} × {item.repsLabel[0]}</span></div>
        </div>
      ) : (
      <div className={'card target-card' + (done ? ' editing' : '')}>
        <div className="row">
          <div className="overline">{done ? 'Editing · ' : ''}Set {round + 1} of {item.targets.length}{side ? ` · ${sideName(side)} side` : ''}</div>
          <div className="overline">RIR target {item.rir}{item.rirExtra && item.isMain && round === 0 ? ' +1' : ''}</div>
        </div>
        <div className="targ">
          {item.usesWeight ? (findLoad ? 'Find your load' : fmtKg(target.weight)) : tubeStart ? (tubes.length ? tubeName(tubes.join('+')) : kitFor(tubeStart).list === LOOPS ? 'Bodyweight' : 'Pick your tubes') : 'Bodyweight'}
          <span className="times"> × {item.repsLabel[round]}</span>
        </div>
        <div className="row meta">
          <span><span className="muted">Last time </span>{last ? setText(last) : '—'}</span>
          {item.reason && !findLoad && <span className="muted right">{item.reason}</span>}
        </div>
        {item.before && round === 0 && !done && <div className="notice inline"><Icon name="info" size={16} /> {item.before}</div>}
        {holdsHere && !done && <div className="muted small">Aim today: {aimReps} dips, then hold {aimHold ?? 20} s{aim.note ? ` (${aim.note})` : ''}. Stop the hold when your hips start to sag.</div>}
      </div>
      )}

      {item.usesWeight && (<>
        <Stepper label="Weight" unit={item.equip === 'added' ? 'kg added' : item.equip === 'dumbbell' ? 'kg each' : item.info.perSide ? 'kg each side' : 'kg'} value={weight} onMinus={() => bump(-1)} onPlus={() => bump(1)} onType={setWeight} />
        {kettlebellOnly(weight, item.equip, gym, item.ex) && <p className="small muted">Use {weight} kg kettlebells (between two dumbbell sizes).</p>}
      </>)}
      {tubeStart && (
        <div className="field">
          <div className="field-label">{kitFor(tubeStart).label}</div>
          <div className="seg" style={{ gridTemplateColumns: `repeat(${kitFor(tubeStart).list.length}, 1fr)` }}>
            {kitFor(tubeStart).list.map(t => (
              <button key={t.id} className={tubes.includes(t.id) ? 'on' : ''} aria-pressed={tubes.includes(t.id)}
                onClick={() => setTubes(cur => cur.includes(t.id) ? cur.filter(x => x !== t.id) : kitFor(tubeStart).list.map(x => x.id).filter(x => x === t.id || cur.includes(x)))}>{t.short}</button>
            ))}
          </div>
          <div className="small muted">{kitFor(tubeStart).tip}</div>
        </div>
      )}
      <Stepper label={unit === 'reps' ? 'Reps' : 'Distance'} unit={unit} value={reps} onMinus={() => setReps(r => Math.max(0, r - 1))} onPlus={() => setReps(r => r + 1)} />

      {!pending && <div className="field">
        <div className="field-label">Reps left in the tank (RIR)</div>
        <Segmented options={RIRS.map((label, value) => ({ value, label }))} value={rir} onChange={setRir} />
      </div>}

      {holds && !pending && (
        <Stepper label="Hold at the end" unit="seconds" value={holdSec} onMinus={() => setHoldSec(h => Math.max(0, (h ?? 0) - 5))} onPlus={() => setHoldSec(h => (h ?? 0) + 5)} onType={setHoldSec} />
      )}
      {item.scheme.t === 'stage' && !pending && (
        <div className="field">
          <div className="field-label">Stage</div>
          <Segmented options={stageNames(state.program!, item.scheme).map((name, i) => ({ value: i + 1, label: `${i + 1}: ${name.replace('Hands ', '')}` }))} value={stageNow ?? 1} onChange={v => v && setStageNow(v)} />
        </div>
      )}
      {item.scheme.t === 'stage' && (
        <button className={'check' + (controlled ? ' on' : '')} aria-pressed={controlled} onClick={() => setControlled(c => !c)}>
          <span className="circle">{controlled && <Icon name="check" size={18} />}</span>
          <span className="check-body"><b>Controlled</b><span className="small muted">Tick it whenever the set was controlled, whatever the reps. The stage goes up once every set, both sides, is {item.scheme.range[1]} reps and ticked.</span></span>
        </button>
      )}
      {item.scheme.t === 'legraise' && (
        <button className={'check' + (controlled ? ' on' : '')} aria-pressed={controlled} onClick={() => setControlled(c => !c)}>
          <span className="circle">{controlled && <Icon name="check" size={18} />}</span>
          <span className="check-body"><b>Controlled, no swing</b><span className="small muted">Tick it whenever the set was controlled. The level goes up once all 3 sets reach the target and are ticked.</span></span>
        </button>
      )}
      {item.scheme.t === 'nordic' && (
        <div className="field">
          <div className="field-label">Assistance</div>
          <Segmented options={NORDIC_LEVELS.map(l => ({ value: l as string, label: l[0].toUpperCase() + l.slice(1) }))} value={assist} onChange={v => v && setAssist(v)} />
        </div>
      )}

      <Dock>
        {timer}
        {canRamp && !pending && <button className="btn slim" disabled={weight === null} onClick={() => save(true)}>Log as warm-up set (not counted)</button>}
        {done && (
          <div className="grid2">
            <button className="btn danger" onClick={remove}>Delete set</button>
            <button className="btn" onClick={onCancelEdit}>Cancel</button>
          </div>
        )}
        <button className="btn primary" disabled={item.usesWeight && weight === null} onClick={() => save(!!pending)}>
          {done ? 'Save change' : item.usesWeight && weight === null ? 'Enter a weight' : pending ? 'Done · warm-up set' : 'Done'}
        </button>
      </Dock>
    </>
  );
}
