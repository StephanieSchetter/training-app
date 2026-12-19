// On-screen checks for the physio program update of 8 Oct 2026: session order, the graded deadlift
// return, the morning-check hold, the back extension and lateral bend progressions, and the
// back-flare week. Each check starts from a fresh copy of the app on a pretend date.
// Usage: node tools/physio-test.mjs <output-folder>   (dev server running)
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'shots';
mkdirSync(out, { recursive: true });
const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const wait = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + String(detail).replace(/\s+/g, ' ').slice(0, 170) : ''}`); };

// Runs inside the page. Adds finished sessions with sets and, optionally, a morning check.
// spec: [{ id, type, date, week, daysAgo, sets: [[exId, setNo, weight, reps, extra]], check: { knee, back } }]
const seed = spec => window.__dev.update(s => {
  for (const x of spec) {
    const at = Date.now() - x.daysAgo * 86400000;
    const slot = s.schedule.find(z => z.type === x.type && z.week === x.week);
    if (slot) slot.done = true;
    s.sessions.push({ id: x.id, slotIdx: slot ? slot.idx : null, type: x.type, date: x.date, gymId: x.gym ?? 'fifo', week: x.week, swaps: {}, warmup: [], startedAt: at, finishedAt: at + 3600000 });
    x.sets.forEach(([exId, setNo, weight, reps, extra], i) => s.sets.push({ id: `${x.id}-${i}`, sessionId: x.id, exId, plannedExId: exId, setNo, weight, reps, rir: 3, suggestedWeight: null, suggestedReps: reps, ts: at, ...(extra ?? {}) }));
    if (x.check) s.checkins.push({ id: x.id, sessionId: x.id, date: x.date, knee: x.check.knee ?? 'ok', back: x.check.back ?? 'ok' });
  }
});

async function fresh(date, spec, extra) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 384, height: 824, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', e => console.log('PAGE ERROR', e.message));
  const url = `http://localhost:5173/?local&nocatchup&today=${date}`;
  await page.goto(url, { waitUntil: 'networkidle0' }); await wait(200);
  // These checks test the physio rules themselves, so weights agreed at Brad's own reviews are left out.
  await page.evaluate(() => window.__dev.update(s => { s.program.coachWeights = []; })); await wait(100);
  if (spec) { await page.evaluate(seed, spec); await wait(300); }
  if (extra) { await page.evaluate(extra); await wait(300); }
  if (spec || extra) { await wait(400); await page.goto(url, { waitUntil: 'networkidle0' }); await wait(300); }
  const text = () => page.evaluate(() => document.body.innerText.replace(/\n?▶ How to do it \(YouTube\)/g, ""));
  const click = async (label, nth = 0) => {
    const ok = await page.evaluate((label, nth) => { const b = [...document.querySelectorAll('button')].filter(b => b.textContent.trim().startsWith(label) || b.getAttribute('aria-label') === label)[nth]; if (!b) return false; b.click(); return true; }, label, nth);
    if (!ok) throw new Error(`No button "${label}" on: ${(await text()).slice(0, 400)}`);
    await wait(160);
  };
  const day = async num => { await page.evaluate(num => [...document.querySelectorAll('.cal-day:not(.out)')].find(b => b.querySelector('.cal-num').textContent === String(num)).click(), num); await wait(150); };
  // Opens the preview of the session on a given day of the visible month and returns its "plan" text.
  const plan = async (num, name) => { await click('Calendar'); await day(num); await click(name); const t = await text(); await click('Back'); await click('Today'); return (t.split('THE PLAN')[1] ?? t).replace(/\nWarm-up sets: [^\n]*/g, ''); };
  const shot = name => wait(250).then(() => page.screenshot({ path: join(out, `physio-${name}.png`) }));
  return { page, text, click, day, plan, shot, close: () => ctx.close() };
}

const dl = (w, reps = [8, 8, 8]) => reps.map((r, i) => ['deadlift', i + 1, w, r]);
const wk1C = (check, sets = dl(60)) => ({ id: 'c1', type: 'gymC', date: '2026-10-15', week: 1, daysAgo: 8, sets, check });

// 2. Thursday order, primer as a warm-up, deadlift 3 x 8 at RIR 4+, no suitcase carry
{
  const a = await fresh('2026-10-15');
  await a.click('Start Gym C');
  const t = (await a.text()).split("TODAY'S EXERCISES")[1];
  const order = ['45° Back Extension (Primer)', 'Conventional Deadlift', 'Flat Dumbbell Bench Press', 'Pull-Up (Strict)', 'Lat Pulldown', 'Single-Leg Box-To-Stand', 'Seated'];
  check('Thursday: primer first, then the six lifts in order, no suitcase carry', order.every((n, i) => i === 0 || t.indexOf(order[i - 1]) < t.indexOf(n)) && t.indexOf(order[0]) >= 0 && !t.includes('Suitcase'), t);
  check('Thursday: primer is 2 × 10 and marked as a warm-up', /Warm-up\s*45° Back Extension \(Primer\)\s*2 × 10/.test(t));
  check('Thursday weeks 1–2: deadlift is 3 × 8 at RIR 4+', /Conventional Deadlift\s*3 × 8 · RIR 4\+/.test(t));
  await a.shot('thursday');
  await a.click('Start warm-up'); await a.click('Start lifting');
  for (let i = 0; i < 2; i++) await a.click('Done');
  await a.click('Finish');
  check('Thursday: the primer is not counted in the session totals', /EXERCISES\s*0 of 6/.test(await a.text()) && /SETS\s*0/.test(await a.text()), (await a.text()).slice(0, 120));
  await a.close();
}

// Deadlift week 2: goes up only after an OK morning check
{
  const none = await fresh('2026-10-16', [wk1C(undefined)]);
  const t0 = await none.plan(22, 'Gym C');
  check('Deadlift week 2, no morning check answered: held at 60 kg', /Conventional Deadlift[\s\S]{0,90}60 kg/.test(t0) && t0.includes('Held: no morning check-in'), t0.slice(0, 200));
  await none.close();
  const ok = await fresh('2026-10-16', [wk1C({})]);
  const t1 = await ok.plan(22, 'Gym C');
  check('Deadlift week 2, check OK and all 3 × 8 done: +5 kg to 65', /Conventional Deadlift\s*3 × 8 · RIR 4\+\s*65 kg/.test(t1), t1.slice(0, 200));
  await ok.close();
  const worse = await fresh('2026-10-16', [wk1C({ knee: 'worse' })]);
  const t2 = await worse.plan(22, 'Gym C');
  check('Deadlift week 2, knee worse next morning: held at 60 kg', /Conventional Deadlift[\s\S]{0,90}60 kg/.test(t2) && t2.includes('Held: knee or back was worse'), t2.slice(0, 200));
  await worse.close();
  const short = await fresh('2026-10-16', [wk1C({}, dl(60, [8, 8, 6]))]);
  check('Deadlift week 2, a set short of 8: same weight', /Conventional Deadlift\s*3 × 8 · RIR 4\+\s*60 kg/.test(await short.plan(22, 'Gym C')));
  await short.close();
}

// Deadlift week 3: first reverse-pyramid week, RIR 3; week 5 back to the normal RIR
{
  const two = [wk1C({}), { id: 'c2', type: 'gymC', date: '2026-10-22', week: 2, daysAgo: 2, sets: dl(65), check: {} }];
  const a = await fresh('2026-10-23', two);
  const t = await a.plan(29, 'Gym C');
  check('Deadlift week 3: 6/8/10 reverse pyramid at RIR 3, top set 70 kg (65 + 5)', /Conventional Deadlift\s*3 sets · 6 \/ 8 \/ 10 · RIR 3\s*70 kg/.test(t), t.slice(0, 220));
  await a.close();
  const b = await fresh('2026-10-23', [wk1C({}), { id: 'c2', type: 'gymC', date: '2026-10-22', week: 2, daysAgo: 2, sets: dl(65, [8, 7, 8]), check: {} }]);
  check('Deadlift week 3 when week 2 was not all 3 × 8: top set stays 65 kg', /Conventional Deadlift\s*3 sets · 6 \/ 8 \/ 10 · RIR 3\s*65 kg/.test(await b.plan(29, 'Gym C')));
  await b.close();
}

// Deadlift starts at 70 kg, and a manual bump in week 2 carries through to week 3
{
  const a = await fresh('2026-10-15');
  await a.click('Start Gym C');
  const t = (await a.text()).split("TODAY'S EXERCISES")[1];
  check('Deadlift week 1 is pre-filled at 70 kg', /Conventional Deadlift\s*3 × 8 · RIR 4\+\s*70 kg/.test(t), t.slice(0, 160));
  await a.close();
  const wk2 = await fresh('2026-10-16', [wk1C({}, dl(70))]);
  check('After 70 kg × 8 × 3 with the check OK, week 2 suggests 75 kg', /Conventional Deadlift\s*3 × 8 · RIR 4\+\s*75 kg/.test(await wk2.plan(22, 'Gym C')));
  await wk2.close();
  const bumped = await fresh('2026-10-23', [wk1C({}, dl(70)), { id: 'c2', type: 'gymC', date: '2026-10-22', week: 2, daysAgo: 2, sets: dl(80).map(s => [...s, { suggestedWeight: 75 }]), check: {} }]);
  const t3 = await bumped.plan(29, 'Gym C');
  check('Manual bump to 80 kg in week 2 (suggestion was 75): week 3 builds from 80 -> top set 85 kg', /Conventional Deadlift\s*3 sets · 6 \/ 8 \/ 10 · RIR 3\s*85 kg/.test(t3), t3.slice(0, 200));
  check('The logged sets keep both the suggested and the actual weight', (await bumped.page.evaluate(() => window.__dev.getState().sets.filter(s => s.sessionId === 'c2').map(s => `${s.suggestedWeight}/${s.weight}`).join())) === '75/80,75/80,75/80');
  await bumped.close();
  // and on the set screen itself: change the pre-filled weight, log it, and the next set follows it
  const live = await fresh('2026-10-22', [wk1C({}, dl(70))], () => window.__dev.update(s => { s.profiles.find(p => p.id === 'fifo').smallestPlate = 2.5; }));
  await live.click('Start Gym C'); await live.click('Start warm-up'); await live.click('Start lifting');
  await live.click('Done'); await live.click('Done'); await live.click('Skip'); await live.click('Next exercise');
  await live.click('Skip warm-up sets');   // warm-up sets come first since 15 Oct
  const before = await live.page.evaluate(() => document.querySelector('.stepper input')?.value);
  await live.click('More Weight');
  await live.click('Done'); await live.click('Skip');
  const logged = await live.page.evaluate(() => window.__dev.getState().sets.filter(s => s.exId === 'deadlift' && s.sessionId !== 'c1').map(s => `${s.suggestedWeight}/${s.weight}`).join());
  const next = await live.page.evaluate(() => document.querySelector('.stepper input')?.value);
  check('On the set screen: suggestion 75, bumped to 80 with one tap, logged as 80, next set pre-fills 80', before === '75' && logged === '75/80' && next === '80', `${before} | ${logged} | ${next}`);
  await live.close();
}

// 3 and 4. Friday and Sunday order and pairs
{
  const a = await fresh('2026-10-16');
  await a.click('Start Gym A');
  const t = (await a.text()).split("TODAY'S EXERCISES")[1];
  const order = ['Kettlebell Swing', 'Incline Barbell Press', 'Barbell Hip Thrust', '45° Back Extension', '45° Lateral Bend', 'Dumbbell Lateral Raise', 'Overhead Cable Triceps', 'Pallof Press'];
  // No pairs since 30 Oct 2026 (busy gyms): one exercise at a time.
  check('Friday: order, one exercise at a time (no A1/A2 pairs)', !/[AB][12]45°|[AB][12]Dumbbell/.test(t) && order.every((n, i) => i === 0 || t.indexOf(order[i - 1]) < t.indexOf(n, t.indexOf(order[i - 1]))), t);
  check('Friday: lateral bend starts at stage 1, hands by sides, 3 × 10–12 each side', /45° Lateral Bend · Stage 1: Hands by sides\s*3 × 10–12 each side/.test(t));
  await a.shot('friday');
  await a.close();
  const d = await fresh('2026-10-18');
  await d.click('Start Gym D');
  const s = (await d.text()).split("TODAY'S EXERCISES")[1];
  const od = ['Single-Leg Romanian Deadlift', 'Dips', 'Lying Leg Curl',   // at FIFO Nordics swap to a lying leg curl (18 Oct)
    'Face Pull', 'Hammer Curl', 'Single-Leg Calf Raise', '45° Back Extension', '45° Lateral Bend'];
  check('Sunday: order (no pairs); no side plank in the gym (it moved to the evening stretches, 5 Nov 2026)', od.every((n, i) => i === 0 || s.indexOf(od[i - 1]) < s.indexOf(n, s.indexOf(od[i - 1]))) && !/side plank/i.test(s), s);
  await d.close();
}

// 5. Back extension: bodyweight until 3 × 12 with RIR 3 or 4+ on every set, then 2.5 kg steps; carries Fri -> Sun
{
  const be = (rirs, weight = null, reps = 12) => rirs.map((rir, i) => ['back_ext_45', i + 1, weight, reps, { rir }]);
  const fri = sets => [{ id: 'a1', type: 'gymA', date: '2026-10-16', week: 1, daysAgo: 2, sets }];
  const easy = await fresh('2026-10-17', fri(be([3, 4, 3])));
  check('Back extension: 3 × 12 all at RIR 3 or 4+ on Friday -> 2.5 kg on Sunday', /45° Back Extension \(weighted\)\s*3 × 10–12\s*2\.5 kg/.test(await easy.plan(18, 'Gym D')), (await easy.plan(18, 'Gym D')).slice(-160));
  await easy.close();
  const hard = await fresh('2026-10-17', fri(be([3, 3, 2])));
  check('Back extension: one set at RIR 2 -> stays bodyweight (aiming 12 again, 9 Nov 2026)', /45° Back Extension\s*3 × 12\s*Bodyweight/.test(await hard.plan(18, 'Gym D')));
  await hard.close();
  const up = await fresh('2026-10-17', fri(be([2, 2, 2], 2.5)));
  check('Back extension weighted: all sets at 12 -> +2.5 kg to 5', /45° Back Extension \(weighted\)\s*3 × 10–12\s*5 kg/.test(await up.plan(18, 'Gym D')));
  await up.close();
}

// 5b. Side plank with hip dips (Dan, 27 Oct 2026): 2 sets per side, then 3, then the top-leg lift; hold time logged.
// Since 5 Nov 2026 it is done at the end of the evening stretches, carrying on from the gym history.
{
  const sp = (sets, reps, level, controlled = true, holdSec = 30) => Array.from({ length: sets }, (_, i) => i + 1).flatMap(n => ['L', 'R'].map(side => ['side_plank', n, null, typeof reps === 'function' ? reps(n, side) : reps, { side, controlled, level, holdSec }]));
  const fri = sets => [{ id: 'a1', type: 'gymA', date: '2026-10-16', week: 1, daysAgo: 2, sets }];
  const mob = async x => { await x.click('Evening mobility'); return x.text(); };
  const start = await fresh('2026-10-17');
  const t0 = await mob(start);
  check('Side plank: at the end of the evening stretches, stage 1 = 2 sets of 10–15 dips plus a hold, each side', /Side Plank with Hip Dips · Stage 1: Hip dips, 2 sets\s*2 × 10–15 dips \+ hold, each side/i.test(t0) && /THEN: SIDE PLANK/i.test(t0), t0.slice(t0.search(/THEN: SIDE PLANK/i), t0.search(/THEN: SIDE PLANK/i) + 300));
  await start.close();
  const two = await fresh('2026-10-17', fri(sp(2, 15, 1)));
  check('Side plank: 15 on both sets, both sides, controlled (in the gym) -> stage 2, 3 sets', /Stage 2: Hip dips, 3 sets\s*3 × 10–15/i.test(await mob(two)));
  await two.close();
  const short = await fresh('2026-10-17', fri(sp(2, (n, side) => (n === 2 && side === 'L' ? 13 : 15), 1)));
  check('Side plank: one side of one set at 13 -> stays at stage 1', /Stage 1: Hip dips, 2 sets/i.test(await mob(short)));
  await short.close();
  const three = await fresh('2026-10-17', fri(sp(3, 15, 2)));
  check('Side plank: 3 × 15 at stage 2 -> stage 3, the top-leg lift', /Stage 3: Hip dips with top-leg lift\s*3 × 10–15/i.test(await mob(three)));
  await three.close();
  // Logging: at the 45 s top the dips go up; below it the hold builds with the same dips (3 Nov 2026)
  const log = await fresh('2026-10-18', fri(sp(2, 12, 1, true, 45)));
  const st = await mob(log);
  check('Side plank aim: every set held 45 s with 12 dips last time -> 13 dips, hold 45 s', st.includes('Aim today: 13 dips, then hold 45 s') && st.includes('so one more dip'), st.slice(-900));
  await log.click('Controlled'); await log.click('Log left side');
  const after = await log.text();
  const saved = await log.page.evaluate(() => { const s = window.__dev.getState(); const m = s.sessions.filter(x => x.type === 'mobility'); return m.length + ':' + s.sets.filter(x => x.exId === 'side_plank' && x.sessionId === m[0]?.id).map(x => `${x.side}${x.setNo}:${x.reps}+${x.holdSec}s L${x.level}${x.controlled ? ' c' : ''}`).join(); });
  check('Side plank: the set is saved under one mobility session, then the right side is next', saved === '1:L1:13+45s L1 c' && /Set 1 of 2 · Right side/i.test(after), saved);
  await log.click('Back'); await log.click('Calendar');
  const cal = await log.text();
  check('Side plank: the mobility session is not shown as an extra session on the calendar', !/Evening mobility/i.test(cal.split('FIFO STINTS')[0].split('SHIFT')[1] ?? ''), cal.slice(-400));
  await log.close();
  const hold = await fresh('2026-10-18', fri(sp(2, 12, 1)));
  const ht = await mob(hold);
  check('Side plank aim: last time 12 dips + 30 s -> same 12 dips, hold 35 s', ht.includes('Aim today: 12 dips, then hold 35 s') && ht.includes('same dips until every set and side holds 45 s'), ht.slice(-900));
  await hold.close();
  // Brad, 5 Nov 2026: the dips wait until every set and side held 45 s
  const mixed = await fresh('2026-10-18', fri(sp(2, 12, 1, true, 45).map(r => (r[1] === 2 ? [r[0], r[1], r[2], r[3], { ...r[4], holdSec: 30 }] : r))));
  const mt = await mob(mixed);
  check('Side plank aim: set 1 held 45 s but set 2 only 30 s -> set 1 stays at 12 dips + 45 s', mt.includes('Aim today: 12 dips, then hold 45 s'), mt.slice(-900));
  await mixed.close();
  // Stage 2 only adds a set: sets 1–2 carry on at 15 + 45 s, the new third set starts at 10 dips + 30 s
  const st2 = await fresh('2026-10-18', fri(sp(2, 15, 1, true, 45)));
  const s2 = await mob(st2);
  check('Side plank stage 2: set 1 carries on at 15 dips + 45 s', /Stage 2/i.test(s2) && s2.includes('Aim today: 15 dips, then hold 45 s'), s2.slice(-900));
  for (let i = 0; i < 2; i++) { await st2.click('Log left side'); await st2.click('Log right side'); }
  const s3 = await st2.text();
  check('Side plank stage 2: the new third set starts at 10 dips + 30 s', /Set 3 of 3 · Left side/i.test(s3) && s3.includes('Aim today: 10 dips, then hold 30 s') && s3.includes('a new set'), s3.slice(-900));
  await st2.close();
}

// 5. Lateral bend: up a stage only at 12 on every set, both sides, all controlled
{
  const lb = (reps, controlled = true, level = 1) => [1, 2, 3].flatMap(n => ['L', 'R'].map(side => ['lateral_bend_45', n, null, typeof reps === 'function' ? reps(n, side) : reps, { side, controlled, level }]));
  const fri = sets => [{ id: 'a1', type: 'gymA', date: '2026-10-16', week: 1, daysAgo: 2, sets }];
  const full = await fresh('2026-10-17', fri(lb(12)));
  check('Lateral bend: 12 on every set, both sides, controlled -> stage 2, hands crossed over chest', (await full.plan(18, 'Gym D')).includes('Stage 2: Hands crossed over chest'));
  await full.close();
  const eleven = await fresh('2026-10-17', fri(lb((n, side) => (n === 3 && side === 'R' ? 11 : 12))));
  check('Lateral bend: one side of one set at 11 -> stays at stage 1', (await eleven.plan(18, 'Gym D')).includes('Stage 1: Hands by sides'));
  await eleven.close();
  const loose = await fresh('2026-10-17', fri(lb(12, false)));
  check('Lateral bend: 12s but not ticked controlled -> stays at stage 1', (await loose.plan(18, 'Gym D')).includes('Stage 1: Hands by sides'));
  await loose.close();
  // 9 Nov 2026: one more rep per set at the same stage; after stage 3 at 12 everywhere, a weight hugged to the chest
  const elevenL = await fresh('2026-10-17', fri(lb((n, side) => (n === 3 && side === 'R' ? 10 : 11))));
  const el = await elevenL.plan(18, 'Gym D');
  check('Lateral bend: 11, 11, 10 last time -> aims 12 / 12 / 11 at the same stage', /Stage 1: Hands by sides\s*3 sets · 12 \/ 12 \/ 11/.test(el), el.slice(-400));
  await elevenL.close();
  const top = await fresh('2026-10-17', fri(lb(12, true, 3)));
  const tp = await top.plan(18, 'Gym D');
  check('Lateral bend: stage 3 at 12 everywhere -> weighted, 5 kg hugged to the chest', /Lateral Bend \(weighted, hug the weight to your chest\)\s*3 × 10–12 each side\s*5 kg/i.test(tp), tp.slice(-400));
  await top.close();
  const wtd = await fresh('2026-10-17', fri([1, 2, 3].flatMap(n => ['L', 'R'].map(side => ['lateral_bend_45', n, 5, n === 1 ? 12 : 11, { side, controlled: true, level: 3 }]))));
  const wt = await wtd.plan(18, 'Gym D');
  check('Weighted lateral bend: 12, 11, 11 at 5 kg -> same 5 kg, aims 12 / 12 / 12', /hug the weight to your chest\)\s*3 × 12 each side\s*5 kg/i.test(wt), wt.slice(-400));
  await wtd.close();
  // 4. Back-flare week: lateral bend drops one stage, back extension holds the last load that didn't aggravate
  const flare = await fresh('2026-10-17', fri([...lb(12), ...[1, 2, 3].map(n => ['back_ext_45', n, 5, 12, { rir: 1 }])]),
    () => window.__dev.update(s => { s.tempSwaps.push({ id: 'f', kind: 'back-flare', week: 1, createdAt: Date.now() }); }));
  const f = await flare.plan(18, 'Gym D');
  check('Back-flare week: lateral bend shows one stage easier (stage 1 instead of 2)', f.includes('Stage 1: Hands by sides'), f.slice(-260));
  check('Back-flare week: back extension held at the last load (5 kg), not increased', /45° Back Extension \(weighted\)\s*3 × 10–12\s*5 kg/.test(f));
  const thu = await flare.plan(22, 'Gym C');
  check('The week after a flare: lateral bend is back at stage 2', (await flare.plan(25, 'Gym D')).includes('Stage 2: Hands crossed over chest'));
  check('The week after a flare: deadlift is back in the plan', thu.includes('Conventional Deadlift') && !thu.includes('Swapped from Conventional'), thu.slice(0, 200));
  await flare.close();
}

// 4. Back-flare week on Thursday: deadlift becomes 3 sets of back extension on top of the primer
{
  const a = await fresh('2026-10-15', null, () => window.__dev.update(s => { s.tempSwaps.push({ id: 'f', kind: 'back-flare', week: 1, createdAt: Date.now() }); }));
  await a.click('Start Gym C');
  const t = (await a.text()).split("TODAY'S EXERCISES")[1];
  check('Back-flare Thursday: primer stays, deadlift is replaced by 3 sets of back extension', /45° Back Extension \(Primer\)\s*2 × 10[\s\S]*?45° Back Extension\s*3 × 10–12/.test(t) && !t.includes('Conventional Deadlift'), t.slice(0, 220));
  await a.close();
}

// 6. Morning check: OK / Worse; "worse" holds that session's main lifts and is flagged on Progress
{
  const sets = [...dl(60), ['db_bench', 1, 30, 8], ['db_bench', 2, 26, 10], ['db_bench', 3, 24, 12]];
  const ok = await fresh('2026-10-16', [{ id: 'c1', type: 'gymC', date: '2026-10-15', week: 1, daysAgo: 1, sets }]);
  const card = await ok.text();
  check('Morning check-in offers Normal / Stiff / Worse for knee and back', /MORNING CHECK-IN · AFTER GYM C/i.test(card) && /Knee\s*Normal\s*Stiff\s*Worse\s*Back\s*Normal\s*Stiff\s*Worse/i.test(card) && !/Better|Same/.test(card.split(/MORNING CHECK-IN/i)[1].slice(0, 200)));
  await ok.shot('checkin');
  await ok.click('Save check-in');
  check('Check OK: bench hit the top of its range, so next week goes up a step (30 -> 32 kg at FIFO)', /Flat Dumbbell Bench Press\s*3 sets · 6 \/ 8 \/ 10\s*32 kg/.test(await ok.plan(22, 'Gym C')));
  await ok.close();
  const bad = await fresh('2026-10-16', [{ id: 'c1', type: 'gymC', date: '2026-10-15', week: 1, daysAgo: 1, sets }]);
  await bad.click('Worse', 0); await bad.click('Save check-in');
  for (const b of ['No thanks', 'No thanks']) { try { await bad.click(b); } catch { /* fewer offers than expected is fine */ } }
  const p2 = await bad.plan(22, 'Gym C');
  check('Check "knee worse": bench is held at 30 kg next week even though it earned an increase', /Flat Dumbbell Bench Press[\s\S]{0,80}30 kg/.test(p2) && p2.includes('Held: knee or back was worse'), p2.slice(0, 320));
  await bad.click('Progress'); await bad.click('Flat Dumbbell Bench Press');
  check('Progress flags the held lift', (await bad.text()).includes('Weight held: knee or back was worse'));
  await bad.shot('held');
  await bad.close();
}

await browser.close();
console.log(results.every(Boolean) ? `\nAll ${results.length} physio checks passed` : `\n${results.filter(x => !x).length} of ${results.length} physio checks FAILED`);
process.exit(results.every(Boolean) ? 0 : 1);
