// The Today tab (spec 5.1): what to do today, anything that needs a decision, and what's coming.
import { useEffect, useState } from 'react';
import { readinessSuggestion } from './engine/running';
import { addDays, isGym, shiftFrom, Slot } from './engine/schedule';
import { startGym } from './Gym';
import { startPracticeRun } from './Run';
import { mobilityTargetText, mobilityThisWeek } from './Stretch';
import { buildRun } from './runplan';
import { EASY_HR_HIGH, EASY_HR_OK } from './engine/running';
import { easyPace, trendTiles } from './stats';
import { energyView } from './nutrition';
import { latestRunForDebrief, reviewToShow, runDebrief } from './coach';
import { DebriefCard, ReviewCard } from './CoachCards';
import { AppState, Checkin, MOBILITY, currentSpeeds, Feel, gymForDate, PLACES, RunType, sessionShort, today, uid, update, VIEW_ONLY } from './store';
import { autoGarminSync, requestGarminSync, syncNow, SyncView, waitingTooLong } from './sync';
import { Icon, Segmented, Sheet, SyncNowButton } from './ui';
import { HeavyGuardCard, NAMES, niceDate, Target, TravelCard, TypeIcon } from './Views';

const PRACTICE_FOR_TESTS = import.meta.env.DEV && new URLSearchParams(location.search).has('practice');
const SHORT = new Proxy({} as Record<string, string>, { get: (_t, k) => sessionShort(String(k)) });
const FEELS: { value: Feel; label: string }[] = [{ value: 'ok', label: 'Normal' }, { value: 'stiff', label: 'Stiff' }, { value: 'worse', label: 'Worse' }];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/** One-line description of a planned session, e.g. "5 × 800 m at 13.8 km/h, 2 min recovery". */
function blurb(state: AppState, s: Slot): string {
  if (isGym(s.type)) return `${state.program!.sessions[s.type].items.length} exercises · ${placeName(gymForDate(state, s.date))}`;
  if (!state.program!.running) return 'Run';
  return buildRun(state.program!, s.week, s.type as RunType, currentSpeeds(state))?.summary ?? 'Run';
}

/** Morning-after check-in (5.4): two rows, about ten seconds. */
function CheckinCard({ state, t }: { state: AppState; t: string }) {
  const [knee, setKnee] = useState<Feel>('ok');
  const [back, setBack] = useState<Feel>('ok');
  // Every gym day gets its own check (the deadlift rule depends on Thursday's), oldest unanswered first.
  const last = state.sessions
    .filter(s => !s.practice && s.type !== MOBILITY && s.finishedAt && s.date < t && daysBetween(s.date, t) <= 3 && !state.checkins.some(c => c.sessionId === s.id))
    .sort((a, b) => a.startedAt - b.startedAt)[0];
  if (!last) return null;
  const save = () => {
    const sets = state.sets.filter(x => x.sessionId === last.id && !x.extra);
    const tagged = (tag: string) => [...new Set(sets.map(x => x.exId))].filter(ex => state.program!.exercises[ex]?.tags?.includes(tag));
    const anyTagged = (knee === 'worse' && tagged('knee').length > 0) || (back === 'worse' && tagged('back').length > 0);
    const c: Checkin = {
      id: last.id, sessionId: last.id, date: t, knee, back,
      reduce: anyTagged ? 'pending' : undefined,
      backFlare: back === 'worse' ? 'pending' : undefined,
      blockPull: knee === 'worse' && sets.some(x => x.plannedExId === 'deadlift') ? 'pending' : undefined,
    };
    update(s => { s.checkins.push(c); });
  };
  return (
    <div className="card">
      <div className="overline">Morning check-in · after {NAMES[last.type]}{daysBetween(last.date, t) > 1 ? ` on ${niceDate(last.date)}` : ''}</div>
      <b>How were your knee and back the morning after?</b>
      <div className="muted small"><b>Normal</b>: as it usually is. <b>Stiff</b>: the usual tightness after training that eases once you move. <b>Worse</b>: more pain than usual, or stiffness that isn't easing. Only Worse changes anything: it holds that session's main lifts at the same weight next week.</div>
      <div className="field"><div className="field-label">Knee</div><Segmented options={FEELS} value={knee} onChange={v => v && setKnee(v)} /></div>
      <div className="field"><div className="field-label">Back</div><Segmented options={FEELS} value={back} onChange={v => v && setBack(v)} /></div>
      <button className="btn primary fit-h" onClick={save}>Save check-in</button>
    </div>
  );
}

/** What follows a "worse" check-in (6.7). Each offer is Brad's call, and the answer is stored. */
function CheckinOffers({ state }: { state: AppState }) {
  const c = [...state.checkins].sort((a, b) => b.date.localeCompare(a.date)).find(x => x.reduce === 'pending' || x.backFlare === 'pending' || x.blockPull === 'pending');
  if (!c) return null;
  const session = state.sessions.find(s => s.id === c.sessionId);
  const sets = state.sets.filter(x => x.sessionId === c.sessionId && !x.extra);
  const ex = state.program!.exercises;
  const lifts = [...new Set(sets.map(x => x.exId))].filter(id => (c.knee === 'worse' && ex[id]?.tags?.includes('knee')) || (c.back === 'worse' && ex[id]?.tags?.includes('back')));
  const answer = (key: 'reduce' | 'backFlare' | 'blockPull', yes: boolean) => update(s => {
    s.checkins.find(x => x.id === c.id)![key] = yes ? 'yes' : 'no';
    if (!yes) return;
    const now = Date.now();
    if (key === 'reduce') {
      for (const id of lifts) s.reductions.push({ id: uid(), exId: id, createdAt: now, because: c.knee === 'worse' && ex[id]?.tags?.includes('knee') ? 'knee' : 'back' });
    } else if (key === 'backFlare') {
      const t = today();
      const week = s.schedule.find(x => !x.done && !x.skipped && x.date >= t)?.week;
      s.tempSwaps.push({ id: uid(), kind: 'back-flare', week, createdAt: now });
    } else {
      s.tempSwaps.push({ id: uid(), kind: 'block-pull', createdAt: now });
    }
  });
  const what = [c.knee === 'worse' ? 'knee' : null, c.back === 'worse' ? 'back' : null].filter(Boolean).join(' and ');
  const Row = ({ k, title, detail, yes }: { k: 'reduce' | 'backFlare' | 'blockPull'; title: string; detail: string; yes: string }) => (
    <div className="card alert-card">
      <div className="overline">Suggestion · {what} worse after {session ? NAMES[session.type] : 'your last session'}</div>
      <b>{title}</b>
      <div className="muted">{detail}</div>
      <div className="grid2">
        <button className="btn" onClick={() => answer(k, false)}>No thanks</button>
        <button className="btn primary fit-h" onClick={() => answer(k, true)}>{yes}</button>
      </div>
    </div>
  );
  return (
    <>
      {c.reduce === 'pending' && <Row k="reduce" title="Go 10% lighter next time on these lifts" detail={lifts.map(id => ex[id].name).join(', ')} yes="Go lighter" />}
      {c.backFlare === 'pending' && <Row k="backFlare" title="Ease off for a back-flare week"
        detail="For the rest of this training week: deadlift becomes 3 sets of 45° back extension, single-leg RDL and kettlebell swings are left out, back extensions don't go up in load, and lateral bends drop back one stage."
        yes="Ease off" />}
      {c.blockPull === 'pending' && <Row k="blockPull" title="Pull from blocks at your next deadlift session" detail="Bar set just below the knee, to take load off the knee." yes="Use block pulls" />}
    </>
  );
}

export function Home({ state, sync, onOpen, onStretch, onProgress }: { state: AppState; sync: SyncView; onOpen: (t: Target) => void; onStretch: () => void; onProgress: () => void }) {
  const [confirmWipe, setConfirmWipe] = useState(false);
  // A rest day taken on purpose (23 Oct 2026): skip today's session, or push everything back a day.
  const [resting, setResting] = useState<Slot | null>(null);
  const [kg, setKg] = useState('');
  const [protein, setProtein] = useState('');
  const [waist, setWaist] = useState('');
  const p = state.program!;
  const t = today();
  const stretched = (state.stretch[t] ?? []).length;
  // Body weight is asked for every morning (changed from weekly on 14 Oct 2026, for the calorie estimate).
  const lastWeight = [...state.weights].sort((a, b) => b.date.localeCompare(a.date))[0];
  const weightDue = !state.weights.some(w => w.date === t);
  // Waist (Brad, 18 Nov 2026): asked for on Wednesdays, in cm, alongside the weigh-in.
  const waists = state.nutrition.waist ?? {};
  const lastWaist = Object.keys(waists).sort().at(-1);
  const waistDue = new Date(t + 'T12:00:00').getDay() === 3 && waists[t] === undefined;
  const kgOk = Number(kg) > 20 && Number(kg) < 300, waistOk = Number(waist) > 40 && Number(waist) < 200;
  const yesterday = addDays(t, -1);
  const energy = energyView(state, t);
  const fmt = (n: number) => n.toLocaleString('en-AU');
  const started = t >= p.start;
  const todays = state.schedule.filter(s => s.date === t && !s.skipped).sort((a, b) => a.order - b.order);
  const upcoming = state.schedule.filter(s => s.date > t && !s.done && !s.skipped).slice(0, 7);
  const week = todays[0]?.week ?? state.schedule.find(s => s.date >= t)?.week ?? 1;
  // Earlier blocks' finished slots stay in the schedule for the calendar; the week strip counts this block only.
  const blockOf = (x: { idx: number }) => Math.floor(x.idx / 1000);
  const ref = todays[0] ?? state.schedule.find(s => s.date >= t);
  const weekSlots = state.schedule.filter(s => s.week === week && !s.skipped && (!ref || blockOf(s) === blockOf(ref)));
  const gym = gymForDate(state, t);
  const stint = state.stints.find(x => t >= x.start && t <= x.end);
  const practiceCount = state.sessions.filter(s => s.practice).length + state.runs.filter(r => r.practice).length;
  const inProgress = state.sessions.filter(s => !s.finishedAt);
  const runsOpen = state.runs.filter(r => !r.finishedAt);
  const garminDay = state.garminDays[t];
  // The strip never just disappears: until today's numbers arrive it shows the most recent day, labelled.
  const latestKey = garminDay ? t : Object.keys(state.garminDays).filter(d => d < t).sort().at(-1);
  const shownDay = latestKey ? state.garminDays[latestKey] : undefined;
  // Opening the app with no data for today asks for a fresh Garmin pull by itself (at most every 20 minutes).
  const [fetching, setFetching] = useState(false);
  const haveToday = !!garminDay;
  useEffect(() => {
    if (haveToday || !state.garminStatus) return;
    autoGarminSync().then(asked => setFetching(asked));
  }, [haveToday, t, !!state.garminStatus]);
  const lastGarmin = state.garminStatus?.lastSync ? Date.parse(state.garminStatus.lastSync) : null;
  const garminStale = state.garminStatus !== null && (lastGarmin === null || Date.now() - lastGarmin > 24 * 3600 * 1000);
  const alerts = state.alerts.filter(a => a.status === 'open');
  const travelDays = Array.from({ length: 15 }, (_, i) => addDays(t, i)).filter(d => state.days[d] === 'travel-none');

  const pace = p.running ? easyPace(state, t) : null;
  const lastRun = started ? latestRunForDebrief(state, t) : undefined;
  const debrief = lastRun ? runDebrief(state, lastRun) : null;
  const review = started ? reviewToShow(state, t, 'home') : null;
  // Why the pace card is suggesting what it is, in the order: had to slow, high average, heart rate that kept climbing.
  const paceWhy = !pace ? '' : pace.why === 'up' ? `All at ${EASY_HR_OK} or under and steady, so there's room to go a little quicker.`
    : pace.runs.some(r => r.avgHr >= EASY_HR_HIGH) ? `At least one was ${EASY_HR_HIGH} or over, which is too hard for an easy day.`
    : pace.runs.every(r => r.slowed) ? 'You had to slow down part-way on both to keep them easy.'
    : `The averages look fine, but heart rate kept climbing during both (${pace.runs.map(r => (r.steady ? `up ${r.steady.driftPct}% to about ${r.steady.lateThird}` : r.slowed ? 'slowed part-way' : `average ${r.avgHr}`)).join('; ')}), so this speed isn't truly easy yet.`;
  const answerPace = (accept: boolean) => update(s => {
    // Stored like every other suggestion: what was offered, when, and whether it was taken.
    s.alerts.push({ id: pace!.evidenceId, kind: 'easy-pace', date: t, status: accept ? 'accepted' : 'ignored' });
    if (accept) s.speeds = { ...currentSpeeds(s), easy: pace!.speed };
  });
  const answerAlert = (id: string, accept: boolean) => update(s => {
    const a = s.alerts.find(x => x.id === id)!;
    a.status = accept ? 'accepted' : 'ignored';
    if (!accept) return;
    if (a.kind === 'intervals-slipping') {
      // Pull-back rule 1: drop the next Gym B.
      const next = s.schedule.find(x => x.type === 'gymB' && !x.done && !x.skipped && x.date >= t);
      if (next) next.skipped = true;
    } else {
      // Pull-back rule 2: two full days off; everything moves two days.
      s.schedule = shiftFrom(s.schedule, t, 2);
    }
  });

  return (
    <main className="page home">
      <header className="home-head">
        <div>
          <div className="overline">{niceDate(t, true)}</div>
          <h1>{started ? `Block ${p.block} · Week ${week}` : 'Compound'}</h1>
          <div className="muted">{started ? (state.where ? PLACES.find(x => x.gym === gym.id)?.long ?? `${gym.name} gym` : `${gym.name} gym${stint ? ` · ${stint.location}` : ''}`) : `Block ${p.block} starts ${niceDate(p.start)}`}</div>
        </div>
        <button className={'pill' + (sync.pending ? ' warn' : '')} onClick={() => syncNow()}>
          <Icon name="cloud" size={16} /> {sync.pending ? `${sync.pending} to upload` : 'All uploaded'}
        </button>
      </header>

      {waitingTooLong(sync) && (
        <div className="card warn-card"><Icon name="cloud" />
          <div>Some items have been waiting more than 24 hours to upload. They are safe on this phone. Check your signal, then tap the upload badge to retry.</div>
        </div>
      )}
      {garminStale && (
        <div className="card">
          <div className="row warn-text"><Icon name="info" />
            <div className="grow">Garmin data is out of date. Last synced {state.garminStatus?.lastSync ? niceDate(state.garminStatus.lastSync.slice(0, 10)) : 'never'}. Everything else works as normal.</div>
          </div>
          <SyncNowButton request={requestGarminSync} />
        </div>
      )}
      {shownDay && (
        <div className="stack tight">
          <div className={'stats four' + (garminDay ? '' : ' old')}>
            <div><div className="overline">Readiness</div><b>{shownDay.readiness ?? '—'}</b></div>
            <div><div className="overline">Sleep</div><b>{shownDay.sleepHours != null ? `${shownDay.sleepHours.toFixed(1)} h` : '—'}</b></div>
            <div><div className="overline">Resting HR</div><b>{shownDay.restingHr ?? '—'}</b></div>
            <div><div className="overline">HRV</div><b>{shownDay.hrv != null ? Math.round(shownDay.hrv) : '—'}</b></div>
          </div>
          {!garminDay && (
            <div className="muted small">
              These are from {niceDate(latestKey!, true)}. {fetching ? "Today's Garmin numbers are being fetched now; they usually arrive within two minutes." : "Today's Garmin numbers aren't in yet. Make sure your watch has synced to the Garmin app, then use Sync Garmin now in Settings."}
            </div>
          )}
        </div>
      )}

      {VIEW_ONLY && (
        <div className="card row"><Icon name="info" />
          <div className="grow">You're on the computer, so this is view only. Log sessions, check-ins and body weight on your phone.</div>
        </div>
      )}

      {state.notices.map(n => (
        <div className="card row" key={n.id}>
          <div className="grow"><div className="overline">Schedule change</div>{n.text}</div>
          <button className="icon-btn" aria-label="Dismiss" onClick={() => update(s => { s.notices = s.notices.filter(x => x.id !== n.id); })}><Icon name="x" /></button>
        </div>
      ))}

      {!VIEW_ONLY && <CheckinCard state={state} t={t} />}
      {!VIEW_ONLY && <CheckinOffers state={state} />}

      {alerts.map(a => (
        <div className="card alert-card" key={a.id}>
          <div className="overline">Suggestion</div>
          {a.kind === 'intervals-slipping' ? (
            <>
              <b>Interval speeds have slipped two sessions in a row.</b>
              <div className="muted">Next week's intervals drop by 0.3 km/h. To help you recover, the suggestion is to skip your next Gym B.</div>
            </>
          ) : (
            <>
              <b>Your resting heart rate has been 5 or more beats above normal for three days.</b>
              <div className="muted">The suggestion is two full days off. Accepting moves every remaining session two days later.</div>
            </>
          )}
          <div className="grid2">
            <button className="btn" onClick={() => answerAlert(a.id, false)}>Ignore</button>
            <button className="btn primary fit-h" onClick={() => answerAlert(a.id, true)}>{a.kind === 'intervals-slipping' ? 'Skip Gym B' : 'Take two days off'}</button>
          </div>
        </div>
      ))}

      {pace && !VIEW_ONLY && (
        <div className="card alert-card">
          <div className="overline">Suggestion · easy pace</div>
          <b>{pace.why === 'up' ? `Try your next easy run at ${pace.speed.toFixed(1)} km/h` : `Ease your next easy run back to ${pace.speed.toFixed(1)} km/h`}</b>
          <div className="muted">
            Your last {pace.runs.length === 2 ? 'two' : 'three'} easy runs at {pace.current} km/h averaged {pace.heartRates.join(', ')} bpm.{' '}
            {paceWhy}
            {pace.why === 'up' ? ` The most easy pace can be right now is ${pace.ceiling.toFixed(1)} km/h.` : ''}
          </div>
          <div className="grid2">
            <button className="btn" onClick={() => answerPace(false)}>Keep {pace.current}</button>
            <button className="btn primary fit-h" onClick={() => answerPace(true)}>Use {pace.speed.toFixed(1)}</button>
          </div>
        </div>
      )}

      {review && <ReviewCard review={review} />}
      {debrief && lastRun && <DebriefCard debrief={debrief} compact onOpen={() => onOpen({ slotIdx: lastRun.slotIdx! })} />}

      {travelDays.map(d => <TravelCard key={d} state={state} date={d} />)}
      <HeavyGuardCard state={state} />

      {!VIEW_ONLY && inProgress.length + runsOpen.length > 0 && (
        <>
          <h2>In progress</h2>
          {runsOpen.map(r => (
            <div className="card row" key={r.id}>
              <TypeIcon type={r.type} />
              <div className="grow"><b>{r.title}</b><div className="muted small">{r.segs.filter(x => x.done).length} of {r.segs.length} parts done</div></div>
              <button className="btn primary fit" onClick={() => update(st => { st.activeRunId = r.id; })}>Resume</button>
            </div>
          ))}
          {inProgress.map(s => (
            <div className="card row" key={s.id}>
              <TypeIcon type={s.type} />
              <div className="grow"><b>{NAMES[s.type]}{s.practice ? ' · Practice' : ''}</b><div className="muted small">{state.sets.filter(x => x.sessionId === s.id && !x.rampUp && !x.extra).length} sets logged so far</div></div>
              <button className="btn primary fit" onClick={() => update(st => { st.activeSessionId = s.id; })}>Resume</button>
            </div>
          ))}
        </>
      )}

      {!VIEW_ONLY && <WhereCard state={state} gymId={gym.id} />}

      <h2>Today</h2>
      {todays.length === 0 && (
        <div className="card muted">
          {state.days[t] === 'travel-train' ? 'Travel day. Train before you fly.' : state.days[t] === 'travel-none' ? 'Travel day. No training.' : started ? 'Nothing scheduled today. Enjoy the rest.' : `Nothing scheduled yet. Block ${p.block} starts ${niceDate(p.start, true)}.`}
          {!VIEW_ONLY && state.days[t] === 'travel-none' && (
            <button className="btn slim" style={{ marginTop: 8 }} onClick={() => update(s => {
              delete s.days[t];
              s.schedule = shiftFrom(s.schedule, addDays(t, 1), -1);
            })}>Train today after all</button>
          )}
        </div>
      )}
      {todays.map(s => {
        const running = inProgress.some(o => o.slotIdx === s.idx) || runsOpen.some(o => o.slotIdx === s.idx);
        const sug = garminDay?.readiness != null ? readinessSuggestion(garminDay.readiness, s.type) : null;
        const changes = sug && sug.text !== 'As planned';
        return (
          <div className="card" key={s.idx}>
            <button className="row tapcard bare" onClick={() => onOpen({ slotIdx: s.idx })}>
              <TypeIcon type={s.type} />
              <div className="grow"><b>{NAMES[s.type]}</b><div className="muted small">{blurb(state, s)}</div></div>
              {s.done ? <span className="ok"><Icon name="check" /></span> : <span className="muted"><Icon name="right" /></span>}
            </button>
            {!s.done && changes && <div className="notice"><Icon name="info" size={16} /> Readiness {garminDay!.readiness}: {sug!.text}. You choose when you start.</div>}
            {!VIEW_ONLY && isGym(s.type) && !s.done && !running && <button className="btn primary" onClick={() => startGym(state, s.type, s)}>Start {NAMES[s.type]}</button>}
            {!VIEW_ONLY && !isGym(s.type) && !s.done && !running && p.running && <button className="btn primary" onClick={() => onOpen({ slotIdx: s.idx })}>Open {NAMES[s.type]}</button>}
            {!VIEW_ONLY && !s.done && !running && <button className="btn ghost" onClick={() => setResting(s)}>Take a rest day instead</button>}
          </div>
        );
      })}

      <h2>Trends</h2>
      <div className="tiles">
        {trendTiles(state, t).map(tile => (
          <button className="tile" key={tile.label} onClick={onProgress}>
            <span className="overline">{tile.label}</span>
            <b>{tile.value}</b>
            <span className="muted small">{tile.good && <span className="ok">▲ </span>}{tile.change}</span>
          </button>
        ))}
      </div>

      {!VIEW_ONLY && <button className="card row tapcard" onClick={onStretch}>
        <span className="type stretch"><Icon name="clock" size={20} /></span>
        <div className="grow"><b>Evening mobility</b><div className="muted small">{stretched >= p.stretches.length ? 'Done for today' : stretched === 0 ? `${p.stretches.length} movements` : `${stretched} of ${p.stretches.length} done today`} · {mobilityThisWeek(state, t)} this week, target {mobilityTargetText(state)}</div></div>
        {stretched >= p.stretches.length ? <span className="ok"><Icon name="check" /></span> : <span className="muted"><Icon name="right" /></span>}
      </button>}

      {(weightDue || waistDue) && !VIEW_ONLY && (
        <div className="card">
          <div className="overline">Morning weigh-in</div>
          <div className="muted small">{`${stint ? 'At the gym scale, before eating if you can.' : 'First thing, after the toilet, before food or drink.'} Missed days are fine, and the gym and home scales are kept apart. Daily ups and downs are normal; the app follows the trend.`}{lastWeight ? ` Last entry: ${lastWeight.kg} kg on ${niceDate(lastWeight.date)}.` : ''}</div>
          {weightDue && <input inputMode="decimal" aria-label="Body weight in kg" value={kg} placeholder={lastWeight ? `${lastWeight.kg} kg` : 'kg'} onChange={e => setKg(e.target.value)} />}
          {waistDue && <input inputMode="decimal" aria-label="Waist in cm" value={waist} placeholder={`Waist in cm (Wednesdays, at the belly button, after a normal breath out)${lastWaist ? `, last ${waists[lastWaist]} cm on ${niceDate(lastWaist)}` : ''}`} onChange={e => setWaist(e.target.value)} />}
          {weightDue && state.nutrition.protein[yesterday] === undefined && (
            <input inputMode="numeric" aria-label="Yesterday's protein in grams" value={protein} placeholder="Yesterday's protein in g (optional, from MyFitnessPal)" onChange={e => setProtein(e.target.value)} />
          )}
          <button className="btn primary" disabled={weightDue ? !kgOk || (waist !== '' && !waistOk) : !waistOk} onClick={() => {
            update(s => {
              if (kgOk) s.weights = [...s.weights.filter(w => w.date !== t), { date: t, kg: Math.round(Number(kg) * 10) / 10 }];
              if (weightDue && Number(protein) > 0 && Number(protein) < 600) s.nutrition = { ...s.nutrition, protein: { ...s.nutrition.protein, [yesterday]: Math.round(Number(protein)) } };
              if (waistDue && waistOk) s.nutrition = { ...s.nutrition, waist: { ...(s.nutrition.waist ?? {}), [t]: Math.round(Number(waist) * 10) / 10 } };
            });
            setKg(''); setProtein(''); setWaist('');
          }}>Save</button>
        </div>
      )}

      {started && energy.maintenance && (
        <div className="card">
          <div className="overline">Calories · from your data</div>
          <b>Maintenance about {fmt(energy.maintenance.kcal)} kcal a day{energy.maintenance.source === 'garmin' ? " (Garmin's estimate for now)" : ''}</b>
          <div className="muted small">
            {energy.maintenance.source === 'measured'
              ? `Likely between ${fmt(energy.maintenance.low)} and ${fmt(energy.maintenance.high)}. Worked out from ${energy.maintenance.intakeDays} days of food logging and ${energy.maintenance.weighIns} weigh-ins: you averaged ${fmt(energy.maintenance.avgIntake!)} kcal while your weight trend moved ${energy.maintenance.kgPerWeek! > 0 ? '+' : ''}${energy.maintenance.kgPerWeek} kg a week.${energy.maintenance.garminAvg ? ` Garmin's estimate for the same days was ${fmt(energy.maintenance.garminAvg)}.` : ''}`
              : `Garmin's figure can be 10–20% out for one person. With 14 days of food logging and daily weigh-ins, the app works out your real number from how your weight responds. So far: ${energy.maintenance.intakeDays} full days logged, ${energy.maintenance.weighIns} weigh-ins.`}
          </div>
          {energy.targets && (
            <div className="stats">
              <div><div className="overline">Lose fat</div><b>{fmt(energy.targets.lose)}</b></div>
              <div><div className="overline">Maintain</div><b>{fmt(energy.targets.maintain)}</b></div>
              <div><div className="overline">Build muscle</div><b>{fmt(energy.targets.gain)}</b></div>
            </div>
          )}
          {energy.targets && <div className="muted small">Lose fat is about 0.5% of body weight a week; build muscle is a small surplus, about 0.25% a week. Protein: about {energy.targets.proteinG} g a day (2 g per kg at {energy.weight!.toFixed(1)} kg).</div>}
          {energy.last7.intake !== null && <div className="small">Last 7 days: {fmt(energy.last7.intake)} kcal a day on average ({energy.last7.days} logged){energy.last7.protein !== null ? `, ${energy.last7.protein} g protein (${energy.last7.proteinDays} entered)` : ''}.</div>}
        </div>
      )}

      {started && (
        <>
          <h2>This week</h2>
          <div className="weekstrip">
            {weekSlots.map(s => (
              <button key={s.idx} className={(s.done ? 'done ' : '') + (s.date === t ? 'today' : '')} onClick={() => onOpen({ slotIdx: s.idx })}>
                <span className="muted">{niceDate(s.date).slice(0, 3)}</span>
                <b>{SHORT[s.type]}</b>
              </button>
            ))}
          </div>
        </>
      )}

      <h2>Coming up</h2>
      <div className="card list">
        {upcoming.map(s => (
          <button className="line tapline" key={s.idx} onClick={() => onOpen({ slotIdx: s.idx })}>
            <TypeIcon type={s.type} />
            <div className="grow"><div>{NAMES[s.type]}</div><div className="muted small">{blurb(state, s)}</div></div>
            <span className="muted nowrap small">{niceDate(s.date)}</span>
            <span className="muted"><Icon name="right" size={18} /></span>
          </button>
        ))}
      </div>

      {/* Practice sessions were removed from the app at Brad's request. They remain reachable only by the scripted tests. */}
      {PRACTICE_FOR_TESTS && !started && (
        <>
          <h2>Practice run-through</h2>
          <div className="card">
            <div className="muted small">Try any session before Block {p.block} starts. Practice never counts towards suggestions, speeds or charts.</div>
            <div className="overline">Gym</div>
            <div className="grid2">
              {Object.keys(p.sessions).filter(k => k.startsWith('gym')).map(g => <button className="btn" key={g} onClick={() => startGym(state, g, null)}>{NAMES[g]}</button>)}
            </div>
            {p.running && (
              <>
                <div className="overline">Runs</div>
                <div className="grid2">
                  <button className="btn" onClick={() => startPracticeRun(state, 'easy', 1)}>Easy Run</button>
                  <button className="btn" onClick={() => startPracticeRun(state, 'intervals', 1)}>Intervals</button>
                  <button className="btn" onClick={() => startPracticeRun(state, 'threshold', 1)}>Threshold Run</button>
                  <button className="btn" onClick={() => startPracticeRun(state, 'intervals', 4)}>Time Trial</button>
                </div>
              </>
            )}
            {practiceCount > 0 && <button className="btn ghost" onClick={() => setConfirmWipe(true)}>Delete practice data · {practiceCount} session{practiceCount > 1 ? 's' : ''}</button>}
          </div>
        </>
      )}

      {resting && (
        <Sheet title="Rest day" onClose={() => setResting(null)}>
          <p className="muted">One missed session costs nothing; training through real fatigue costs more. Choose what happens to today's {NAMES[resting.type]}.</p>
          <button className="btn option" onClick={() => { update(s => { const x = s.schedule.find(y => y.idx === resting.idx); if (x) x.skipped = true; }); setResting(null); }}>
            <b>Skip it</b><span className="small muted">Everything else stays where it is. Best when the days ahead are fixed, such as travel.</span></button>
          <button className="btn option" onClick={() => { update(s => { s.schedule = shiftFrom(s.schedule, t, 1); }); setResting(null); }}>
            <b>Move everything back a day</b><span className="small muted">Today's session becomes tomorrow's, and the rest follow.</span></button>
          <button className="btn ghost" onClick={() => setResting(null)}>Cancel</button>
        </Sheet>
      )}

      {confirmWipe && (
        <Sheet title="Delete practice data?" onClose={() => setConfirmWipe(false)}>
          <p className="muted">This removes every practice session and its sets. Your gym equipment answers are kept.</p>
          <button className="btn danger" onClick={() => {
            update(s => {
              const ids = new Set(s.sessions.filter(x => x.practice).map(x => x.id));
              s.sessions = s.sessions.filter(x => !ids.has(x.id));
              s.sets = s.sets.filter(x => !ids.has(x.sessionId));
              s.runs = s.runs.filter(x => !x.practice);
              if (s.activeSessionId && ids.has(s.activeSessionId)) s.activeSessionId = null;
            });
            setConfirmWipe(false);
          }}>Delete practice data</button>
          <button className="btn ghost" onClick={() => setConfirmWipe(false)}>Cancel</button>
        </Sheet>
      )}
    </main>
  );
}

/** Where Brad is training (17 Dec 2026): he says so here, and the app follows (gym, band versions, first week back).
 *  "Travel day" moves every remaining session a day later, today's included. */
function WhereCard({ state, gymId }: { state: AppState; gymId: string }) {
  const t = today();
  const open = state.schedule.filter(s => s.date === t && !s.done && !s.skipped);
  const started = state.sessions.some(s => s.date === t && !s.practice) || state.runs.some(r => r.date === t && !r.practice);
  const canTravelDay = open.length > 0 && !started && state.days[t] !== 'travel-none';
  return (
    <div className="card">
      <div className="field-label">Where are you training?</div>
      <Segmented options={PLACES.map(x => ({ value: x.gym, label: x.label }))} value={gymId}
        onChange={v => v && v !== gymId && update(s => { s.where = { gym: v, from: t }; })} />
      {canTravelDay && (
        <button className="btn slim" style={{ marginTop: 8 }} onClick={() => update(s => {
          s.days[t] = 'travel-none';
          s.schedule = shiftFrom(s.schedule, t, 1);
        })}>Travel day: no training today</button>
      )}
      <div className="small muted">Travel switches every session to its band and tube version. Back at a gym, the first session of each day starts 10% under your last weights.</div>
    </div>
  );
}

/** How a place reads on a session card. */
const placeName = (g: { id: string; name: string }) => (g.id === 'travel' ? 'Band and tube version' : `${PLACES.find(x => x.gym === g.id)?.label ?? g.name} gym`);
