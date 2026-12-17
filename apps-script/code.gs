/**
 * WeTrack — code.gs (server side)
 * Web app → Google Sheets → Apps Script. A personal health and fitness tracker.
 *
 * ============================== READ ME FIRST ==============================
 * HOW THE SYSTEM FITS TOGETHER
 *  - code.gs (this file) runs on Google's servers and reads/writes the Google Sheet (the database).
 *  - Index.html (named "Index" in the Apps Script editor) is the whole website: landing, sign-in, registration
 *    and every page of the app. It talks to this file with google.script.run.
 *  - Visitors who are not signed in can only call the functions named publicXxx and signIn.
 *    Everyone else goes through api(), which checks their token and account before running anything.
 *  - Every signed-in handler only ever touches the signed-in user's own rows (see "OWNERSHIP" below).
 *
 * WHERE THINGS ARE (search for the name in this file)
 *  CONFIG ........ SHEETS (every sheet and its columns), limits, enums, FOODS, plan catalog
 *  SETUP ......... setup() creates the sheets and the food list. Run it once, and again after adding columns.
 *  PUBLIC ........ doGet, publicBoot, publicRegister, signIn
 *  API ........... the API table (every action a signed-in user can run) and api() (the single door)
 *  PAGES ......... dashboard_, activities_, diet_, sleep_, weights_, prediction_, goals_, plans_, reports_
 *  ACCOUNT ....... updateProfile_, updateAccount_, deleteAccount_, exportData_
 *  HELPERS ....... rows_, add_, addMany_, set_, keepRows_, log_, hash_, clean_, date helpers (used everywhere)
 *  DEMO .......... seedDemo() builds two sample accounts (newuser and demo). removeDemo() deletes them.
 *
 * COMMON CHANGES
 *  - How far back a record may be dated ... BACKDATE_DAYS (0 = today only, the original school rule).
 *  - Minimum age ........................... MIN_AGE.     Account limit ... MAX_USERS.
 *  - Foods and calories .................... edit the Foods sheet (or FOODS below before running setup()).
 *  - Prediction settings ................... PREDICT_* constants.
 *  - New sheet column ...................... add it at the END of its list in SHEETS, then run setup().
 *  - Which actions exist ................... the API table: action: [handler, 'r' (read) or 'w' (write)].
 *
 * RULES TO KNOW BEFORE EDITING
 *  - Every write goes through add_ / addMany_ / set_ / keepRows_, which also clear the cache. Never write to a
 *    sheet directly.
 *  - Functions ending in _ are private (the page cannot call them directly); only api() and the public
 *    functions are reachable from the browser.
 *  - OWNERSHIP: a handler that reads or changes a record must check that the record's UserID is the signed-in
 *    user's id (owned_). Never trust an id sent by the page.
 *  - Dates are stored as text 'yyyy-MM-dd' in the script's time zone (Project Settings → Time zone).
 *    Text dates compare correctly with < and >, so no Date objects are needed.
 *  - Calories are always recalculated on the server from the Foods sheet; the page's numbers are never trusted.
 *  - Errors written with fail_() are shown to the user. Any other error is logged and shown as a generic message.
 *  - Test changes on a COPY of the spreadsheet first. Deploying: Deploy > Manage deployments > pencil > New version.
 * ===========================================================================
 *
 * VERSION HISTORY (newest first)
 *
 * 6.3: Bottom sheets close with a swipe down. The public demo offers only the sample accounts (DEMO_ONLY).
 *
 * 6.2: Frosted-glass look, repeated landing sections removed, field-level errors, error messages that stay until
 *    dismissed, 44px targets, focus kept inside pop-ups, privacy notice.
 *
 * 6.1: New public landing page (the front door; sign-in is a pop-up), Lumora-inspired look, and a bottom tab bar on
 *    phones instead of a menu button. The server only gained 'facts' in publicBoot (numbers for the landing page).
 *
 * 6.0: Apps Script version of WeTrack 5.1 (Flask + MySQL). Same features, plus: weight history, logging up to
 *    BACKDATE_DAYS back, an estimate that includes resting energy (the old one predicted weight gain for normal
 *    eating), actual-vs-predicted weight, lockout after wrong passwords, session sign-out on password change,
 *    activity log, export of your own data, and account deletion that erases every row of the user.
 */

/* ========================================================================== *
 *  CONFIG
 * ========================================================================== */

const APP = 'WeTrack';
const VERSION = '6.3';
// build.js sets this to true for the public demo: only the two sample accounts, no sign-up or account changes.
const DEMO_ONLY = false;

// Minimum age to register (the old school rule was "born in 2008 or earlier", which is 18 in 2026).
const MIN_AGE = 18;
// Records (activity, meals, sleep, weight) may be dated today or up to this many days back. Set 0 for today only.
const BACKDATE_DAYS = 7;
// Protects the spreadsheet from filling up: registration closes at this many accounts.
const MAX_USERS = 300;
// Registrations accepted per hour for the whole app (stops bots from flooding the Users sheet).
const REGISTER_PER_HOUR = 20;

// Five wrong passwords in a row lock that username for 3 minutes.
const LOGIN_MAX_TRIES = 5;
const LOGIN_LOCK_SECONDS = 180;
// How long a sign-in lasts (seconds). 21600 (6 hours) is the longest CacheService allows.
const TOKEN_SECONDS = 21600;

// Weight estimate. See prediction_().
const PREDICT_UNLOCK_DAYS = 30;     // the estimate unlocks this many days after the account was created
const PREDICT_WINDOW_DAYS = 30;     // it looks at the last 30 days
const PREDICT_MIN_DIET_DAYS = 14;   // and needs meals logged on at least this many of them
const KCAL_PER_KG = 7700;
const ACTIVITY_FACTOR = 1.2;        // everyday movement on top of resting energy

const MET = { Light: 3, Moderate: 5, Vigorous: 8 };    // calories burned = MET x weight (kg) x hours
const INTENSITIES = ['Light', 'Moderate', 'Vigorous'];
const MEAL_TYPES = ['Breakfast', 'Lunch', 'Dinner', 'Snack'];
const SLEEP_QUALITIES = ['Poor', 'Fair', 'Good', 'Excellent'];
const GOAL_TYPES = ['Fitness', 'Diet'];
const REPORT_TYPES = ['Report', 'Feedback'];
const GENDERS = ['Male', 'Female', 'Other', 'Prefer not to say'];
const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

// Every sheet (tab) of the spreadsheet and its column headers, in order. setup() creates them; add new columns at the END.
const SHEETS = {
  Users: ['UserID', 'Username', 'Hash', 'Salt', 'FirstName', 'LastName', 'Birthdate', 'Gender', 'Email', 'Contact',
    'HeightCm', 'WeightKg', 'BloodType', 'Active', 'CreatedAt', 'TermsAt'],
  WeightLog: ['WeightID', 'UserID', 'Date', 'WeightKg', 'CreatedAt'],
  Activities: ['ActID', 'UserID', 'Type', 'DurationMin', 'Intensity', 'Calories', 'Steps', 'Date', 'Notes', 'PlanKey', 'CreatedAt'],
  Foods: ['FoodID', 'Name', 'Group', 'Unit', 'Calories'],
  Diet: ['DietID', 'UserID', 'FoodID', 'Meal', 'Quantity', 'Calories', 'Date', 'Notes', 'CreatedAt'],
  Sleep: ['SleepID', 'UserID', 'Date', 'Hours', 'Quality', 'Notes', 'CreatedAt'],
  Goals: ['GoalID', 'UserID', 'Type', 'Title', 'ActivityType', 'Target', 'Unit', 'Description', 'Start', 'End', 'Status', 'CreatedAt'],
  GoalUpdates: ['UpdateID', 'GoalID', 'UserID', 'Date', 'Progress', 'Note', 'CreatedAt'],
  PlanProgress: ['ProgressID', 'UserID', 'PlanKey', 'CompletedAt', 'Note'],
  Reports: ['ReportID', 'UserID', 'Type', 'Subject', 'Message', 'Status', 'CreatedAt'],
  // security and account events only (never health data)
  ActivityLog: ['LogID', 'Timestamp', 'UserID', 'Username', 'Change'],
  Settings: ['Key', 'Value']
};

// Starter food list, written to the Foods sheet by setup() when that sheet is empty. After that, edit the sheet.
const FOODS = [
  ['White Rice', 'Carbs', 'cup', 205], ['Brown Rice', 'Carbs', 'cup', 215], ['Bread', 'Carbs', 'slice', 80],
  ['Chicken Breast', 'Protein', '100g', 165], ['Beef', 'Protein', '100g', 250], ['Egg', 'Protein', 'piece', 78],
  ['Fish', 'Protein', '100g', 150], ['Tofu', 'Protein', '100g', 76], ['Mixed Vegetables', 'Veggies', 'cup', 80],
  ['Banana', 'Fruits', 'piece', 105], ['Apple', 'Fruits', 'piece', 95], ['Orange', 'Fruits', 'piece', 62],
  ['Milk', 'Dairy', 'cup', 122], ['Yogurt', 'Dairy', 'cup', 150], ['Cake', 'Sweets', 'slice', 350],
  ['Cookies', 'Sweets', 'piece', 70], ['Soft Drink', 'Beverage', 'can', 150], ['Coffee with Sugar', 'Beverage', 'cup', 80],
  ['Oatmeal', 'Carbs', 'cup', 150], ['Salad', 'Veggies', 'bowl', 120]
];

// Exercise plans: 8 activities x 3 modes. Levels are done in order (Beginner 1..3, Intermediate 1..5, Vigorous 1..7).
const PLAN_ACTIVITIES = ['Walking', 'Running', 'Jogging', 'Cycling', 'Swimming', 'Badminton', 'Basketball', 'Home Workout'];
const PLAN_MODES = [
  { mode: 'Beginner', levels: 3, startMin: 15, intensity: 'Light' },
  { mode: 'Intermediate', levels: 5, startMin: 30, intensity: 'Moderate' },
  { mode: 'Vigorous', levels: 7, startMin: 30, intensity: 'Vigorous' }
];

// Every plan level of one activity, in the order they must be completed.
function planLevels_(activity) {
  const out = [];
  PLAN_MODES.forEach(m => {
    for (let n = 1; n <= m.levels; n++) {
      out.push({
        key: activity + '|' + m.mode + '|' + n,
        activity: activity, mode: m.mode, level: n,
        durationMin: m.startMin + 5 * (n - 1),
        intensity: m.intensity,
        description: m.mode + ' level ' + n + ': ' + activity.toLowerCase() + ' for ' + (m.startMin + 5 * (n - 1)) + ' minutes'
      });
    }
  });
  return out;
}

// Terms shown on the registration form. Replace with your own text before sharing the app widely.
const TERMS = [
  'WeTrack is a school project and portfolio prototype for recording personal health and fitness information. It is for personal tracking only and is not medical advice.',
  'We collect your name, birthdate, gender, email, mobile number, height, weight, blood type and the activity, meal, sleep, weight and goal records you enter. They are used only to run your WeTrack account.',
  'Data is stored in a private Google Spreadsheet owned by the app owner. Your password is stored as a salted hash, never as plain text. Please use a password you do not use anywhere else.',
  'You can export your data or delete your account at any time from the My Account page. Deleting your account erases every record that belongs to you.',
  'By creating an account you confirm that you are at least ' + MIN_AGE + ' years old and agree to these terms.'
];

// Privacy notice, shown with the Terms. Keep it true: update it whenever the app stores or contacts something new.
const PRIVACY = [
  'What is kept: your account details and the records you enter, in a Google Spreadsheet owned by the app owner, who can read them. They are used only to run your account and are not sold or shared.',
  'Your browser keeps your sign-in for this tab and your chosen theme. There are no advertising or analytics cookies.',
  'Outside services: Google Apps Script hosts the app and Google Fonts supplies the typeface, so Google receives ordinary request information such as your IP address.',
  'Export or delete everything from My account. To ask about your data, use Feedback inside the app.'
];

/* ========================================================================== *
 *  SETUP (run once after installing)
 * ========================================================================== */

// IMPORTANT: from the web page, google.script.run can call ANY function here whose name does not end with _.
// The only public ones are doGet, publicBoot, publicRegister, signIn and api (a test checks this list).
// setup, seedDemo and removeDemo are for the owner only; they refuse to run for a web visitor.
function ownerOnly_() {
  const visitor = Session.getActiveUser().getEmail();
  if (!visitor || visitor !== Session.getEffectiveUser().getEmail()) throw new Error('This function can only be run by the owner from the Apps Script editor.');
}

// Run this ONCE from the Apps Script editor (Run > setup) after pasting the code. Creates every sheet with its
// headers, adds any new columns, loads the food list and stores this spreadsheet's ID. Safe to run again.
function setup() {
  ownerOnly_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SS', ss.getId());

  Object.keys(SHEETS).forEach(name => {
    const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    const headers = SHEETS[name];

    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    addMissingColumns_(sheet, headers);
    if (sheet.getMaxRows() > 1) sheet.getRange(2, 1, sheet.getMaxRows() - 1, headers.length).setNumberFormat('@');
  });

  MEMO.ss = null; MEMO.sheets = {}; MEMO.rows = {};
  if (!rows_('Foods').length) {
    addMany_('Foods', FOODS.map((f, i) => ({
      FoodID: 'F' + ('0' + (i + 1)).slice(-2), Name: f[0], Group: f[1], Unit: f[2], Calories: f[3]
    })));
  }
  if (!setting_('SchemaVersion')) putSetting_('SchemaVersion', VERSION);

  const first = ss.getSheetByName('Sheet1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);
  Logger.log('Done. Deploy the web app (Deploy > New deployment > Web app), then open its link.');
}

// Adds columns introduced after a sheet was first created.
function addMissingColumns_(sheet, headers) {
  const lastCol = sheet.getLastColumn();
  const existing = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  headers.forEach((header, i) => {
    if (existing.indexOf(header) < 0) sheet.getRange(1, i + 1).setValue(header).setFontWeight('bold');
  });
}

/* ========================================================================== *
 *  PUBLIC (no sign-in required)
 * ========================================================================== */

function doGet() {
  const template = HtmlService.createTemplateFromFile('Index');
  template.app = APP;
  return template
    .evaluate()
    .setTitle(APP + ' — health & fitness tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// Everything the landing and registration screens need before anyone signs in.
function publicBoot() {
  return {
    app: APP, version: VERSION, terms: TERMS, privacy: PRIVACY, minAge: MIN_AGE, genders: GENDERS,
    open: rows_('Users').length < MAX_USERS,
    // The landing page's "by the numbers" come from the real settings, so they stay true when you change the food list or plans.
    facts: { activities: PLAN_ACTIVITIES.length, levels: planLevels_(PLAN_ACTIVITIES[0]).length, foods: rows_('Foods').length, windowDays: PREDICT_WINDOW_DAYS },
    // The sample logins are offered only while the sample accounts exist (see seedDemo / removeDemo).
    demo: rows_('Users').some(r => r.Username === DEMO_USER) ? { username: DEMO_USER, newUsername: NEW_USER, password: DEMO_PASSWORD } : null
  };
}

// Creates an account. Everything is checked here on the server; the page's own checks are only for friendly feedback.
function publicRegister(a) {
  if (DEMO_ONLY) return { ok: false, error: 'Sign-up is turned off in this demo.' };
  a = a || {};
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cache = CacheService.getScriptCache();
    const hourKey = 'reg:' + Math.floor(Date.now() / 3600000);
    const count = Number(cache.get(hourKey) || 0);
    if (count >= REGISTER_PER_HOUR) return { ok: false, error: 'Too many sign-ups right now. Please try again in an hour.' };
    cache.put(hourKey, String(count + 1), 3700);

    const users = rows_('Users');
    if (users.length >= MAX_USERS) return { ok: false, error: 'Registration is closed because the account limit was reached.' };

    const firstName = clean_(a.firstName, 80);
    const lastName = clean_(a.lastName, 80);
    const username = clean_(a.username, 50);
    const email = clean_(a.email, 150).toLowerCase();
    const contact = String(a.contact || '').trim();
    const password = String(a.password || '');
    const gender = GENDERS.indexOf(a.gender) > -1 ? a.gender : '';

    if (!firstName || !lastName) fail_('Enter your first and last name.');
    if (!isDate_(a.birthdate)) fail_('Enter a valid birthdate.');
    const age = ageOn_(a.birthdate, today_());
    if (age < 0 || age > 120) fail_('Enter a valid birthdate.');
    if (age < MIN_AGE) fail_('You must be at least ' + MIN_AGE + ' years old to register.');
    if (!gender) fail_('Choose a gender option.');
    if (!emailOk_(email)) fail_('Enter a valid email address (for example name@example.com).');
    if (!phoneOk_(contact)) fail_('Mobile number must contain exactly 11 digits and start with 09.');
    if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) fail_('Username needs 3-50 letters, numbers, dots, dashes or underscores.');
    if (password.length < 8) fail_('Password needs at least 8 characters.');
    if (password.length > 100) fail_('Password is too long.');
    if (password.toLowerCase() === username.toLowerCase()) fail_('Password must be different from the username.');
    if (password !== String(a.password2 || '')) fail_('The two passwords do not match.');
    if (a.terms !== true && a.terms !== 'true') fail_('You must accept the Terms and Conditions.');
    if (users.some(r => r.Username.toLowerCase() === username.toLowerCase())) fail_('That username is taken.');
    if (users.some(r => r.Email.toLowerCase() === email)) fail_('That email address is already registered.');

    const id = newId_('U');
    const salt = Utilities.getUuid();
    add_('Users', {
      UserID: id, Username: username, Hash: hash_(password, salt), Salt: salt,
      FirstName: firstName, LastName: lastName, Birthdate: a.birthdate, Gender: gender,
      Email: email, Contact: contact, HeightCm: '', WeightKg: '', BloodType: '',
      Active: 'YES', CreatedAt: now_(), TermsAt: now_()
    });
    log_({ id: id, username: username }, 'Created an account');
    return { ok: true };
  } catch (err) {
    return errorReply_(err);
  } finally {
    lock.releaseLock();
  }
}

// Checks a username and password and returns a session token. Wrong passwords lock that username for a while.
function signIn(username, password) {
  const login = String(username || '').trim().toLowerCase().slice(0, 60);
  const cache = CacheService.getScriptCache();
  const lockKey = 'lglock:' + login;
  const failKey = 'lgfail:' + login;

  const until = Number(cache.get(lockKey) || 0);
  if (until > Date.now()) return lockedReply_(until - Date.now());

  const user = rows_('Users').find(r => r.Username.toLowerCase() === login && r.Active === 'YES');

  if (!user || !sameText_(user.Hash, hash_(String(password || ''), user.Salt))) {
    const tries = Number(cache.get(failKey) || 0) + 1;
    if (tries >= LOGIN_MAX_TRIES) {
      cache.put(lockKey, String(Date.now() + LOGIN_LOCK_SECONDS * 1000), LOGIN_LOCK_SECONDS);
      cache.remove(failKey);
      return lockedReply_(LOGIN_LOCK_SECONDS * 1000);
    }
    cache.put(failKey, String(tries), 900);
    const left = LOGIN_MAX_TRIES - tries;
    // The same message is used whether the username exists or not.
    return { ok: false, error: 'Wrong username or password. ' + left + ' attempt' + (left === 1 ? '' : 's') + ' left before a short lock.' };
  }

  cache.remove(failKey);
  const token = Utilities.getUuid();
  cache.put(token, user.UserID + '|' + epoch_(user.UserID), TOKEN_SECONDS);
  return { ok: true, token: token, me: me_(user) };
}

function lockedReply_(ms) {
  const wait = Math.max(1, Math.ceil(ms / 1000));
  return {
    ok: false, locked: true, wait: wait,
    error: 'Too many failed attempts. Try again in ' + Math.floor(wait / 60) + ':' + ('0' + (wait % 60)).slice(-2) + '.'
  };
}

/* ========================================================================== *
 *  API TABLE — every action a signed-in user can run
 * ========================================================================== */

// action name → [handler, kind]. kind 'w' = changes data (runs under a lock so two requests never overlap).
const API = {
  me:             [u => me_(u._x), 'r'],
  logout:         [logout_, 'r'],
  meta:           [meta_, 'r'],
  dashboard:      [dashboard_, 'r'],
  activities:     [activities_, 'r'],
  addActivity:    [addActivity_, 'w'],
  deleteActivity: [deleteActivity_, 'w'],
  diet:           [diet_, 'r'],
  saveMeals:      [saveMeals_, 'w'],
  deleteDiet:     [deleteDiet_, 'w'],
  sleep:          [sleep_, 'r'],
  addSleep:       [addSleep_, 'w'],
  deleteSleep:    [deleteSleep_, 'w'],
  weights:        [weights_, 'r'],
  addWeight:      [addWeight_, 'w'],
  deleteWeight:   [deleteWeight_, 'w'],
  prediction:     [prediction_, 'r'],
  goals:          [goals_, 'r'],
  addGoal:        [addGoal_, 'w'],
  updateGoal:     [updateGoal_, 'w'],
  deleteGoal:     [deleteGoal_, 'w'],
  plans:          [plans_, 'r'],
  completePlan:   [completePlan_, 'w'],
  reports:        [reports_, 'r'],
  sendReport:     [sendReport_, 'w'],
  updateProfile:  [updateProfile_, 'w'],
  updateAccount:  [updateAccount_, 'w'],
  deleteAccount:  [deleteAccount_, 'w'],
  exportData:     [exportData_, 'r']
};

// Session epoch: every sign-in token carries the user's current epoch. Raising it ("sign out other devices")
// makes every older token invalid at once.
function epoch_(uid) {
  return PropertiesService.getScriptProperties().getProperty('EP:' + uid) || '0';
}
function bumpEpoch_(uid) {
  const n = String(Number(epoch_(uid)) + 1);
  PropertiesService.getScriptProperties().setProperty('EP:' + uid, n);
  return n;
}

// The single door for every signed-in request from the page: checks the token and the account, then runs the handler.
function api(token, fn, args) {
  const stored = String(CacheService.getScriptCache().get(String(token || '')) || '').split('|');
  const userId = stored[0];
  const fresh = (stored[1] || '0') === epoch_(userId);
  const row = userId && fresh && rows_('Users').find(r => r.UserID === userId && r.Active === 'YES');
  if (!row) return { ok: false, auth: true, error: 'Session expired. Sign in again.' };

  const entry = API.hasOwnProperty(fn) ? API[fn] : null;
  if (!entry) return { ok: false, error: 'Unknown action.' };
  if (DEMO_ONLY && (fn === 'updateAccount' || fn === 'deleteAccount')) return { ok: false, error: 'Sample accounts cannot be changed or deleted.' };

  const user = { id: row.UserID, username: row.Username, _x: row, _token: String(token) };
  const lock = entry[1] === 'w' ? LockService.getScriptLock() : null;
  try {
    if (lock) lock.waitLock(10000);
    return { ok: true, data: entry[0](user, args || {}) };
  } catch (err) {
    return errorReply_(err);
  } finally {
    if (lock) lock.releaseLock();
  }
}

// Messages written with fail_() are for the user. Anything else is a bug: log it, show a generic message.
function errorReply_(err) {
  if (err && err.userMessage) return { ok: false, error: err.message };
  Logger.log('Unexpected error: ' + (err && err.stack ? err.stack : err));
  return { ok: false, error: 'Something went wrong. Please try again.' };
}

function logout_(u) {
  CacheService.getScriptCache().remove(u._token);
  return true;
}

// The signed-in user's own details (never the password hash).
function me_(x) {
  const h = num_(x.HeightCm), w = num_(x.WeightKg);
  const b = bmi_(h, w);
  return {
    id: x.UserID, username: x.Username, firstName: x.FirstName, lastName: x.LastName,
    birthdate: x.Birthdate, age: ageOn_(x.Birthdate, today_()), gender: x.Gender,
    email: x.Email, contact: x.Contact, heightCm: h || null, weightKg: w || null,
    bloodType: x.BloodType, createdAt: x.CreatedAt, bmi: b, bmiStatus: bmiStatus_(b)
  };
}

// Lists and settings the page needs once after sign-in (foods, options, plan catalog, date limits).
function meta_() {
  const today = today_();
  return {
    today: today, minDate: addDays_(today, -BACKDATE_DAYS), backdateDays: BACKDATE_DAYS,
    foods: rows_('Foods').map(f => ({ id: f.FoodID, name: f.Name, group: f.Group, unit: f.Unit, calories: num_(f.Calories) }))
      .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name)),
    intensities: INTENSITIES, mealTypes: MEAL_TYPES, sleepQualities: SLEEP_QUALITIES,
    goalTypes: GOAL_TYPES, reportTypes: REPORT_TYPES, genders: GENDERS, bloodTypes: BLOOD_TYPES,
    planActivities: PLAN_ACTIVITIES, predictUnlockDays: PREDICT_UNLOCK_DAYS, predictMinDietDays: PREDICT_MIN_DIET_DAYS
  };
}

/* ========================================================================== *
 *  SHARED HANDLER HELPERS
 * ========================================================================== */

// The signed-in user's rows of a sheet (every record carries a UserID).
function mine_(name, u) {
  return rows_(name).filter(r => r.UserID === u.id);
}

// OWNERSHIP: one record by id, but only if it belongs to the signed-in user. Otherwise "not found" (never "not yours").
function owned_(name, idKey, id, u) {
  const found = rows_(name).find(r => r[idKey] === String(id) && r.UserID === u.id);
  if (!found) fail_('That record was not found.');
  return found;
}

function newestFirst_(a, b) {
  return b.Date.localeCompare(a.Date) || String(b.CreatedAt).localeCompare(String(a.CreatedAt));
}

// A record date: valid, not in the future, and not older than BACKDATE_DAYS.
function logDate_(value) {
  const date = String(value || '');
  if (!isDate_(date)) fail_('Enter a valid date.');
  const today = today_();
  if (date > today) fail_('The date cannot be in the future.');
  if (date < addDays_(today, -BACKDATE_DAYS)) {
    fail_(BACKDATE_DAYS === 0 ? 'You can only log records for today.' : 'You can log records from the last ' + BACKDATE_DAYS + ' days only.');
  }
  return date;
}

function foodMap_() {
  const map = {};
  rows_('Foods').forEach(f => { map[f.FoodID] = f; });
  return map;
}

// The user's latest recorded weight in kg (60 when none is known yet, only used for calorie estimates).
function weightOf_(userId) {
  const row = rows_('Users').find(r => r.UserID === userId);
  return (row && num_(row.WeightKg)) || 60;
}

// Weight setting: one entry per date; the profile weight always follows the newest entry.
function setWeight_(userId, date, kg) {
  const existing = rows_('WeightLog').find(r => r.UserID === userId && r.Date === date);
  if (existing) set_('WeightLog', existing._row, { WeightKg: kg });
  else add_('WeightLog', { WeightID: newId_('W'), UserID: userId, Date: date, WeightKg: kg, CreatedAt: now_() });
  syncWeight_(userId);
}
function syncWeight_(userId) {
  const mineRows = rows_('WeightLog').filter(r => r.UserID === userId).sort(newestFirst_);
  const user = rows_('Users').find(r => r.UserID === userId);
  if (user) set_('Users', user._row, { WeightKg: mineRows.length ? mineRows[0].WeightKg : '' });
}

function kcalBurned_(intensity, weightKg, minutes) {
  return round1_((MET[intensity] || 5) * weightKg * (minutes / 60));
}

/* ========================================================================== *
 *  FITNESS (activities)
 * ========================================================================== */

function activities_(u) {
  return mine_('Activities', u).sort(newestFirst_).slice(0, 400).map(r => ({
    id: r.ActID, type: r.Type, durationMin: num_(r.DurationMin), intensity: r.Intensity,
    calories: num_(r.Calories), steps: num_(r.Steps), date: r.Date, notes: r.Notes, isPlan: !!r.PlanKey
  }));
}

function addActivity_(u, a) {
  const type = clean_(a.type, 80);
  if (!type) fail_('Enter the activity, for example Walking.');
  const minutes = Number(a.durationMin);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) fail_('Duration must be a whole number of minutes from 1 to 1440.');
  if (INTENSITIES.indexOf(a.intensity) < 0) fail_('Choose an intensity.');
  const steps = a.steps === '' || a.steps == null ? 0 : Number(a.steps);
  if (!Number.isInteger(steps) || steps < 0 || steps > 200000) fail_('Steps must be a whole number from 0 to 200,000.');
  const date = logDate_(a.date);

  add_('Activities', {
    ActID: newId_('A'), UserID: u.id, Type: type, DurationMin: minutes, Intensity: a.intensity,
    Calories: kcalBurned_(a.intensity, weightOf_(u.id), minutes), Steps: steps, Date: date,
    Notes: clean_(a.notes, 255), PlanKey: '', CreatedAt: now_()
  });
  return true;
}

function deleteActivity_(u, a) {
  const row = owned_('Activities', 'ActID', a.id, u);
  if (row.PlanKey) fail_('Completed exercise-plan records cannot be deleted.');
  delRow_('Activities', row._row);
  return true;
}

/* ========================================================================== *
 *  DIET
 * ========================================================================== */

function diet_(u) {
  const foods = foodMap_();
  const rows = mine_('Diet', u).sort(newestFirst_).slice(0, 600).map(r => {
    const f = foods[r.FoodID] || {};
    return {
      id: r.DietID, foodId: r.FoodID, name: f.Name || '(food removed)', group: f.Group || 'Other', unit: f.Unit || '',
      meal: r.Meal, quantity: num_(r.Quantity), calories: num_(r.Calories), date: r.Date, notes: r.Notes
    };
  });
  const today = today_();
  const todayTotal = round1_(rows.filter(r => r.date === today).reduce((s, r) => s + r.calories, 0));
  return { today: today, rows: rows, todayTotal: todayTotal };
}

// Saves a whole list of foods at once. The page sends only food ids and quantities; calories come from the Foods sheet.
function saveMeals_(u, a) {
  const items = Array.isArray(a.items) ? a.items : [];
  if (!items.length) fail_('Add at least one food before saving.');
  if (items.length > 40) fail_('Save at most 40 foods at a time.');
  const date = logDate_(a.date || today_());
  const foods = foodMap_();

  const list = items.map(it => {
    const food = foods[String(it.foodId)];
    if (!food) fail_('A food on your list no longer exists. Refresh the page and try again.');
    const qty = Math.round(Number(it.quantity) * 100) / 100;
    if (!(qty > 0 && qty <= 50)) fail_('Each quantity must be more than 0 and at most 50.');
    if (MEAL_TYPES.indexOf(it.meal) < 0) fail_('Choose a meal type for every food.');
    return {
      DietID: newId_('D'), UserID: u.id, FoodID: food.FoodID, Meal: it.meal, Quantity: qty,
      Calories: round1_(num_(food.Calories) * qty), Date: date, Notes: clean_(it.notes, 255), CreatedAt: now_()
    };
  });
  addMany_('Diet', list);
  return { saved: list.length, calories: round1_(list.reduce((s, r) => s + r.Calories, 0)) };
}

function deleteDiet_(u, a) {
  delRow_('Diet', owned_('Diet', 'DietID', a.id, u)._row);
  return true;
}

/* ========================================================================== *
 *  SLEEP
 * ========================================================================== */

function sleep_(u) {
  return mine_('Sleep', u).sort(newestFirst_).slice(0, 400).map(r => ({
    id: r.SleepID, date: r.Date, hours: num_(r.Hours), quality: r.Quality, notes: r.Notes, status: sleepStatus_(num_(r.Hours))
  }));
}

function addSleep_(u, a) {
  const hours = Math.round(Number(a.hours) * 100) / 100;
  if (!(hours > 0 && hours <= 24)) fail_('Sleep duration must be more than 0 and at most 24 hours.');
  if (SLEEP_QUALITIES.indexOf(a.quality) < 0) fail_('Choose a sleep quality.');
  add_('Sleep', {
    SleepID: newId_('S'), UserID: u.id, Date: logDate_(a.date), Hours: hours, Quality: a.quality,
    Notes: clean_(a.notes, 255), CreatedAt: now_()
  });
  return true;
}

function deleteSleep_(u, a) {
  delRow_('Sleep', owned_('Sleep', 'SleepID', a.id, u)._row);
  return true;
}

/* ========================================================================== *
 *  WEIGHT HISTORY
 * ========================================================================== */

function weights_(u) {
  const list = mine_('WeightLog', u).sort(newestFirst_).slice(0, 400)
    .map(r => ({ id: r.WeightID, date: r.Date, weightKg: num_(r.WeightKg) }));
  return { rows: list, series: list.slice(0, 90).reverse() };
}

function addWeight_(u, a) {
  const kg = Math.round(Number(a.weightKg) * 10) / 10;
  if (!(kg >= 20 && kg <= 400)) fail_('Weight must be a number from 20 to 400 kg.');
  setWeight_(u.id, logDate_(a.date), kg);
  return true;
}

function deleteWeight_(u, a) {
  delRow_('WeightLog', owned_('WeightLog', 'WeightID', a.id, u)._row);
  syncWeight_(u.id);
  return true;
}

/* ========================================================================== *
 *  DASHBOARD
 * ========================================================================== */

function dashboard_(u) {
  const today = today_();
  const week = addDays_(today, -6);
  const fortnight = addDays_(today, -13);
  const foods = foodMap_();
  const acts = mine_('Activities', u);
  const sleeps = mine_('Sleep', u);
  const meals = mine_('Diet', u);

  const byDay = {};
  acts.filter(r => r.Date >= fortnight).forEach(r => {
    const d = byDay[r.Date] || (byDay[r.Date] = { date: r.Date, minutes: 0, calories: 0 });
    d.minutes += num_(r.DurationMin); d.calories += num_(r.Calories);
  });
  const activityDays = Object.keys(byDay).sort().map(k => byDay[k]);
  const week7 = activityDays.filter(d => d.date >= week);

  const sleepByDay = {};
  sleeps.filter(r => r.Date >= fortnight).forEach(r => { sleepByDay[r.Date] = (sleepByDay[r.Date] || 0) + num_(r.Hours); });
  const sleepDays = Object.keys(sleepByDay).sort().map(k => ({ date: k, hours: round1_(sleepByDay[k]) }));
  const latestSleep = sleepDays.length ? sleepDays[sleepDays.length - 1].hours : null;

  const groups = {};
  meals.filter(r => r.Date >= week).forEach(r => {
    const g = (foods[r.FoodID] || {}).Group || 'Other';
    groups[g] = (groups[g] || 0) + num_(r.Calories);
  });
  const dietGroups = Object.keys(groups).map(k => ({ group: k, calories: round1_(groups[k]) })).sort((x, y) => y.calories - x.calories);

  const recent = []
    .concat(acts.map(r => ({ kind: 'activity', label: r.Type, detail: num_(r.DurationMin) + ' min', date: r.Date, at: r.CreatedAt })))
    .concat(meals.map(r => ({ kind: 'diet', label: 'Meal: ' + ((foods[r.FoodID] || {}).Name || 'food'), detail: num_(r.Calories) + ' kcal', date: r.Date, at: r.CreatedAt })))
    .concat(sleeps.map(r => ({ kind: 'sleep', label: 'Sleep', detail: num_(r.Hours) + ' hrs', date: r.Date, at: r.CreatedAt })))
    .sort((x, y) => y.date.localeCompare(x.date) || String(y.at).localeCompare(String(x.at)))
    .slice(0, 7);

  const me = me_(rows_('Users').find(r => r.UserID === u.id));
  return {
    today: today, me: me,
    activity7: week7, activity14: activityDays, sleep14: sleepDays, dietGroups: dietGroups, recent: recent,
    activityMinutes7: Math.round(week7.reduce((s, d) => s + d.minutes, 0)),
    activityCalories7: round1_(week7.reduce((s, d) => s + d.calories, 0)),
    activeDays7: week7.length,
    latestSleep: latestSleep, latestSleepStatus: sleepStatus_(latestSleep)
  };
}

/* ========================================================================== *
 *  WEIGHT ESTIMATE
 * ========================================================================== */

// Estimated calories the body uses per day WITHOUT logged exercise: Mifflin-St Jeor resting energy x 1.2.
// For "Other" / "Prefer not to say" the average of the male and female constants is used. null if the profile is incomplete.
function maintenance_(gender, birthdate, heightCm, weightKg, onDate) {
  if (!isDate_(birthdate) || !(heightCm > 0) || !(weightKg > 0)) return null;
  const age = ageOn_(birthdate, onDate || today_());
  const offset = gender === 'Male' ? 5 : gender === 'Female' ? -161 : -78;
  return (10 * weightKg + 6.25 * heightCm - 5 * age + offset) * ACTIVITY_FACTOR;
}

// Returns { net, change } for the window, or null when there is not enough data. Intake is averaged over the days
// meals were logged (forgotten days do not count as "ate nothing"); exercise is averaged over the whole window.
function estimate_(dietTotal, dietDays, activityBurn, maintenanceDaily, windowDays) {
  windowDays = windowDays || PREDICT_WINDOW_DAYS;
  if (!maintenanceDaily || dietDays < PREDICT_MIN_DIET_DAYS) return null;
  const net = (dietTotal / dietDays - maintenanceDaily - activityBurn / windowDays) * windowDays;
  return { net: net, change: net / KCAL_PER_KG };
}

function prediction_(u) {
  const today = today_();
  const row = rows_('Users').find(r => r.UserID === u.id);
  const createdOn = Utilities.formatDate(new Date(row.CreatedAt), tz_(), 'yyyy-MM-dd');
  const accountDays = daysBetween_(createdOn, today);
  const available = accountDays >= PREDICT_UNLOCK_DAYS;
  const since = addDays_(today, -(PREDICT_WINDOW_DAYS - 1));
  const foods = foodMap_();

  const meals = mine_('Diet', u).filter(r => r.Date >= since && r.Date <= today);
  const dietTotal = meals.reduce((s, r) => s + num_(r.Calories), 0);
  const dietDays = Object.keys(meals.reduce((m, r) => { m[r.Date] = 1; return m; }, {})).length;
  const acts = mine_('Activities', u).filter(r => r.Date >= since && r.Date <= today);
  const burn = acts.reduce((s, r) => s + num_(r.Calories), 0);
  const minutes = acts.reduce((s, r) => s + num_(r.DurationMin), 0);
  const sleeps = mine_('Sleep', u).filter(r => r.Date >= since && r.Date <= today);
  const sleepAvg = sleeps.length ? round1_(sleeps.reduce((s, r) => s + num_(r.Hours), 0) / sleeps.length) : null;

  const weight = num_(row.WeightKg), height = num_(row.HeightCm);
  const maintenance = maintenance_(row.Gender, row.Birthdate, height, weight, today);
  const est = available ? estimate_(dietTotal, dietDays, burn, maintenance) : null;

  let note = '';
  if (!available) note = 'The estimate unlocks ' + PREDICT_UNLOCK_DAYS + ' days after you create your account (' + (PREDICT_UNLOCK_DAYS - accountDays) + ' more days).';
  else if (!weight || !height) note = 'Add your height and weight on the Profile page to see a weight estimate.';
  else if (!est) note = 'Log meals on at least ' + PREDICT_MIN_DIET_DAYS + ' of the last ' + PREDICT_WINDOW_DAYS + ' days for a reliable estimate (you have ' + dietDays + ').';

  // What really happened: first and last recorded weight inside the window.
  const wlog = mine_('WeightLog', u).filter(r => r.Date >= since && r.Date <= today).sort((x, y) => x.Date.localeCompare(y.Date));
  const actual = wlog.length >= 2
    ? { kg: round1_(num_(wlog[wlog.length - 1].WeightKg) - num_(wlog[0].WeightKg)), from: wlog[0].Date, to: wlog[wlog.length - 1].Date }
    : null;

  const groups = {};
  meals.forEach(r => { const g = (foods[r.FoodID] || {}).Group || 'Other'; groups[g] = (groups[g] || 0) + num_(r.Calories); });

  return {
    accountDays: accountDays, unlockDays: PREDICT_UNLOCK_DAYS, available: available, ready: !!est, note: note,
    currentWeight: weight || null,
    projectedChange: est ? round1_(est.change) : null,
    projectedWeight: est ? round1_(weight + est.change) : null,
    netCalories: est ? Math.round(est.net) : null,
    maintenanceDaily: maintenance ? Math.round(maintenance) : null,
    avgIntake: dietDays ? Math.round(dietTotal / dietDays) : null,
    avgBurn: Math.round(burn / PREDICT_WINDOW_DAYS),
    dietDays: dietDays, dietTotal: Math.round(dietTotal), activityBurn: Math.round(burn), activityMinutes: Math.round(minutes),
    sleepAvg: sleepAvg, actual: actual, suggestions: foodSuggestions_(groups)
  };
}

function foodSuggestions_(groups) {
  const v = g => groups[g] || 0;
  const out = [];
  if (v('Protein') === 0) out.push('No protein is present in the selected records. Consider logging protein foods when eaten.');
  if (v('Carbs') === 0) out.push('No carbohydrate foods are present in the selected records.');
  if (v('Veggies') === 0) out.push('No vegetable calories are present in the selected records; consider logging vegetables when eaten.');
  if (v('Sweets') > Math.max(v('Veggies'), 1)) out.push('Logged sweets are higher than logged vegetables. Review the balance of your food groups.');
  if (!out.length) out.push('Your logged food groups currently contain a mix of categories. Continue recording meals for a clearer weekly pattern.');
  return out;
}

/* ========================================================================== *
 *  GOALS
 * ========================================================================== */

// A goal whose end date has passed counts as Completed. This is worked out when the goal is read; nothing is
// written just because someone looked at the page.
function goalStatus_(g, today) {
  return g.Status === 'Active' && today > g.End ? 'Completed' : g.Status;
}

function goals_(u) {
  const today = today_();
  const updates = mine_('GoalUpdates', u);
  return mine_('Goals', u).sort((x, y) => x.End.localeCompare(y.End) || x.Start.localeCompare(y.Start)).map(g => {
    const mineUpdates = updates.filter(x => x.GoalID === g.GoalID).sort(newestFirst_);
    const total = round1_(mineUpdates.reduce((s, x) => s + num_(x.Progress), 0));
    const target = num_(g.Target);
    const percent = target > 0 ? Math.min(100, Math.round(total / target * 100)) : 0;
    const status = goalStatus_(g, today);
    return {
      id: g.GoalID, type: g.Type, title: g.Title, activityType: g.ActivityType, target: target || null, unit: g.Unit,
      description: g.Description, start: g.Start, end: g.End, status: status,
      progress: total, percent: percent, updateCount: mineUpdates.length, lastUpdate: mineUpdates.length ? mineUpdates[0].Date : '',
      canUpdate: status === 'Active' && g.Start <= today,
      performance: status === 'Completed'
        ? (target > 0 ? 'Recorded ' + total + ' / ' + target + ' ' + g.Unit + ' (' + percent + '% of target).'
          : 'Goal period ended with ' + mineUpdates.length + ' progress update(s).')
        : '',
      recentUpdates: mineUpdates.slice(0, 5).map(x => ({ id: x.UpdateID, date: x.Date, progress: num_(x.Progress), note: x.Note }))
    };
  });
}

function addGoal_(u, a) {
  const title = clean_(a.title, 150);
  if (!title) fail_('Give the goal a title.');
  if (GOAL_TYPES.indexOf(a.type) < 0) fail_('Choose a goal type.');
  if (!isDate_(a.start) || !isDate_(a.end)) fail_('Enter valid start and end dates.');
  if (a.end < a.start) fail_('End date must not be earlier than the start date.');
  let target = '';
  if (a.target !== '' && a.target != null) {
    const t = Number(a.target);
    if (!(t >= 0 && t <= 99999999)) fail_('Target value must be a number of 0 or more.');
    target = t;
  }
  add_('Goals', {
    GoalID: newId_('G'), UserID: u.id, Type: a.type, Title: title, ActivityType: clean_(a.activityType, 80),
    Target: target, Unit: clean_(a.unit, 40), Description: clean_(a.description, 255),
    Start: a.start, End: a.end, Status: 'Active', CreatedAt: now_()
  });
  return true;
}

function updateGoal_(u, a) {
  const g = owned_('Goals', 'GoalID', a.id, u);
  const today = today_();
  if (goalStatus_(g, today) !== 'Active') fail_('This goal period has ended and can no longer be updated.');
  const date = String(a.date || '');
  if (!isDate_(date)) fail_('Enter a valid date.');
  if (date < g.Start || date > g.End) fail_('The date must be inside the goal period (' + g.Start + ' to ' + g.End + ').');
  if (date > today) fail_('The date cannot be in the future.');
  const progress = Number(a.progress);
  if (!(progress >= 0 && progress <= 99999999)) fail_('Progress must be a number of 0 or more.');
  add_('GoalUpdates', {
    UpdateID: newId_('P'), GoalID: g.GoalID, UserID: u.id, Date: date,
    Progress: Math.round(progress * 100) / 100, Note: clean_(a.note, 255), CreatedAt: now_()
  });
  return true;
}

function deleteGoal_(u, a) {
  const g = owned_('Goals', 'GoalID', a.id, u);
  keepRows_('GoalUpdates', r => r.GoalID !== g.GoalID);
  delRow_('Goals', g._row);
  return true;
}

/* ========================================================================== *
 *  EXERCISE PLANS
 * ========================================================================== */

function plans_(u, a) {
  const selected = PLAN_ACTIVITIES.indexOf(a.activity) > -1 ? a.activity : '';
  const done = {};
  const history = mine_('PlanProgress', u).sort((x, y) => String(y.CompletedAt).localeCompare(String(x.CompletedAt)));
  history.forEach(r => { done[r.PlanKey] = true; });

  let levels = [];
  if (selected) {
    let previousDone = true;   // the first level of an activity is never locked
    levels = planLevels_(selected).map(p => {
      const item = Object.assign({}, p, { completed: !!done[p.key], locked: !previousDone });
      previousDone = !!done[p.key];
      return item;
    });
  }
  return {
    activities: PLAN_ACTIVITIES, selected: selected, levels: levels,
    history: history.slice(0, 100).map(r => {
      const p = r.PlanKey.split('|');
      return { key: r.PlanKey, activity: p[0], mode: p[1], level: Number(p[2]), completedAt: r.CompletedAt, note: r.Note };
    })
  };
}

function completePlan_(u, a) {
  const key = String(a.key || '');
  const activity = key.split('|')[0];
  if (PLAN_ACTIVITIES.indexOf(activity) < 0) fail_('Exercise plan level not found.');
  const levels = planLevels_(activity);
  const index = levels.findIndex(p => p.key === key);
  if (index < 0) fail_('Exercise plan level not found.');

  const done = {};
  mine_('PlanProgress', u).forEach(r => { done[r.PlanKey] = true; });
  if (done[key]) fail_('This plan level is already completed.');
  if (index > 0 && !done[levels[index - 1].key]) fail_('Complete the previous exercise-plan level before advancing.');

  const plan = levels[index];
  add_('PlanProgress', { ProgressID: newId_('L'), UserID: u.id, PlanKey: key, CompletedAt: now_(), Note: clean_(a.note, 255) });
  add_('Activities', {
    ActID: newId_('A'), UserID: u.id, Type: plan.activity, DurationMin: plan.durationMin, Intensity: plan.intensity,
    Calories: kcalBurned_(plan.intensity, weightOf_(u.id), plan.durationMin), Steps: 0, Date: today_(),
    Notes: 'Exercise Plan: ' + plan.mode + ' Level ' + plan.level, PlanKey: key, CreatedAt: now_()
  });
  return true;
}

/* ========================================================================== *
 *  REPORTS / FEEDBACK
 * ========================================================================== */

function reports_(u) {
  return mine_('Reports', u).sort((x, y) => String(y.CreatedAt).localeCompare(String(x.CreatedAt))).slice(0, 100)
    .map(r => ({ id: r.ReportID, type: r.Type, subject: r.Subject, message: r.Message, status: r.Status, at: r.CreatedAt }));
}

function sendReport_(u, a) {
  const subject = clean_(a.subject, 150);
  const message = clean_(a.message, 2000);
  if (REPORT_TYPES.indexOf(a.type) < 0) fail_('Choose Report or Feedback.');
  if (!subject || !message) fail_('Subject and message are required.');
  // At most 10 messages per user in any 6-hour window (CacheService cannot remember longer than 6 hours).
  const cache = CacheService.getScriptCache();
  const key = 'rpt:' + u.id + ':' + Math.floor(Date.now() / 21600000);
  const sent = Number(cache.get(key) || 0);
  if (sent >= 10) fail_('You have sent many messages recently. Please try again in a few hours.');
  cache.put(key, String(sent + 1), 21600);
  add_('Reports', { ReportID: newId_('R'), UserID: u.id, Type: a.type, Subject: subject, Message: message, Status: 'Submitted', CreatedAt: now_() });
  return true;
}

/* ========================================================================== *
 *  ACCOUNT
 * ========================================================================== */

function updateProfile_(u, a) {
  const row = rows_('Users').find(r => r.UserID === u.id);
  const email = clean_(a.email, 150).toLowerCase();
  const contact = String(a.contact || '').trim();
  if (!emailOk_(email)) fail_('Enter a valid email address.');
  if (!phoneOk_(contact)) fail_('Mobile number must contain exactly 11 digits and start with 09.');
  if (rows_('Users').some(r => r.UserID !== u.id && r.Email.toLowerCase() === email)) fail_('That email address is already used by another account.');

  let height = '';
  if (a.heightCm !== '' && a.heightCm != null) {
    height = Number(a.heightCm);
    if (!(height >= 50 && height <= 260)) fail_('Height must be a number from 50 to 260 cm.');
  }
  const bloodType = a.bloodType || '';
  if (bloodType && BLOOD_TYPES.indexOf(bloodType) < 0) fail_('Choose a valid blood type.');

  let weight = null;
  if (a.weightKg !== '' && a.weightKg != null) {
    weight = Math.round(Number(a.weightKg) * 10) / 10;
    if (!(weight >= 20 && weight <= 400)) fail_('Weight must be a number from 20 to 400 kg.');
  }

  set_('Users', row._row, { Email: email, Contact: contact, HeightCm: height, BloodType: bloodType });
  // A changed weight becomes today's entry in the weight history (the history is the single source of truth).
  if (weight !== null && weight !== num_(row.WeightKg)) setWeight_(u.id, today_(), weight);
  return me_(rows_('Users').find(r => r.UserID === u.id));
}

// Too many wrong "current password" answers lock account changes for a while.
function checkCurrentPassword_(u, current, tryKey) {
  const cache = CacheService.getScriptCache();
  const tries = Number(cache.get(tryKey) || 0);
  if (tries >= 5) fail_('Too many wrong attempts. Please wait a few minutes and try again.');
  const row = rows_('Users').find(r => r.UserID === u.id);
  if (!current) fail_('Enter your current password to confirm the change.');
  if (!sameText_(row.Hash, hash_(String(current), row.Salt))) {
    cache.put(tryKey, String(tries + 1), 600);
    fail_('Your current password is not correct.');
  }
  cache.remove(tryKey);
  return row;
}

function updateAccount_(u, a) {
  const username = clean_(a.username, 50);
  const password = String(a.password || '');
  if (!/^[A-Za-z0-9_.-]{3,50}$/.test(username)) fail_('Username needs 3-50 letters, numbers, dots, dashes or underscores.');
  const row0 = rows_('Users').find(r => r.UserID === u.id);
  const usernameChanged = username !== row0.Username;
  if (!usernameChanged && !password) fail_('There is nothing to change.');

  const row = checkCurrentPassword_(u, a.current, 'pwtry:' + u.id);
  if (rows_('Users').some(r => r.UserID !== u.id && r.Username.toLowerCase() === username.toLowerCase())) fail_('That username is taken.');

  const changes = { Username: username };
  if (password) {
    if (password.length < 8) fail_('Password needs at least 8 characters.');
    if (password.length > 100) fail_('Password is too long.');
    if (password !== String(a.again || '')) fail_('The new passwords do not match.');
    if (password === String(a.current)) fail_('Your new password must be different from the current one.');
    if (password.toLowerCase() === username.toLowerCase()) fail_('Password must be different from the username.');
    changes.Salt = Utilities.getUuid();
    changes.Hash = hash_(password, changes.Salt);
  }
  set_('Users', row._row, changes);

  // A new password signs out every other device. This device's token is re-issued so it stays signed in.
  if (password) {
    const epoch = bumpEpoch_(u.id);
    CacheService.getScriptCache().put(u._token, u.id + '|' + epoch, TOKEN_SECONDS);
  }
  if (usernameChanged) log_({ id: u.id, username: username }, 'Changed their username');
  if (password) log_({ id: u.id, username: username }, 'Changed their password and signed out other devices');
  return me_(rows_('Users').find(r => r.UserID === u.id));
}

// Erases every row that belongs to the user, in every sheet, then the account itself.
function purgeUser_(userId) {
  ['Activities', 'Diet', 'Sleep', 'WeightLog', 'Goals', 'GoalUpdates', 'PlanProgress', 'Reports', 'ActivityLog']
    .forEach(name => keepRows_(name, r => r.UserID !== userId));
  const row = rows_('Users').find(r => r.UserID === userId);
  if (row) delRow_('Users', row._row);
  PropertiesService.getScriptProperties().deleteProperty('EP:' + userId);
}

function deleteAccount_(u, a) {
  checkCurrentPassword_(u, a.current, 'deltry:' + u.id);
  purgeUser_(u.id);
  CacheService.getScriptCache().remove(u._token);
  log_({ id: '', username: '' }, 'An account was deleted');   // no name or id is kept
  return true;
}

// Everything that belongs to the signed-in user, for download.
function exportData_(u) {
  const updates = mine_('GoalUpdates', u);
  log_(u, 'Exported their data');
  return {
    app: APP, exportedAt: now_(),
    profile: me_(rows_('Users').find(r => r.UserID === u.id)),
    weights: mine_('WeightLog', u).map(r => ({ date: r.Date, weightKg: num_(r.WeightKg) })),
    activities: activities_(u), diet: diet_(u).rows, sleep: sleep_(u),
    goals: goals_(u).map(g => Object.assign({}, g, { updates: updates.filter(x => x.GoalID === g.id).map(x => ({ date: x.Date, progress: num_(x.Progress), note: x.Note })) })),
    plans: plans_(u, {}).history, reports: reports_(u)
  };
}

/* ========================================================================== *
 *  HELPERS
 * ========================================================================== */

// Throws a message that is safe to show to the user (see errorReply_).
function fail_(message) {
  const e = new Error(message);
  e.userMessage = true;
  throw e;
}

// Trims text, collapses spaces and cuts it to a maximum length. Use on anything typed by a user before saving.
function clean_(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max || 120);
}
function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function round1_(n) { return Math.round(n * 10) / 10; }
function newId_(prefix) { return prefix + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase(); }

function emailOk_(v) {
  const s = String(v || '');
  return /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,}$/.test(s) && s.indexOf('..') < 0 && s.length <= 150;
}
function phoneOk_(v) { return /^09\d{9}$/.test(String(v || '')); }

function bmi_(heightCm, weightKg) {
  if (!(heightCm > 0) || !(weightKg > 0)) return null;
  const m = heightCm / 100;
  return round1_(weightKg / (m * m));
}
function bmiStatus_(b) {
  if (b === null || b === undefined) return 'No data';
  return b < 18.5 ? 'Underweight' : b < 25 ? 'Normal' : b < 30 ? 'Overweight' : 'Obese';
}
function sleepStatus_(hours) {
  if (hours === null || hours === undefined) return 'No data';
  return hours < 7 ? 'Insufficient' : hours > 9 ? 'Excessive' : 'Adequate';
}

// ---------- dates (text 'yyyy-MM-dd' in the script's time zone) ----------
function tz_() { return Session.getScriptTimeZone(); }
function today_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }
function now_() { return new Date().toISOString(); }
function addDays_(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && addDays_(s, 0) === s; }
function daysBetween_(fromIso, toIso) {
  return Math.round((new Date(toIso + 'T00:00:00Z') - new Date(fromIso + 'T00:00:00Z')) / 86400000);
}
function ageOn_(birth, onIso) {
  if (!isDate_(birth)) return 0;
  const b = birth.split('-').map(Number), o = onIso.split('-').map(Number);
  return o[0] - b[0] - ((o[1] < b[1] || (o[1] === b[1] && o[2] < b[2])) ? 1 : 0);
}

// ---------- passwords ----------
// Salted SHA-256 of a password. Passwords are never stored as plain text. (Apps Script has no slower, purpose-built
// password hash such as bcrypt, so password length and the sign-in lockout matter more here.)
function hash_(password, salt) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + password));
}
// Compares two texts in the same time whatever they contain.
function sameText_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Spreadsheet formula injection: text that starts with = + - @ is saved with a leading apostrophe and shown without it.
function safe_(v) {
  return (typeof v === 'string' && /^[=+\-@]/.test(v) && !/^[+-]?\d+(\.\d+)?$/.test(v)) ? "'" + v : v;
}
function unsafe_(v) { return typeof v === 'string' ? v.replace(/^'([=+\-@])/, '$1') : v; }

/* ========================================================================== *
 *  DATA ACCESS (Google Sheets) — memory + cache
 *  1. Per-run memory: a sheet is read once per request, not once per call.
 *  2. CacheService (shared, 10 min) for the small, hot sheets (Users, Settings, Foods).
 *  Every write goes through add_/addMany_/set_/keepRows_/delRow_, which drop the matching entries.
 * ========================================================================== */
const MEMO = { rows: {}, ss: null, sheets: {} };
const SHARED_CACHE = ['Users', 'Settings', 'Foods'];

function drop_(name) {
  delete MEMO.rows[name];
  if (SHARED_CACHE.indexOf(name) > -1) CacheService.getScriptCache().remove('rows:' + name);
}

function ss_() {
  if (!MEMO.ss) MEMO.ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SS'));
  return MEMO.ss;
}

function sh_(name) {
  if (MEMO.sheets[name] === undefined) MEMO.sheets[name] = ss_().getSheetByName(name);
  if (!MEMO.sheets[name]) throw new Error('Sheet "' + name + '" is missing. Run setup() from the Apps Script editor.');
  return MEMO.sheets[name];
}

// Reads a sheet into an array of objects (each with its sheet row in `_row`). The objects are copies.
function rows_(name) {
  if (!MEMO.rows[name]) {
    const cache = CacheService.getScriptCache();
    const shared = SHARED_CACHE.indexOf(name) > -1;
    let list = null;

    if (shared) {
      try { const hit = cache.get('rows:' + name); if (hit) list = JSON.parse(hit); } catch (e) { list = null; }
    }
    if (!list) {
      const values = sh_(name).getDataRange().getValues();
      const headers = values.shift().map(String);
      list = values.map((row, i) => {
        const obj = { _row: i + 2 };
        headers.forEach((key, j) => {
          const cell = row[j];
          obj[key] = cell instanceof Date ? Utilities.formatDate(cell, tz_(), 'yyyy-MM-dd') : unsafe_(String(cell));
        });
        return obj;
      }).filter(o => headers.some(h => o[h] !== ''));
      if (shared) {
        try { const json = JSON.stringify(list); if (json.length < 90000) cache.put('rows:' + name, json, 600); } catch (e) { /* too big or busy: skip */ }
      }
    }
    MEMO.rows[name] = list;
  }
  return MEMO.rows[name].map(r => Object.assign({}, r));
}

// Appends rows from objects { Header: value }. The cells are set to plain text first, so a date or a phone number
// is never converted by the spreadsheet.
function addMany_(name, list) {
  if (!list.length) return;
  const sheet = sh_(name);
  const headers = SHEETS[name];
  const values = list.map(o => headers.map(k => o[k] === undefined ? '' : safe_(o[k])));
  const start = sheet.getLastRow() + 1;
  const end = start + values.length - 1;
  if (end > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), end - sheet.getMaxRows());
  const range = sheet.getRange(start, 1, values.length, headers.length);
  range.setNumberFormat('@');
  range.setValues(values);
  drop_(name);
}
function add_(name, obj) { addMany_(name, [obj]); }

// Changes cells of an existing row: set_(sheetName, rowNumber, { Header: newValue }).
function set_(name, row, changes) {
  const sheet = sh_(name);
  const headers = SHEETS[name];
  const range = sheet.getRange(row, 1, 1, headers.length);
  const values = range.getValues()[0];
  Object.keys(changes).forEach(key => {
    const col = headers.indexOf(key);
    if (col >= 0 && changes[key] !== undefined) values[col] = safe_(changes[key]);
  });
  range.setNumberFormat('@');
  range.setValues([values]);
  drop_(name);
}

function delRow_(name, row) {
  sh_(name).deleteRow(row);
  drop_(name);
}

// Keeps only the rows for which keep(row) is true, rewriting the sheet body in one go (used to erase many rows).
function keepRows_(name, keep) {
  const all = rows_(name);
  const kept = all.filter(keep);
  if (kept.length === all.length) return 0;
  const sheet = sh_(name);
  const headers = SHEETS[name];
  const last = sheet.getLastRow();
  if (last > 1) sheet.getRange(2, 1, last - 1, headers.length).clearContent();
  if (kept.length) {
    const range = sheet.getRange(2, 1, kept.length, headers.length);
    range.setNumberFormat('@');
    range.setValues(kept.map(r => headers.map(k => safe_(r[k]))));
  }
  drop_(name);
  return all.length - kept.length;
}

function setting_(key) {
  const row = rows_('Settings').find(x => x.Key === key);
  return row ? row.Value : '';
}
function putSetting_(key, value) {
  const row = rows_('Settings').find(x => x.Key === key);
  if (row) set_('Settings', row._row, { Value: value });
  else add_('Settings', { Key: key, Value: value });
}

// Appends one line to the ActivityLog sheet. Never lets a logging problem break the action.
function log_(who, change) {
  try {
    add_('ActivityLog', { LogID: newId_('L'), Timestamp: now_(), UserID: who.id || '', Username: who.username || '', Change: change });
  } catch (err) { /* ignore */ }
}

/* ========================================================================== *
 *  DEMO ACCOUNT (for the portfolio)
 *  Run seedDemo() once from the editor after setup(). Password for both: demo12345
 *    newuser - a first-day account with no records
 *    demo    - three months of made-up records, so every page and chart has something to show
 *  removeDemo() erases both.
 *  Never reuse a real password on the demo account.
 * ========================================================================== */
const DEMO_USER = 'demo';
const DEMO_PASSWORD = 'demo12345';
const DEMO_DAYS = 90;              // about three months of history
const NEW_USER = 'newuser';         // same password; an account with nothing in it, to show the first-day screens
const NEW_EMAIL = 'new@example.com';

function seedDemo() {
  ownerOnly_();
  if (!rows_('Users').some(r => r.Username === NEW_USER)) {
    const newSalt = Utilities.getUuid();
    add_('Users', {
      UserID: newId_('U'), Username: NEW_USER, Hash: hash_(DEMO_PASSWORD, newSalt), Salt: newSalt, FirstName: 'Alex', LastName: 'Newcomer',
      Birthdate: addDays_(today_(), -365 * 22 - 40), Gender: 'Female', Email: NEW_EMAIL, Contact: '09170000001',
      HeightCm: '', WeightKg: '', BloodType: '', Active: 'YES', CreatedAt: now_(), TermsAt: now_()
    });
  }
  if (rows_('Users').some(r => r.Username === DEMO_USER)) { Logger.log('The demo account already exists.'); return; }
  const today = today_();
  const id = newId_('U');
  const salt = Utilities.getUuid();
  const created = new Date(Date.now() - (DEMO_DAYS + 2) * 86400000).toISOString();
  add_('Users', {
    UserID: id, Username: DEMO_USER, Hash: hash_(DEMO_PASSWORD, salt), Salt: salt, FirstName: 'Demo', LastName: 'User',
    Birthdate: addDays_(today, -365 * 24 - 100), Gender: 'Male', Email: 'demo@example.com', Contact: '09170000000',
    HeightCm: 172, WeightKg: 68, BloodType: 'O+', Active: 'YES', CreatedAt: created, TermsAt: created
  });

  // small repeatable "random" numbers so the sample data looks natural but is the same every time
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const foods = {};
  rows_('Foods').forEach(f => { foods[f.Name] = f; });
  // two menus on alternate days
  const menus = [
    [['Breakfast', 'Oatmeal', 1.5], ['Breakfast', 'Banana', 1], ['Lunch', 'White Rice', 2], ['Lunch', 'Chicken Breast', 2], ['Dinner', 'Brown Rice', 1.5], ['Dinner', 'Salad', 2]],
    [['Breakfast', 'Bread', 4], ['Breakfast', 'Milk', 1.5], ['Lunch', 'White Rice', 2], ['Lunch', 'Fish', 2], ['Dinner', 'Mixed Vegetables', 2], ['Snack', 'Yogurt', 1.5]]
  ];
  const types = ['Walking', 'Jogging', 'Cycling', 'Home Workout', 'Badminton'];
  const diet = [], acts = [], sleeps = [], weights = [];

  for (let back = DEMO_DAYS - 1; back >= 0; back--) {
    const date = addDays_(today, -back);
    if (back % 9 !== 4) {   // a few days without any meals logged
      menus[back % 2].forEach(m => {
        const f = foods[m[1]];
        if (!f) return;
        const qty = Math.round(m[2] * (0.9 + rnd() * 0.25) * 100) / 100;
        diet.push({ DietID: newId_('D'), UserID: id, FoodID: f.FoodID, Meal: m[0], Quantity: qty,
          Calories: round1_(num_(f.Calories) * qty), Date: date, Notes: '', CreatedAt: date + 'T12:00:00.000Z' });
      });
    }
    if (back % 7 !== 0 && rnd() > 0.2) {
      const intensity = INTENSITIES[Math.floor(rnd() * 3)];
      const minutes = 20 + Math.floor(rnd() * 5) * 10;
      acts.push({ ActID: newId_('A'), UserID: id, Type: types[Math.floor(rnd() * types.length)], DurationMin: minutes,
        Intensity: intensity, Calories: kcalBurned_(intensity, 68, minutes), Steps: Math.floor(rnd() * 5000), Date: date,
        Notes: '', PlanKey: '', CreatedAt: date + 'T10:00:00.000Z' });
    }
    sleeps.push({ SleepID: newId_('S'), UserID: id, Date: date, Hours: round1_(5.5 + rnd() * 3.5),
      Quality: SLEEP_QUALITIES[1 + Math.floor(rnd() * 3)], Notes: '', CreatedAt: date + 'T06:00:00.000Z' });
    if (back % 5 === 0) {
      weights.push({ WeightID: newId_('W'), UserID: id, Date: date, WeightKg: round1_(68 + back * 0.03 + (rnd() - 0.5) * 0.3),
        CreatedAt: date + 'T07:00:00.000Z' });
    }
  }
  addMany_('Diet', diet); addMany_('Activities', acts); addMany_('Sleep', sleeps); addMany_('WeightLog', weights);

  add_('Goals', { GoalID: newId_('G'), UserID: id, Type: 'Fitness', Title: 'Exercise 150 minutes this month', ActivityType: 'Any',
    Target: 150, Unit: 'minutes', Description: '', Start: addDays_(today, -10), End: addDays_(today, 20), Status: 'Active', CreatedAt: now_() });
  add_('Goals', { GoalID: newId_('G'), UserID: id, Type: 'Diet', Title: 'Eat vegetables every day', ActivityType: '',
    Target: 14, Unit: 'days', Description: 'Log a vegetable serving daily', Start: addDays_(today, -30), End: addDays_(today, -2), Status: 'Active', CreatedAt: now_() });
  PLAN_ACTIVITIES.slice(0, 1).forEach(activity => {
    planLevels_(activity).slice(0, 2).forEach((p, i) => {
      add_('PlanProgress', { ProgressID: newId_('L'), UserID: id, PlanKey: p.key, CompletedAt: addDays_(today, -20 + i) + 'T09:00:00.000Z', Note: '' });
      add_('Activities', { ActID: newId_('A'), UserID: id, Type: p.activity, DurationMin: p.durationMin, Intensity: p.intensity,
        Calories: kcalBurned_(p.intensity, 68, p.durationMin), Steps: 0, Date: addDays_(today, -20 + i),
        Notes: 'Exercise Plan: ' + p.mode + ' Level ' + p.level, PlanKey: p.key, CreatedAt: addDays_(today, -20 + i) + 'T09:00:00.000Z' });
    });
  });
  // earlier, finished goals with their progress, so three months of history shows on the Goals page too
  [['Fitness', 'Walk 300 minutes', 300, 'minutes', -85, -56, 80], ['Fitness', 'Cycle 200 minutes', 200, 'minutes', -55, -26, 45]].forEach(g => {
    const goalId = newId_('G');
    add_('Goals', { GoalID: goalId, UserID: id, Type: g[0], Title: g[1], ActivityType: '', Target: g[2], Unit: g[3], Description: '',
      Start: addDays_(today, g[4]), End: addDays_(today, g[5]), Status: 'Active', CreatedAt: now_() });
    for (let week = 0; week < 4; week++) {
      add_('GoalUpdates', { UpdateID: newId_('P'), GoalID: goalId, UserID: id, Date: addDays_(today, g[4] + 6 + week * 7), Progress: g[6], Note: '', CreatedAt: now_() });
    }
  });
  syncWeight_(id);
  Logger.log('Sample accounts ready: ' + NEW_USER + ' and ' + DEMO_USER + ', password ' + DEMO_PASSWORD);
}

function removeDemo() {
  ownerOnly_();
  const fresh = rows_('Users').find(r => r.Username === NEW_USER && r.Email === NEW_EMAIL);
  if (fresh) purgeUser_(fresh.UserID);
  const row = rows_('Users').find(r => r.Username === DEMO_USER);
  if (row) purgeUser_(row.UserID);
  Logger.log(row || fresh ? 'Sample accounts removed.' : 'There are no sample accounts.');
}
