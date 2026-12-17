// Server tests for code.gs. Run:  node --test tests/        (Node 18+; nothing to install)
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackend } = require('./gas-harness.js');

const NOW = '2026-12-08T04:00:00Z';   // 12:00 in Manila, 2026-12-08

function fresh() {
  const b = createBackend({ now: NOW });
  b.call('setup');
  return b;
}
const person = (n, extra) => Object.assign({
  firstName: 'Test', lastName: 'User' + n, birthdate: '2000-01-15', gender: 'Female',
  email: 'user' + n + '@example.com', contact: '0917000' + String(n).padStart(4, '0'), username: 'tester' + n,
  password: 'password' + n + '!', password2: 'password' + n + '!', terms: true
}, extra || {});

function signup(b, n, extra) {
  n = n || 1;
  const reg = b.call('publicRegister', person(n, extra));
  assert.equal(reg.ok, true, reg.error);
  const s = b.call('signIn', 'tester' + n, 'password' + n + '!');
  assert.equal(s.ok, true, s.error);
  return s.token;
}
const api = (b, t, fn, args) => b.call('api', t, fn, args || {});
const ok = (r) => { assert.equal(r.ok, true, r.error); return r.data; };
const bad = (r, text) => { assert.equal(r.ok, false, 'expected a failure'); if (text) assert.match(r.error, text); return r; };

/* ---------------- setup and data layer ---------------- */
test('setup creates every sheet and the food list, and is safe to run twice', () => {
  const b = fresh();
  b.call('setup');
  const names = b.sheetNames();
  ['Users', 'WeightLog', 'Activities', 'Foods', 'Diet', 'Sleep', 'Goals', 'GoalUpdates', 'PlanProgress', 'Reports', 'ActivityLog', 'Settings']
    .forEach(n => assert.ok(names.includes(n), n));
  assert.ok(!names.includes('Sheet1'), 'the empty default sheet is removed');
  assert.equal(b.sheetObjects('Foods').length, 20);
});

test('dates and phone numbers are stored as plain text and survive a cache eviction', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'addActivity', { type: 'Walking', durationMin: 30, intensity: 'Light', steps: '', date: '2026-12-08', notes: '' }));
  const raw = b.sheetObjects('Activities')[0];
  assert.equal(typeof raw.Date, 'string');
  assert.equal(raw.Date, '2026-12-08');
  assert.equal(b.sheetObjects('Users')[0].Contact, '09170000001');   // leading zero kept
  b.evictRows();
  assert.equal(ok(api(b, t, 'activities'))[0].date, '2026-12-08');
  assert.equal(b.sheetObjects('Users')[0].Contact, '09170000001');
});

test('text that looks like a spreadsheet formula is stored safely and shown unchanged', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 7, quality: 'Good', notes: '=HYPERLINK("http://evil","x")' }));
  assert.match(b.sheetObjects('Sleep')[0].Notes, /^'=HYPERLINK/);
  assert.equal(ok(api(b, t, 'sleep'))[0].notes, '=HYPERLINK("http://evil","x")');
});

/* ---------------- registration ---------------- */
test('registration accepts a valid person and rejects bad input', () => {
  const b = fresh();
  bad(b.call('publicRegister', person(1, { birthdate: '2015-01-01' })), /at least 18/);
  bad(b.call('publicRegister', person(1, { birthdate: '2099-01-01' })), /valid birthdate/);
  bad(b.call('publicRegister', person(1, { birthdate: '2000-02-31' })), /valid birthdate/);
  bad(b.call('publicRegister', person(1, { email: 'nope' })), /valid email/);
  bad(b.call('publicRegister', person(1, { contact: '12345' })), /11 digits/);
  bad(b.call('publicRegister', person(1, { username: 'a' })), /Username needs/);
  bad(b.call('publicRegister', person(1, { username: 'bad name!' })), /Username needs/);
  bad(b.call('publicRegister', person(1, { password: 'short', password2: 'short' })), /at least 8/);
  bad(b.call('publicRegister', person(1, { password2: 'different123' })), /do not match/);
  bad(b.call('publicRegister', person(1, { terms: false })), /Terms/);
  bad(b.call('publicRegister', person(1, { gender: 'Robot' })), /gender/);
  assert.equal(b.sheetObjects('Users').length, 0, 'nothing was saved by the failed attempts');
  assert.equal(b.call('publicRegister', person(1)).ok, true);
});

test('registration blocks duplicate usernames (any case) and emails', () => {
  const b = fresh();
  signup(b, 1);
  bad(b.call('publicRegister', person(2, { username: 'TESTER1' })), /taken/);
  bad(b.call('publicRegister', person(2, { email: 'USER1@example.com' })), /already registered/);
});

test('the registration limit per hour and the account limit protect the sheet', () => {
  const b = fresh();
  for (let i = 0; i < 20; i++) assert.equal(b.call('publicRegister', person(String(i).padStart(2, '0'))).ok, true);
  bad(b.call('publicRegister', person(99)), /Too many sign-ups/);
  b.advanceSeconds(3700);
  assert.equal(b.call('publicRegister', person(99)).ok, true);
});

test('registration closes at the account limit', () => {
  const small = createBackend({ now: NOW, patch: s => s.replace('const MAX_USERS = 300', 'const MAX_USERS = 2') });
  small.call('setup');
  assert.equal(small.call('publicBoot').open, true);
  signup(small, 1); signup(small, 2);
  assert.equal(small.call('publicBoot').open, false);
  bad(small.call('publicRegister', person(3)), /account limit/);
  assert.equal(small.call('signIn', 'tester1', 'password1!').ok, true, 'existing users can still sign in');
});

test('the password is stored only as a salted hash', () => {
  const b = fresh();
  signup(b, 1);
  const u = b.sheetObjects('Users')[0];
  assert.notEqual(u.Hash, 'password1!');
  assert.ok(!JSON.stringify(b.sheetObjects('Users')).includes('password1!'));
  signup(b, 2);
  const [u1, u2] = b.sheetObjects('Users');
  assert.notEqual(u1.Salt, u2.Salt);
});

/* ---------------- sign-in ---------------- */
test('five wrong passwords lock the username, even for the right password, then it unlocks', () => {
  const b = fresh();
  signup(b, 1);
  let r;
  for (let i = 1; i <= 4; i++) { r = b.call('signIn', 'tester1', 'wrong'); assert.match(r.error, /Wrong username or password/); }
  assert.match(r.error, /1 attempt left/);
  r = b.call('signIn', 'tester1', 'wrong');
  assert.equal(r.locked, true);
  assert.equal(b.call('signIn', 'tester1', 'password1!').locked, true, 'correct password is refused while locked');
  b.advanceSeconds(181);
  assert.equal(b.call('signIn', 'tester1', 'password1!').ok, true);
});

test('an unknown username gets the same answer as a wrong password', () => {
  const b = fresh();
  signup(b, 1);
  const a = b.call('signIn', 'nobody', 'x');
  const c = b.call('signIn', 'tester1', 'x');
  assert.equal(a.error.replace(/\d+ attempts?/, 'N'), c.error.replace(/\d+ attempts?/, 'N'));
});

test('tokens: bad, expired and signed-out tokens are refused; unknown actions are refused', () => {
  const b = fresh();
  const t = signup(b, 1);
  assert.equal(api(b, 'nonsense', 'me').auth, true);
  assert.equal(api(b, '', 'me').auth, true);
  bad(api(b, t, 'doesNotExist'), /Unknown action/);
  bad(api(b, t, '__proto__'), /Unknown action/);
  bad(api(b, t, 'constructor'), /Unknown action/);
  bad(api(b, t, 'hasOwnProperty'), /Unknown action/);
  assert.equal(ok(api(b, t, 'me')).username, 'tester1');
  b.advanceSeconds(21601);
  assert.equal(api(b, t, 'me').auth, true, 'sessions end after 6 hours');
  const t2 = b.call('signIn', 'tester1', 'password1!').token;
  ok(api(b, t2, 'logout'));
  assert.equal(api(b, t2, 'me').auth, true);
});

test('the account details sent to the page never include the hash or salt', () => {
  const b = fresh();
  const t = signup(b, 1);
  const s = JSON.stringify([ok(api(b, t, 'me')), b.call('signIn', 'tester1', 'password1!')]);
  assert.ok(!/Hash|Salt|passwordHash/i.test(s));
});

test('changing the password signs out other devices but not this one, and needs the current password', () => {
  const b = fresh();
  const phone = signup(b, 1);
  const laptop = b.call('signIn', 'tester1', 'password1!').token;
  bad(api(b, phone, 'updateAccount', { username: 'tester1', current: 'wrong', password: 'newpassword1', again: 'newpassword1' }), /not correct/);
  bad(api(b, phone, 'updateAccount', { username: 'tester1', current: 'password1!', password: 'short', again: 'short' }), /at least 8/);
  bad(api(b, phone, 'updateAccount', { username: 'tester1', current: 'password1!', password: 'newpassword1', again: 'other' }), /do not match/);
  bad(api(b, phone, 'updateAccount', { username: 'tester1', current: 'password1!' }), /nothing to change/);
  ok(api(b, phone, 'updateAccount', { username: 'tester1', current: 'password1!', password: 'newpassword1', again: 'newpassword1' }));
  assert.equal(ok(api(b, phone, 'me')).username, 'tester1', 'this device stays signed in');
  assert.equal(api(b, laptop, 'me').auth, true, 'the other device is signed out');
  assert.equal(b.call('signIn', 'tester1', 'password1!').ok, false);
  assert.equal(b.call('signIn', 'tester1', 'newpassword1').ok, true);
});

test('the current-password check locks after five wrong answers', () => {
  const b = fresh();
  const t = signup(b, 1);
  for (let i = 0; i < 5; i++) bad(api(b, t, 'updateAccount', { username: 'tester1', current: 'x', password: 'newpassword1', again: 'newpassword1' }), /not correct/);
  bad(api(b, t, 'updateAccount', { username: 'tester1', current: 'password1!', password: 'newpassword1', again: 'newpassword1' }), /Too many wrong attempts/);
});

test('a username change is checked for format and for duplicates', () => {
  const b = fresh();
  const t1 = signup(b, 1); signup(b, 2);
  bad(api(b, t1, 'updateAccount', { username: 'TESTER2', current: 'password1!' }), /taken/);
  bad(api(b, t1, 'updateAccount', { username: 'x', current: 'password1!' }), /Username needs/);
  ok(api(b, t1, 'updateAccount', { username: 'renamed', current: 'password1!' }));
  assert.equal(b.call('signIn', 'renamed', 'password1!').ok, true);
});

/* ---------------- ownership: nobody touches anybody else's records ---------------- */
test('one user can never read, change or delete another user\'s records', () => {
  const b = fresh();
  const a = signup(b, 1), c = signup(b, 2);
  ok(api(b, a, 'addActivity', { type: 'Walking', durationMin: 30, intensity: 'Light', date: '2026-12-08' }));
  ok(api(b, a, 'saveMeals', { items: [{ foodId: 'F01', quantity: 1, meal: 'Lunch' }] }));
  ok(api(b, a, 'addSleep', { date: '2026-12-08', hours: 8, quality: 'Good' }));
  ok(api(b, a, 'addWeight', { date: '2026-12-08', weightKg: 70 }));
  ok(api(b, a, 'addGoal', { type: 'Fitness', title: 'G', start: '2026-12-01', end: '2026-12-30', target: 10, unit: 'km' }));
  ok(api(b, a, 'sendReport', { type: 'Report', subject: 's', message: 'm' }));
  const mine = { act: ok(api(b, a, 'activities'))[0].id, diet: ok(api(b, a, 'diet')).rows[0].id, sleep: ok(api(b, a, 'sleep'))[0].id,
    weight: ok(api(b, a, 'weights')).rows[0].id, goal: ok(api(b, a, 'goals'))[0].id };

  // the other user sees nothing of it
  assert.deepEqual(ok(api(b, c, 'activities')), []);
  assert.deepEqual(ok(api(b, c, 'diet')).rows, []);
  assert.deepEqual(ok(api(b, c, 'sleep')), []);
  assert.deepEqual(ok(api(b, c, 'weights')).rows, []);
  assert.deepEqual(ok(api(b, c, 'goals')), []);
  assert.deepEqual(ok(api(b, c, 'reports')), []);
  assert.deepEqual(ok(api(b, c, 'exportData')).activities, []);

  // and cannot delete or update it, with the same "not found" answer a made-up id would get
  const fake = api(b, c, 'deleteActivity', { id: 'A-NOPE0000' }).error;
  [['deleteActivity', mine.act], ['deleteDiet', mine.diet], ['deleteSleep', mine.sleep], ['deleteWeight', mine.weight], ['deleteGoal', mine.goal]]
    .forEach(([fn, id]) => assert.equal(bad(api(b, c, fn, { id })).error, fake, fn));
  bad(api(b, c, 'updateGoal', { id: mine.goal, date: '2026-12-08', progress: 5 }), /not found/);

  // everything is still there for the owner
  assert.equal(ok(api(b, a, 'activities')).length, 1);
  assert.equal(ok(api(b, a, 'goals')).length, 1);
});

/* ---------------- activities ---------------- */
test('activities: validation, calories from the profile weight, and the date window', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'updateProfile', { email: 'user1@example.com', contact: '09170000001', heightCm: 172, weightKg: 80, bloodType: 'O+' }));
  const base = { type: 'Running', durationMin: 60, intensity: 'Vigorous', steps: 1000, date: '2026-12-08', notes: '' };
  ok(api(b, t, 'addActivity', base));
  assert.equal(ok(api(b, t, 'activities'))[0].calories, 640, '8 MET x 80 kg x 1 hour');
  [{ durationMin: 0 }, { durationMin: 1441 }, { durationMin: 1.5 }, { durationMin: 'abc' }, { durationMin: '' },
    { intensity: 'Extreme' }, { steps: -1 }, { steps: 200001 }, { steps: 1.5 }, { type: '   ' }, { date: 'yesterday' }, { date: '2026-12-09' },
    { date: '2026-12-07x' }, { date: '2026-02-30' }]
    .forEach(o => bad(api(b, t, 'addActivity', Object.assign({}, base, o)), undefined));
  ok(api(b, t, 'addActivity', Object.assign({}, base, { date: '2026-12-01' })));       // exactly 7 days back
  bad(api(b, t, 'addActivity', Object.assign({}, base, { date: '2026-11-30' })), /last 7 days/);
  assert.equal(ok(api(b, t, 'activities')).length, 2);
});

test('the "today" follows the Manila time zone, not UTC', () => {
  const b = createBackend({ now: '2026-12-08T17:00:00Z' });   // already 01:00 on 2026-12-09 in Manila
  b.call('setup');
  const t = signup(b, 1);
  ok(api(b, t, 'addSleep', { date: '2026-12-09', hours: 7, quality: 'Good' }));
  assert.equal(ok(api(b, t, 'meta')).today, '2026-12-09');
});

/* ---------------- diet ---------------- */
test('diet: calories always come from the Foods sheet and bad lists are refused', () => {
  const b = fresh();
  const t = signup(b, 1);
  const saved = ok(api(b, t, 'saveMeals', { items: [
    { foodId: 'F01', quantity: 2, meal: 'Lunch', calories: 1 },   // F01 = White Rice, 205 kcal per cup; the sent "1" is ignored
    { foodId: 'F10', quantity: 1, meal: 'Snack' }                 // Banana 105
  ] }));
  assert.equal(saved.calories, 515);
  const d = ok(api(b, t, 'diet'));
  assert.equal(d.todayTotal, 515);
  assert.deepEqual(d.rows.map(r => r.calories).sort(), [105, 410]);
  bad(api(b, t, 'saveMeals', { items: [] }), /at least one/);
  bad(api(b, t, 'saveMeals', {}), /at least one/);
  bad(api(b, t, 'saveMeals', { items: [{ foodId: 'F999', quantity: 1, meal: 'Lunch' }] }), /no longer exists/);
  bad(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: 0, meal: 'Lunch' }] }), /quantity/);
  bad(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: 51, meal: 'Lunch' }] }), /quantity/);
  bad(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: -1, meal: 'Lunch' }] }), /quantity/);
  bad(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: 1, meal: 'Brunch' }] }), /meal type/);
  bad(api(b, t, 'saveMeals', { items: Array(41).fill({ foodId: 'F01', quantity: 1, meal: 'Lunch' }) }), /at most 40/);
  bad(api(b, t, 'saveMeals', { date: '2026-11-01', items: [{ foodId: 'F01', quantity: 1, meal: 'Lunch' }] }), /last 7 days/);
  assert.equal(ok(api(b, t, 'diet')).rows.length, 2, 'failed saves wrote nothing (all or nothing)');
  const bigBatch = { items: [{ foodId: 'F01', quantity: 1, meal: 'Lunch' }, { foodId: 'F999', quantity: 1, meal: 'Lunch' }] };
  bad(api(b, t, 'saveMeals', bigBatch));
  assert.equal(ok(api(b, t, 'diet')).rows.length, 2, 'one bad item stops the whole list');
});

test('changing a food\'s calories in the sheet does not rewrite old records', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: 1, meal: 'Lunch' }] }));
  b.eval("set_('Foods', rows_('Foods')[0]._row, { Calories: 999 })");
  assert.equal(ok(api(b, t, 'diet')).rows[0].calories, 205);
});

/* ---------------- sleep, weight ---------------- */
test('sleep: only 0 < hours <= 24 with a valid quality', () => {
  const b = fresh();
  const t = signup(b, 1);
  ['0', '-1', '25', 'abc', '', null].forEach(h => bad(api(b, t, 'addSleep', { date: '2026-12-08', hours: h, quality: 'Good' })));
  bad(api(b, t, 'addSleep', { date: '2026-12-08', hours: 8, quality: 'Amazing' }));
  ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 24, quality: 'Poor' }));
  ok(api(b, t, 'addSleep', { date: '2026-12-07', hours: 6.5, quality: 'Fair' }));
  const list = ok(api(b, t, 'sleep'));
  assert.deepEqual(list.map(s => [s.hours, s.status]), [[24, 'Excessive'], [6.5, 'Insufficient']]);
});

test('weight history: one entry per day, profile weight follows the newest entry', () => {
  const b = fresh();
  const t = signup(b, 1);
  bad(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 19 }), /20 to 400/);
  bad(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 401 }), /20 to 400/);
  bad(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 'x' }), /20 to 400/);
  ok(api(b, t, 'addWeight', { date: '2026-12-05', weightKg: 70 }));
  ok(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 69.4 }));
  ok(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 69.0 }));      // same day: replaces
  let w = ok(api(b, t, 'weights'));
  assert.equal(w.rows.length, 2);
  assert.equal(ok(api(b, t, 'me')).weightKg, 69);
  ok(api(b, t, 'deleteWeight', { id: w.rows[0].id }));                      // delete the newest
  assert.equal(ok(api(b, t, 'me')).weightKg, 70, 'falls back to the previous entry');
  w = ok(api(b, t, 'weights'));
  ok(api(b, t, 'deleteWeight', { id: w.rows[0].id }));
  assert.equal(ok(api(b, t, 'me')).weightKg, null);
});

test('profile: validation, and a new weight becomes today\'s history entry', () => {
  const b = fresh();
  const t = signup(b, 1);
  signup(b, 2);
  const good = { email: 'user1@example.com', contact: '09170000001', heightCm: 170, weightKg: 65, bloodType: 'A+' };
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { email: 'user2@example.com' })), /already used/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { email: 'bad' })), /valid email/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { contact: '0123' })), /11 digits/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { heightCm: 9999 })), /Height/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { heightCm: 'tall' })), /Height/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { weightKg: 5 })), /Weight/);
  bad(api(b, t, 'updateProfile', Object.assign({}, good, { bloodType: 'Z+' })), /blood type/);
  const me = ok(api(b, t, 'updateProfile', good));
  assert.deepEqual([me.heightCm, me.weightKg, me.bloodType, me.bmi, me.bmiStatus], [170, 65, 'A+', 22.5, 'Normal']);
  assert.deepEqual(ok(api(b, t, 'weights')).rows.map(r => [r.date, r.weightKg]), [['2026-12-08', 65]]);
  ok(api(b, t, 'updateProfile', good));   // unchanged weight adds no new entry
  assert.equal(ok(api(b, t, 'weights')).rows.length, 1);
  assert.equal(ok(api(b, t, 'updateProfile', Object.assign({}, good, { heightCm: '', weightKg: '' }))).heightCm, null);
});

test('BMI categories include Obese', () => {
  const b = fresh();
  assert.deepEqual([17, 22, 27, 31, null].map(v => b.call('bmiStatus_', v)), ['Underweight', 'Normal', 'Overweight', 'Obese', 'No data']);
});

/* ---------------- goals ---------------- */
test('goals: validation, progress, automatic completion without writing, delete removes updates', () => {
  const b = fresh();
  const t = signup(b, 1);
  const goal = { type: 'Fitness', title: 'Run', activityType: 'Running', target: 20, unit: 'km', description: '', start: '2026-12-01', end: '2026-12-31' };
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { end: '2026-11-30' })), /earlier/);
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { target: -5 })), /Target/);
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { target: 'lots' })), /Target/);
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { title: ' ' })), /title/);
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { type: 'Sleep' })), /type/);
  bad(api(b, t, 'addGoal', Object.assign({}, goal, { start: 'x' })), /dates/);
  ok(api(b, t, 'addGoal', goal));
  ok(api(b, t, 'addGoal', Object.assign({}, goal, { title: 'Old', start: '2026-10-01', end: '2026-10-31', target: '' })));
  const id = ok(api(b, t, 'goals')).find(g => g.title === 'Run').id;
  bad(api(b, t, 'updateGoal', { id, date: '2026-11-30', progress: 3 }), /inside the goal period/);
  bad(api(b, t, 'updateGoal', { id, date: '2026-12-09', progress: 3 }), /future/);
  bad(api(b, t, 'updateGoal', { id, date: '2026-12-05', progress: -3 }), /Progress/);
  bad(api(b, t, 'updateGoal', { id, date: '2026-12-05', progress: 'abc' }), /Progress/);
  ok(api(b, t, 'updateGoal', { id, date: '2026-12-05', progress: 5, note: 'easy' }));
  ok(api(b, t, 'updateGoal', { id, date: '2026-12-08', progress: 7.5 }));
  let g = ok(api(b, t, 'goals')).find(x => x.id === id);
  assert.deepEqual([g.progress, g.percent, g.status, g.updateCount, g.canUpdate], [12.5, 63, 'Active', 2, true]);

  const old = ok(api(b, t, 'goals')).find(x => x.title === 'Old');
  assert.equal(old.status, 'Completed', 'a goal past its end date counts as completed');
  assert.match(old.performance, /ended with 0 progress/);
  assert.equal(b.sheetObjects('Goals').find(r => r.Title === 'Old').Status, 'Active', 'but nothing was written by reading it');
  bad(api(b, t, 'updateGoal', { id: old.id, date: '2026-10-05', progress: 1 }), /ended/);

  ok(api(b, t, 'deleteGoal', { id }));
  assert.equal(b.sheetObjects('GoalUpdates').length, 0, 'its updates are removed with it');
  assert.equal(ok(api(b, t, 'goals')).length, 1);
});

/* ---------------- plans ---------------- */
test('exercise plans unlock one level at a time and log an activity', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'updateProfile', { email: 'user1@example.com', contact: '09170000001', heightCm: 170, weightKg: 60, bloodType: '' }));
  const first = ok(api(b, t, 'plans', { activity: 'Walking' }));
  assert.equal(first.levels.length, 15);
  assert.deepEqual(first.levels.map(l => l.locked).slice(0, 3), [false, true, true]);
  assert.deepEqual([first.levels[0].durationMin, first.levels[3].durationMin, first.levels[14].durationMin], [15, 30, 60]);
  assert.deepEqual(ok(api(b, t, 'plans', { activity: 'Nope' })).levels, []);
  bad(api(b, t, 'completePlan', { key: 'Walking|Beginner|2' }), /previous/);
  bad(api(b, t, 'completePlan', { key: 'Walking|Beginner|9' }), /not found/);
  bad(api(b, t, 'completePlan', { key: 'Flying|Beginner|1' }), /not found/);
  bad(api(b, t, 'completePlan', {}), /not found/);
  ok(api(b, t, 'completePlan', { key: 'Walking|Beginner|1' }));
  bad(api(b, t, 'completePlan', { key: 'Walking|Beginner|1' }), /already completed/);
  ok(api(b, t, 'completePlan', { key: 'Walking|Beginner|2' }));
  const after = ok(api(b, t, 'plans', { activity: 'Walking' }));
  assert.deepEqual(after.levels.map(l => [l.completed, l.locked]).slice(0, 4), [[true, false], [true, false], [false, false], [false, true]]);
  assert.equal(after.history.length, 2);
  const acts = ok(api(b, t, 'activities'));
  assert.equal(acts.length, 2);
  assert.equal(acts.find(a => a.durationMin === 15).calories, 45, '3 MET x 60 kg x 0.25 h');
  assert.ok(acts.every(a => a.isPlan));
  bad(api(b, t, 'deleteActivity', { id: acts[0].id }), /cannot be deleted/);
  // another user's plan progress is separate
  const t2 = signup(b, 2);
  assert.equal(ok(api(b, t2, 'plans', { activity: 'Walking' })).levels[0].completed, false);
});

/* ---------------- reports ---------------- */
test('reports: validation and a daily limit', () => {
  const b = fresh();
  const t = signup(b, 1);
  bad(api(b, t, 'sendReport', { type: 'Rant', subject: 's', message: 'm' }), /Report or Feedback/);
  bad(api(b, t, 'sendReport', { type: 'Report', subject: '', message: 'm' }), /required/);
  bad(api(b, t, 'sendReport', { type: 'Report', subject: 's', message: '   ' }), /required/);
  for (let i = 0; i < 10; i++) ok(api(b, t, 'sendReport', { type: 'Feedback', subject: 'S' + i, message: 'hello' }));
  bad(api(b, t, 'sendReport', { type: 'Feedback', subject: 'again', message: 'hello' }), /many messages/);
  assert.equal(ok(api(b, t, 'reports')).length, 10);
  b.advanceSeconds(6 * 3600 + 1);
  const t2 = b.call('signIn', 'tester1', 'password1!').token;   // the old sign-in has expired by now
  ok(api(b, t2, 'sendReport', { type: 'Feedback', subject: 'later', message: 'hello' }));
});

/* ---------------- weight estimate ---------------- */
test('the estimate counts resting energy (the old formula predicted +6.4 kg for normal eating)', () => {
  const b = fresh();
  const maintenance = b.call('maintenance_', 'Male', '2000-06-14', 172, 68, '2026-12-07');
  assert.equal(maintenance, (680 + 1075 - 130 + 5) * 1.2);
  const est = b.call('estimate_', 1862 * 30, 30, 227 * 30, maintenance);
  assert.ok(Math.abs(est.change) < 2, 'about ' + est.change);
  assert.ok(est.change < 0);
  assert.equal(b.call('estimate_', 2000 * 30, 30, 0, 2000).change, 0);
  assert.equal(b.call('estimate_', 2000 * 13, 13, 0, 2000), null, 'fewer than 14 logged days');
  assert.notEqual(b.call('estimate_', 2000 * 14, 14, 0, 2000), null);
  assert.equal(b.call('maintenance_', 'Male', '2000-06-14', null, 68), null);
  assert.equal(b.call('maintenance_', 'Female', '2000-06-14', 170, 60, '2026-12-07'), (600 + 1062.5 - 130 - 161) * 1.2);
  assert.equal(b.call('maintenance_', 'Other', '2000-06-14', 170, 60, '2026-12-07'), (600 + 1062.5 - 130 - 78) * 1.2);
});

test('the estimate unlocks after 30 days and explains what is missing', () => {
  const b = fresh();
  let t = signup(b, 1);
  let p = ok(api(b, t, 'prediction'));
  assert.equal(p.available, false);
  assert.match(p.note, /unlocks 30 days after/);
  assert.equal(p.projectedChange, null);
  b.advanceDays(30);
  t = b.call('signIn', 'tester1', 'password1!').token;   // sign-ins last 6 hours, so sign in again
  p = ok(api(b, t, 'prediction'));
  assert.equal(p.available, true);
  assert.match(p.note, /height and weight/);
  ok(api(b, t, 'updateProfile', { email: 'user1@example.com', contact: '09170000001', heightCm: 170, weightKg: 65, bloodType: '' }));
  p = ok(api(b, t, 'prediction'));
  assert.match(p.note, /at least 14 of the last 30 days for a reliable estimate \(you have 0\)/);
  assert.equal(p.ready, false);
});

test('demo account: a realistic estimate that agrees in direction with the logged weights', () => {
  const b = fresh();
  b.call('seedDemo');
  const t = b.call('signIn', 'demo', 'demo12345').token;
  const p = ok(api(b, t, 'prediction'));
  assert.equal(p.ready, true);
  assert.ok(p.projectedChange > -3 && p.projectedChange < 1, String(p.projectedChange));
  assert.ok(p.actual && p.actual.kg < 0);
  assert.ok(p.dietDays >= 14);
  assert.ok(p.suggestions.length >= 1);
  assert.equal(b.call('seedDemo'), undefined);   // running it twice does not duplicate
  assert.equal(b.sheetObjects('Users').filter(u => u.Username === 'demo').length, 1);
});

/* ---------------- dashboard ---------------- */
test('dashboard windows, totals and recent list', () => {
  const b = fresh();
  b.call('seedDemo');
  const t = b.call('signIn', 'demo', 'demo12345').token;
  const d = ok(api(b, t, 'dashboard'));
  assert.ok(d.activity7.every(x => x.date >= '2026-12-02' && x.date <= '2026-12-08'));
  assert.ok(d.activity14.every(x => x.date >= '2026-11-25'));
  assert.ok(d.sleep14.length <= 14);
  assert.equal(d.recent.length, 7);
  assert.ok(d.recent.every((r, i, a) => i === 0 || a[i - 1].date >= r.date), 'newest first');
  assert.equal(d.me.bmi, 23);
  assert.equal(d.me.bmiStatus, 'Normal');
  assert.ok(d.dietGroups.length > 3);
  assert.equal(d.activityMinutes7, d.activity7.reduce((s, x) => s + x.minutes, 0));
  const empty = signup(b, 5);
  const e = ok(api(b, empty, 'dashboard'));
  assert.deepEqual([e.activity7, e.sleep14, e.dietGroups, e.recent, e.latestSleep, e.latestSleepStatus], [[], [], [], [], null, 'No data']);
});

/* ---------------- account deletion and export ---------------- */
test('deleting an account erases every row of that user and nothing of anybody else', () => {
  const b = fresh();
  const a = signup(b, 1), c = signup(b, 2);
  [a, c].forEach(t => {
    ok(api(b, t, 'addActivity', { type: 'Walking', durationMin: 30, intensity: 'Light', date: '2026-12-08' }));
    ok(api(b, t, 'saveMeals', { items: [{ foodId: 'F01', quantity: 1, meal: 'Lunch' }] }));
    ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 8, quality: 'Good' }));
    ok(api(b, t, 'addWeight', { date: '2026-12-08', weightKg: 70 }));
    ok(api(b, t, 'addGoal', { type: 'Fitness', title: 'G', start: '2026-12-01', end: '2026-12-30', target: 10, unit: 'km' }));
    const gid = ok(api(b, t, 'goals'))[0].id;
    ok(api(b, t, 'updateGoal', { id: gid, date: '2026-12-08', progress: 1 }));
    ok(api(b, t, 'completePlan', { key: 'Walking|Beginner|1' }));
    ok(api(b, t, 'sendReport', { type: 'Report', subject: 's', message: 'm' }));
  });
  const idA = ok(api(b, a, 'me')).id;
  bad(api(b, a, 'deleteAccount', { current: 'wrong' }), /not correct/);
  assert.equal(b.sheetObjects('Users').length, 2);
  ok(api(b, a, 'deleteAccount', { current: 'password1!' }));

  assert.equal(api(b, a, 'me').auth, true);
  assert.equal(b.call('signIn', 'tester1', 'password1!').ok, false);
  ['Users', 'Activities', 'Diet', 'Sleep', 'WeightLog', 'Goals', 'GoalUpdates', 'PlanProgress', 'Reports'].forEach(n => {
    const rows = b.sheetObjects(n);
    assert.ok(rows.length >= 1, n + ' still holds the other user\'s rows');
    assert.ok(rows.every(r => r.UserID !== idA), n + ' has no row of the deleted user');
  });
  assert.equal(b.sheetObjects('Activities').length, 2, 'the other user keeps their activity and plan activity');
  const logText = JSON.stringify(b.sheetObjects('ActivityLog'));
  assert.ok(!logText.includes(idA) && !logText.includes('tester1'), 'no trace of the user in the activity log');
  assert.match(logText, /An account was deleted/);
  assert.equal(ok(api(b, c, 'goals')).length, 1);
  assert.equal(ok(api(b, c, 'goals'))[0].recentUpdates.length, 1);
});

test('export holds only the signed-in user\'s data and no password data', () => {
  const b = fresh();
  const a = signup(b, 1), c = signup(b, 2);
  ok(api(b, a, 'addSleep', { date: '2026-12-08', hours: 8, quality: 'Good' }));
  ok(api(b, c, 'addSleep', { date: '2026-12-08', hours: 5, quality: 'Poor' }));
  const e = ok(api(b, a, 'exportData'));
  assert.equal(e.sleep.length, 1);
  assert.equal(e.sleep[0].hours, 8);
  assert.equal(e.profile.username, 'tester1');
  assert.ok(!/Hash|Salt|tester2|user2@/.test(JSON.stringify(e)));
});

/* ---------------- errors and locking ---------------- */
test('unexpected errors show a generic message, are logged, and never leave the lock held', () => {
  const b = fresh();
  const t = signup(b, 1);
  b.eval("API.dashboard[0] = () => { throw new TypeError('secret internal detail'); }; 0");
  const r = bad(api(b, t, 'dashboard'));
  assert.equal(r.error, 'Something went wrong. Please try again.');
  assert.ok(b.logs.some(l => l.includes('secret internal detail')), 'but the real cause is logged');
  b.eval("API.addGoal[0] = () => { throw new Error('write failed'); }; 0");
  bad(api(b, t, 'addGoal', {}));
  assert.equal(b.stats.lockHeld, false, 'the lock is released after a failed write');
  ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 7, quality: 'Good' }));
});

test('write actions take the lock and read actions do not', () => {
  const b = fresh();
  const t = signup(b, 1);
  const before = b.stats.locksTaken;
  ok(api(b, t, 'dashboard')); ok(api(b, t, 'activities')); ok(api(b, t, 'meta'));
  assert.equal(b.stats.locksTaken, before);
  ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 7, quality: 'Good' }));
  assert.equal(b.stats.locksTaken, before + 1);
});

test('every action in the API table is tagged r or w, and every write action is a write', () => {
  const b = fresh();
  const table = b.eval("Object.keys(API).map(k => [k, API[k][1]])");
  assert.ok(table.length >= 28);
  table.forEach(([name, kind]) => assert.ok(kind === 'r' || kind === 'w', name));
  const writes = table.filter(([, k]) => k === 'w').map(([n]) => n);
  ['addActivity', 'deleteActivity', 'saveMeals', 'deleteDiet', 'addSleep', 'deleteSleep', 'addWeight', 'deleteWeight',
    'addGoal', 'updateGoal', 'deleteGoal', 'completePlan', 'sendReport', 'updateProfile', 'updateAccount', 'deleteAccount']
    .forEach(n => assert.ok(writes.includes(n), n + ' must be a write action'));
});

test('a cache wipe in the middle of a session changes nothing for the user', () => {
  const b = fresh();
  const t = signup(b, 1);
  ok(api(b, t, 'addSleep', { date: '2026-12-08', hours: 7, quality: 'Good' }));
  const props = b.eval("PropertiesService.getScriptProperties().getProperty('SS')");
  assert.equal(props, 'SPREADSHEET-ID');
  b.evict();   // tokens live in the cache too, so a full wipe signs everyone out, which is the documented behaviour
  assert.equal(api(b, t, 'me').auth, true);
  assert.equal(b.call('signIn', 'tester1', 'password1!').ok, true);
  assert.equal(ok(api(b, b.call('signIn', 'tester1', 'password1!').token, 'sleep')).length, 1, 'data is safe in the sheet');
});

/* ---------------- what the browser can reach ---------------- */
test('the only functions the web page can call are the five public ones, plus the owner-only setup tools', () => {
  const b = fresh();
  const reachable = b.declaredFunctions().filter(n => !n.endsWith('_')).sort();
  assert.deepEqual(reachable, ['api', 'doGet', 'publicBoot', 'publicRegister', 'removeDemo', 'seedDemo', 'setup', 'signIn']);
});

test('setup, seedDemo and removeDemo refuse to run for a web visitor', () => {
  const b = fresh();
  b.call('seedDemo');
  b.asVisitor();
  ['setup', 'seedDemo', 'removeDemo'].forEach(fn => assert.throws(() => b.call(fn), /only be run by the owner/, fn));
  assert.equal(b.sheetObjects('Users').filter(u => u.Username === 'demo').length, 1, 'the demo account was not touched');
  assert.equal(b.call('publicBoot').app, 'WeTrack', 'public functions still work for visitors');
  b.asOwner();
  b.call('removeDemo');
  assert.equal(b.sheetObjects('Users').length, 0);
});

test('the landing screen offers the demo login only while the demo account exists', () => {
  const b = fresh();
  assert.equal(b.call('publicBoot').demo, null);
  b.call('seedDemo');
  assert.deepEqual(b.call('publicBoot').demo, { username: 'demo', newUsername: 'newuser', password: 'demo12345' });
  b.call('removeDemo');
  assert.equal(b.call('publicBoot').demo, null);
});

test('the landing page numbers come from the real settings', () => {
  const b = fresh();
  assert.deepEqual(b.call('publicBoot').facts, { activities: 8, levels: 15, foods: 20, windowDays: 30 });
  b.eval("add_('Foods', { FoodID: 'F21', Name: 'Mango', Group: 'Fruits', Unit: 'piece', Calories: 99 }); 0");
  assert.equal(b.call('publicBoot').facts.foods, 21, 'adding a food changes the landing number');
});

test('sample accounts: newuser starts empty, demo has about three months', () => {
  const b = createBackend({ now: '2026-12-08T04:00:00Z' });
  b.call('setup');
  b.call('seedDemo');
  const get = (who, action) => b.call('api', b.call('signIn', who, 'demo12345').token, action, {}).data;
  ['activities', 'sleep', 'goals'].forEach(a => assert.equal(get('newuser', a).length, 0, a));
  assert.equal(get('newuser', 'diet').rows.length, 0);
  assert.equal(get('demo', 'sleep').length, 90);
  assert.ok(get('demo', 'diet').rows.length < 600, 'all meals fit under the list limit');
  assert.equal(get('demo', 'goals').length, 4);
  b.call('removeDemo');
  assert.equal(b.sheetObjects('Users').length, 0);
});
