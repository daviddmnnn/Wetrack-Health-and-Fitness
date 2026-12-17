"""
Browser test of the WeTrack page against the real code.gs (running inside the Node harness).
Run from the project folder:   python3 tests/e2e.py
Needs: Node, Python with Playwright and a Chromium. Screenshots are written to ./tests/shots.
"""
import json, os, subprocess, sys
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8097
URL = f"http://localhost:{PORT}/"
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)

results = []
def step(name):
    def deco(fn):
        try:
            fn()
            results.append((name, True, ""))
            print("  PASS", name)
        except Exception as e:
            results.append((name, False, f"{type(e).__name__}: {e}"))
            print("  FAIL", name, "->", ((str(e) or repr(e)).splitlines() or [repr(e)])[0][:220])
            try: page.screenshot(path=os.path.join(SHOTS, "FAIL-" + name[:30].replace(" ", "_") + ".png"))
            except Exception: pass
        return fn
    return deco

def expect_toast(text, timeout=5000):
    """Waits until the toast shows this text. (An older toast may still be on screen for a moment.)"""
    page.wait_for_function(
        "t => { const e = document.getElementById('toast'); return e.style.display === 'flex' && e.innerText.includes(t); }",
        arg=text, timeout=timeout)
    return True

def is_mobile():
    return page.viewport_size["width"] <= 900

TAB = {"Dashboard": "Home", "Fitness": "Fitness", "Diet": "Diet", "Sleep": "Sleep"}
def open_page(label):
    """Opens an app page the way a person would: sidebar on desktop, tab bar (and More sheet) on a phone."""
    if not is_mobile():
        page.locator("#nav button", has_text=label).first.click()
    elif label in TAB:
        page.locator("#tabbar button", has_text=TAB[label]).click()
    else:
        page.locator("#tabbar button", has_text="More").click()
        page.locator("#modal .tiles button", has_text=label).click()

def nav(label, ready):
    open_page(label)
    page.locator("#main", has_text=ready).wait_for(timeout=5000)

def open_login():
    page.locator(".lp-head [data-act=openLogin]").click()
    page.locator("#modal #loginForm").wait_for()

def login(user, pw):
    open_login()
    page.fill("#loginForm input[name=username]", user)
    page.fill("#loginPw", pw)
    page.click("#loginForm button[type=submit]")

def sign_out():
    if is_mobile():
        page.locator("#tabbar button", has_text="More").click()
        page.locator("#modal button", has_text="Sign out").click()
    else:
        page.locator(".side-foot button", has_text="Sign out").click()
    page.locator("#v-landing").wait_for(state="visible")

def scroll_through(pg):
    h = pg.evaluate("document.documentElement.scrollHeight")
    y = 0
    while y < h:
        pg.evaluate(f"window.scrollTo(0, {y})"); pg.wait_for_timeout(180); y += 450
    pg.wait_for_timeout(500)

server = subprocess.Popen(["node", "-e",
    f"require('{ROOT}/tests/dev-server.js').start({{port:{PORT}}}).then(()=>console.log('up'))"],
    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
server.stdout.readline()

errors = []
def watch(pg):
    pg.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    pg.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)

with sync_playwright() as p:
    browser = p.chromium.launch()

    def new_ctx(**kw):
        c = browser.new_context(**kw)
        c.route("**/fonts.*/**", lambda r: r.abort())      # no internet here: fall back to system fonts
        return c

    # ------------------------------------------------------------------ loader (own browser tab, nothing skipped)
    print("Intro loader")
    ctx0 = new_ctx(viewport={"width": 1280, "height": 860})
    page = ctx0.new_page(); watch(page)
    page.goto(URL)

    @step("the loader counts up, slides away once, and is skipped on the next visit in the same tab")
    def _():
        page.locator("#loader").wait_for(state="visible", timeout=2000)
        page.wait_for_timeout(500)
        mid = int(page.locator("#loadCount").inner_text())
        assert 0 < mid < 100, mid
        assert len(page.locator("#loadCount").inner_text()) == 3, "three digits, like 007"
        page.locator("#loader").wait_for(state="hidden", timeout=6000)
        assert page.evaluate("document.documentElement.style.overflow") == "", "scrolling is unlocked"
        page.reload()
        page.wait_for_timeout(700)
        assert page.locator("#loader").is_hidden(), "the loader does not replay in the same tab"
    ctx0.close()

    # ------------------------------------------------------------------ everything else: loader skipped
    ctx = new_ctx(viewport={"width": 1280, "height": 860})
    ctx.add_init_script("try { sessionStorage.setItem('wtIntro', '1'); } catch (e) {}")
    page = ctx.new_page(); watch(page)
    page.goto(URL)

    print("Landing page")
    @step("the landing page is the front door: headline, calls to action, sections and numbers")
    def _():
        page.locator("#v-landing h1", has_text="Know your body").wait_for()
        assert page.locator("#v-app").is_hidden() and page.locator("#v-register").is_hidden()
        for t in ["We built the tracker", "Everything in one place", "Simple from day one", "By the numbers", "Ready to start?"]:
            assert t.lower() in page.locator("#v-landing").inner_text().lower(), t
        assert page.locator(".work").count() == 4 and page.locator(".step").count() == 4
        page.screenshot(path=os.path.join(SHOTS, "landing-hero.png"))

    @step("the page has landmarks, a skip link, one h1 and no unlabelled controls")
    def _():
        assert page.locator("#v-landing h1").count() == 1
        assert page.locator("a.skip").count() == 1 and page.locator("header.lp-head").count() == 1 and page.locator("footer").count() == 1
        bad = page.evaluate("""() => Array.from(document.querySelectorAll('#v-landing button, #v-landing a'))
            .filter(el => !(el.textContent || '').trim() && !el.getAttribute('aria-label')).map(el => el.outerHTML.slice(0, 80))""")
        assert not bad, bad

    @step("moving the mouse paints the vivid picture along the trail")
    def _():
        page.wait_for_timeout(300)
        page.mouse.move(200, 250); page.mouse.move(800, 420, steps=14); page.wait_for_timeout(150)
        painted = page.evaluate("""() => { const c = document.getElementById('heroTrail'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 200) if (d[i] > 10) n++; return n; }""")
        assert painted > 200, painted

    @step("scrolling reveals every section and counts the numbers up to the real values")
    def _():
        scroll_through(page)
        hidden = page.evaluate("Array.from(document.querySelectorAll('[data-reveal]:not(.in), [data-io]:not(.in)')).length")
        assert hidden == 0, f"{hidden} elements never revealed"
        counts = page.evaluate("Array.from(document.querySelectorAll('.n[data-count]')).map(e => e.textContent + '/' + e.dataset.count)")
        assert counts == ["8/8", "15/15", "20/20", "30/30"], counts
        page.evaluate("window.scrollTo(0, 0)")

    @step("header links scroll to their section")
    def _():
        page.locator(".lp-nav a", has_text="Features").click()
        page.wait_for_timeout(900)
        top = page.evaluate("document.getElementById('features').getBoundingClientRect().top")
        assert -5 < top < 300, top
        page.evaluate("window.scrollTo(0, 0)")

    @step("the footer terms and privacy open in a window")
    def _():
        page.locator("footer button", has_text="Terms").click()
        page.locator("#modal", has_text="Privacy").wait_for()
        page.locator("#modal", has_text="Terms and Conditions").wait_for()
        page.keyboard.press("Escape")
        page.locator("#modal").wait_for(state="detached")

    print("Sign in pop-up")
    @step("Sign in opens a pop-up; Escape closes it; a wrong password gives one friendly message")
    def _():
        open_login()
        assert page.evaluate("document.activeElement.name") == "username", "focus lands in the first field"
        page.keyboard.press("Escape")
        page.locator("#modal").wait_for(state="detached")
        login("nobody", "wrongpass")
        t = page.locator("#loginError"); t.wait_for(state="visible")
        assert "Wrong username or password" in t.inner_text() and "attempts left" in t.inner_text()
        page.locator("#modal input[type=checkbox]").check()
        assert page.locator("#loginPw").get_attribute("type") == "text"
        page.keyboard.press("Escape")

    @step("choosing a theme changes the page, repaints the hero and is remembered")
    def _():
        page.locator("footer [data-theme-pick=dark]").click()
        assert page.evaluate("document.documentElement.dataset.theme") == "dark"
        page.reload(); page.locator("#v-landing h1").wait_for()
        assert page.evaluate("document.documentElement.dataset.theme") == "dark"
        page.screenshot(path=os.path.join(SHOTS, "landing-dark.png"))
        page.locator("footer [data-theme-pick=light]").click()

    print("Registration")
    @step("registration explains mistakes before saving anything")
    def _():
        page.locator("#v-landing .hero [data-act=toRegister]").click()
        page.locator("#v-register h2").wait_for(state="visible")
        f = "#regForm "
        page.fill(f + "[name=firstName]", "Mia"); page.fill(f + "[name=lastName]", "Santos")
        page.fill(f + "[name=birthdate]", "1999-05-20"); page.select_option(f + "[name=gender]", "Female")
        page.fill(f + "[name=email]", "mia@example.com"); page.fill(f + "[name=contact]", "09171234567")
        page.fill(f + "[name=username]", "mia"); page.fill(f + "[name=password]", "secretpass1"); page.fill(f + "[name=password2]", "different1")
        page.click(f + "button[type=submit]")
        assert "do not match" in page.locator(f + ".field-error").inner_text()
        assert page.locator(f + "[name=password2]").get_attribute("aria-invalid") == "true"
        page.fill(f + "[name=password2]", "secretpass1")
        page.click(f + "button[type=submit]")
        assert "Terms" in page.locator("#regError").inner_text()
        assert page.locator(f + ".field-error").count() == 0, "fixed fields lose their message"
        page.fill(f + "[name=birthdate]", "2015-05-20"); page.check(f + "[name=terms]")
        page.click(f + "button[type=submit]")
        page.locator("#regError", has_text="at least 18").wait_for(state="visible")
        assert page.locator("#regForm [name=firstName]").input_value() == "Mia", "typed values are kept"

    @step("Back returns to the landing page, and Sign in works from the register screen")
    def _():
        page.locator("#v-register [data-act=toLanding]").click()
        page.locator("#v-landing").wait_for(state="visible")
        page.locator("#v-landing .hero [data-act=toRegister]").click()
        page.locator("#v-register [data-act=openLogin]").click()
        page.locator("#modal #loginForm").wait_for()
        page.keyboard.press("Escape")

    @step("a valid registration signs in and shows the getting-started list")
    def _():
        page.fill("#regForm [name=birthdate]", "1999-05-20")
        page.click("#regForm button[type=submit]")
        page.locator("#main h1", has_text="Mia").wait_for(timeout=6000)
        page.locator("#main", has_text="Getting started").wait_for()
        assert page.locator("#meName").inner_text() == "Mia Santos"
        assert page.locator("#v-landing").is_hidden()

    print("Profile, fitness, diet, sleep, weight")
    @step("profile: height and weight save and BMI is shown")
    def _():
        nav("My account", "Sign-in details")
        page.fill("form[data-form=profile] [name=heightCm]", "165")
        page.fill("form[data-form=profile] [name=weightKg]", "60")
        page.select_option("form[data-form=profile] [name=bloodType]", "O+")
        page.click("form[data-form=profile] button[type=submit]")
        expect_toast("Profile saved")
        page.locator("#main .field", has_text="BMI").locator("strong", has_text="22").wait_for()

    @step("fitness: live calorie estimate, save, list, delete with confirmation")
    def _():
        nav("Fitness", "Log an activity")
        f = "form[data-form=activity] "
        page.fill(f + "[name=type]", "Walking"); page.fill(f + "[name=durationMin]", "30")
        page.locator("#burnHint", has_text="150 kcal").wait_for()
        page.click(f + "button[type=submit]")
        expect_toast("Activity saved")
        page.locator("#main li", has_text="Walking").wait_for()
        page.locator("button[data-act=delAct]").first.click()
        page.locator("#modal", has_text="Delete this activity?").wait_for()
        page.locator("#modal button", has_text="Cancel").click()
        assert page.locator("#main li", has_text="Walking").count() == 1, "cancel keeps the record"
        page.locator("button[data-act=delAct]").first.click()
        page.locator("#modal button", has_text="Delete").click()
        page.locator("#main", has_text="No activities yet").wait_for()
        page.fill(f + "[name=type]", "Cycling"); page.fill(f + "[name=durationMin]", "45"); page.select_option(f + "[name=intensity]", "Vigorous")
        page.click(f + "button[type=submit]")
        page.locator("#main li", has_text="Cycling").wait_for()

    @step("fitness: bad input is refused with a clear message and nothing is saved")
    def _():
        f = "form[data-form=activity] "
        page.fill(f + "[name=type]", "Running"); page.fill(f + "[name=durationMin]", "5000")
        page.click(f + "button[type=submit]")
        page.locator(f + ".field-error", has_text="1 to 1440").wait_for()
        assert page.locator("#main li", has_text="Running").count() == 0

    @step("diet: build a list, it survives a reload, save it, totals are exact")
    def _():
        nav("Diet", "Build your meal list")
        f = "form[data-form=foodAdd] "
        page.select_option(f + "[name=foodId]", label=page.locator(f + "option", has_text="Chicken Breast").inner_text())
        page.locator("#qtyUnit", has_text="100g").wait_for()
        page.fill(f + "[name=quantity]", "2"); page.select_option(f + "[name=meal]", "Dinner")
        page.click(f + "button[type=submit]")
        page.locator("#builderList", has_text="Chicken Breast").wait_for()
        page.select_option(f + "[name=foodId]", label=page.locator(f + "option", has_text="Banana").inner_text())
        page.fill(f + "[name=quantity]", "1"); page.click(f + "button[type=submit]")
        page.locator("#builderList", has_text="Total ≈ 435 kcal").wait_for()
        page.reload()
        page.locator("#builderList", has_text="Banana").wait_for(timeout=6000)
        assert page.locator("#nav [aria-current=page]").inner_text() == "Diet"
        assert page.locator("#v-landing").is_hidden(), "a refresh keeps you signed in, no landing page flash"
        page.click("#saveBuilderBtn")
        expect_toast("Saved 2 foods")
        page.locator("#main li", has_text="Chicken Breast").wait_for()
        page.locator("#main .card", has_text="Today").locator("strong", has_text="435 kcal").first.wait_for()
        assert page.locator("#saveBuilderBtn").is_disabled()

    @step("diet: a failed save keeps your list")
    def _():
        f = "form[data-form=foodAdd] "
        page.click(f + "button[type=submit]")
        page.locator("#builderList", has_text="Total").wait_for()
        page.evaluate("document.getElementById('bDate').value = '2020-01-01'; document.getElementById('bDate').dispatchEvent(new Event('change', {bubbles: true}))")
        page.click("#saveBuilderBtn")
        expect_toast("last 7 days")
        assert page.locator("#builderList li").count() == 1, "the food is still on the list"
        page.click("#clearBuilderBtn")
        page.locator("#builderList", has_text="Nothing added yet").wait_for()

    @step("sleep and weight can be logged and shown")
    def _():
        nav("Sleep", "Log sleep")
        page.fill("form[data-form=sleep] [name=hours]", "7.5")
        page.click("form[data-form=sleep] button[type=submit]")
        expect_toast("Sleep saved")
        page.locator("#main li", has_text="7.5 hours").wait_for()
        nav("Weight", "Log your weight")
        page.fill("form[data-form=weight] [name=date]", page.evaluate("(() => { const d = new Date(); d.setDate(d.getDate() - 2); return d.toISOString().slice(0, 10); })()"))
        page.fill("form[data-form=weight] [name=weightKg]", "61.2")
        page.click("form[data-form=weight] button[type=submit]")
        expect_toast("Weight saved")
        page.locator("#main svg.chart").wait_for()

    print("Goals, plans, feedback, prediction")
    @step("goals: create, add progress, see the bar move")
    def _():
        nav("Goals", "No goals yet")
        page.locator("#main button", has_text="New goal").first.click()
        page.fill("form[data-form=goal] [name=title]", "Run 20 km")
        page.fill("form[data-form=goal] [name=target]", "20"); page.fill("form[data-form=goal] [name=unit]", "km")
        page.click("form[data-form=goal] button[type=submit]")
        expect_toast("Goal created")
        page.locator("#main .card", has_text="Run 20 km").wait_for()
        page.locator("button[data-act=goalProgress]").click()
        page.fill("form[data-form=progress] [name=progress]", "5")
        page.click("form[data-form=progress] button[type=submit]")
        page.locator("#main [role=progressbar][aria-valuenow='25']").wait_for()

    @step("goals: a bad progress value shows the message inside the window")
    def _():
        page.locator("button[data-act=goalProgress]").click()
        page.fill("form[data-form=progress] [name=progress]", "-3")
        page.click("form[data-form=progress] button[type=submit]")
        page.locator("form[data-form=progress] .field-error", has_text="0 or more").wait_for(state="visible")
        page.keyboard.press("Escape")

    @step("plans: levels unlock one at a time and completing logs a fitness record")
    def _():
        nav("Exercise plans", "Pick an exercise")
        page.select_option("select[data-change=planPick]", "Walking")
        page.locator("#main", has_text="Beginner").wait_for()
        assert page.locator("button[data-act=donePlan]").count() == 1
        page.locator("button[data-act=donePlan]").click()
        page.click("form[data-form=planDone] button[type=submit]")
        expect_toast("Level completed")
        page.locator("#main", has_text="1 of 3 done").wait_for()
        assert page.locator("button[data-act=donePlan]").count() == 1
        nav("Fitness", "Log an activity")
        page.locator("#main li", has_text="Plan").wait_for()
        assert page.locator("#main li", has_text="Walking").locator("button[data-act=delAct]").count() == 0, "plan records cannot be deleted"

    @step("feedback can be sent")
    def _():
        nav("Feedback", "Send a message")
        page.fill("form[data-form=report] [name=subject]", "Love it")
        page.fill("form[data-form=report] [name=message]", "Great app!")
        page.click("form[data-form=report] button[type=submit]")
        expect_toast("Message sent")
        page.locator("#main li", has_text="Love it").wait_for()

    @step("prediction explains that a new account must wait")
    def _():
        nav("Prediction", "How is this calculated")
        page.locator("#main", has_text="unlocks 30 days after").wait_for()

    print("Account security and your data")
    @step("security: wrong current password is refused, the right one changes it")
    def _():
        nav("My account", "Sign-in details")
        f = "form[data-form=security] "
        page.fill(f + "[name=password]", "brandnewpass1"); page.fill(f + "[name=again]", "brandnewpass1"); page.fill(f + "[name=current]", "nope")
        page.click(f + "button[type=submit]")
        page.locator("#secError", has_text="not correct").wait_for(state="visible")
        page.fill(f + "[name=current]", "secretpass1")
        page.click(f + "button[type=submit]")
        expect_toast("Saved")

    @step("export shows a download link and the data as text")
    def _():
        page.locator("button[data-act=exportData]").click()
        page.locator("#exportText").wait_for()
        data = json.loads(page.locator("#exportText").input_value())
        assert data["profile"]["username"] == "mia" and len(data["activities"]) >= 1 and "Hash" not in json.dumps(data)
        assert page.locator("a[download]").count() == 1
        page.keyboard.press("Escape")

    @step("sign out returns to the landing page, then sign in with the new password")
    def _():
        sign_out()
        login("mia", "secretpass1")
        page.locator("#loginError", has_text="Wrong username or password").wait_for(state="visible")
        page.fill("#loginPw", "brandnewpass1"); page.click("#loginForm button[type=submit]")
        page.locator("#v-app").wait_for(state="visible")
        page.locator("#main h1", has_text="Mia").wait_for()

    @step("delete account: needs the password, then erases everything and returns to the landing page")
    def _():
        nav("My account", "Sign-in details")
        page.locator("button[data-act=deleteAccount]").click()
        page.fill("form[data-form=deleteAccount] [name=current]", "wrong")
        page.click("form[data-form=deleteAccount] button[type=submit]")
        page.locator("#delError", has_text="not correct").wait_for(state="visible")
        page.fill("form[data-form=deleteAccount] [name=current]", "brandnewpass1")
        page.click("form[data-form=deleteAccount] button[type=submit]")
        page.locator("#v-landing").wait_for(state="visible")
        login("mia", "brandnewpass1")
        page.locator("#loginError", has_text="Wrong username or password").wait_for(state="visible")
        page.keyboard.press("Escape")

    print("The new sample account and field errors")
    @step("the new account shows first-day empty screens, and a bad field is explained under it")
    def _():
        page.reload(); page.locator("#v-landing h1").wait_for()
        open_login(); page.locator("#modal [data-who=new]").click()
        page.locator("#main h1", has_text="Alex").wait_for(timeout=6000)
        page.screenshot(path=os.path.join(SHOTS, "new-account.png"), full_page=True)
        nav("Sleep", "Log sleep")
        page.locator("form[data-form=sleep] button[type=submit]").click()
        page.locator("form[data-form=sleep] .field-error").first.wait_for()
        page.keyboard.press("Tab")
        sign_out()

    print("The demo account: charts, estimate, every page")
    @step("the demo login opens a full dashboard with charts and an ink summary card")
    def _():
        page.reload(); page.locator("#v-landing h1").wait_for()
        open_login(); page.locator("#modal [data-who=history]").click()
        page.locator("#main h1", has_text="Demo").wait_for(timeout=6000)
        page.locator("#main svg.chart").first.wait_for()
        assert page.locator("#main .ink-card").count() == 1
        assert page.locator("#main svg.chart").count() >= 2 and page.locator("#main svg[aria-label*='Ring']").count() == 1
        page.screenshot(path=os.path.join(SHOTS, "app-dashboard-desktop.png"), full_page=True)

    @step("long histories show 40 rows first and reveal older ones on request")
    def _():
        nav("Diet", "Build your meal list")
        history = page.locator("#main .card", has_text="History").last
        assert history.locator("li").count() == 40, history.locator("li").count()
        history.locator("button[data-act=showMore]").click()
        page.wait_for_function("document.querySelectorAll('#main .card:last-of-type li').length >= 80")
        assert page.evaluate("document.documentElement.scrollHeight") < 20000

    @step("demo prediction shows a realistic estimate and the actual weight change")
    def _():
        nav("Prediction", "How is this calculated")
        page.locator(".hero-stat").wait_for()
        text = page.locator("#main").inner_text().lower()
        assert "in 30 days" in text and "what actually happened" in text and "body uses" in text, text[:300]
        assert page.locator("#main .ink-card .hero-stat").count() == 1
        page.screenshot(path=os.path.join(SHOTS, "app-prediction.png"), full_page=True)

    PAGES = [("Dashboard", "Recent activity"), ("Fitness", "Log an activity"), ("Diet", "Build your meal list"), ("Sleep", "Log sleep"),
             ("Weight", "Log your weight"), ("Prediction", "How is this calculated"), ("Goals", "New goal"), ("Exercise plans", "Pick an exercise"),
             ("Feedback", "Send a message"), ("My account", "Sign-in details"), ("About", "What it does")]

    print("Responsive layout and the bottom tab bar")
    for vw, vh, tag in [(1280, 860, "desktop"), (768, 1024, "tablet"), (390, 844, "phone"), (360, 740, "small phone")]:
        @step(f"every page fits the {tag} screen ({vw}px): no sideways scrolling, labelled fields, one heading, big enough touch targets")
        def _():
            page.set_viewport_size({"width": vw, "height": vh})
            page.wait_for_timeout(200)
            for label, ready in PAGES:
                open_page(label)
                page.locator("#main", has_text=ready).wait_for(timeout=5000)
                over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
                assert over <= 1, f"{label} scrolls sideways by {over}px at {vw}px"
                unlabeled = page.evaluate("""() => Array.from(document.querySelectorAll('#main input:not([type=hidden]), #main select, #main textarea'))
                    .filter(el => !(el.labels && el.labels.length) && !el.getAttribute('aria-label')).map(el => el.name || el.id)""")
                assert not unlabeled, f"{label}: fields without a label: {unlabeled}"
                assert page.locator("#main h1").count() == 1, f"{label}: expected one h1"
                small = page.evaluate("""() => Array.from(document.querySelectorAll('#main button, #main .btn, #nav button, #tabbar button, #main select, #main input:not([type=checkbox]):not([type=hidden])'))
                    .filter(el => el.offsetParent && el.getBoundingClientRect().height < 34).map(el => (el.textContent || el.name || '').trim().slice(0, 20))""")
                assert not small, f"{label}: touch targets under 34px: {small}"
                if vw <= 900:
                    assert page.locator("#tabbar button").evaluate_all("els => els.every(e => e.getBoundingClientRect().height >= 44 && e.getBoundingClientRect().width >= 44)"), f"{label}: tab buttons under 44px"
                if label in ("Dashboard", "Diet", "Goals") and tag in ("phone",):
                    page.wait_for_timeout(300)
                    page.screenshot(path=os.path.join(SHOTS, f"app-{label.lower()}-{tag}.png"))

    @step("desktop shows the sidebar and no tab bar; phones and tablets show the tab bar and no sidebar")
    def _():
        for vw, mobile in [(1280, False), (1024, False), (901, False), (900, True), (768, True), (360, True)]:
            page.set_viewport_size({"width": vw, "height": 800}); page.wait_for_timeout(120)
            assert page.locator("#tabbar").is_visible() == mobile, f"tab bar at {vw}px"
            assert page.locator("#side").is_visible() == (not mobile), f"sidebar at {vw}px"
            assert page.locator(".topbar").is_visible() == mobile, f"top bar at {vw}px"

    @step("phone: the tab bar has four pages plus More, marks the current page and stays reachable")
    def _():
        page.set_viewport_size({"width": 390, "height": 844}); page.wait_for_timeout(150)
        labels = page.locator("#tabbar button span").all_inner_texts()
        assert labels == ["Home", "Fitness", "Diet", "Sleep", "More"], labels
        page.locator("#tabbar button", has_text="Fitness").click()
        page.locator("#main", has_text="Log an activity").wait_for()
        assert page.locator("#tabbar [aria-current=page]").inner_text() == "Fitness"
        assert page.locator("#tabbar [aria-current=page]").count() == 1
        box = page.locator("#tabbar").bounding_box()
        assert box["y"] + box["height"] <= 844 + 1 and box["height"] >= 60, box
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)"); page.wait_for_timeout(200)
        last = page.evaluate("document.querySelector('#main').lastElementChild.getBoundingClientRect().bottom")
        assert last <= box["y"] + 1, f"the last content ({last}) is hidden behind the tab bar ({box['y']})"
        page.screenshot(path=os.path.join(SHOTS, "app-tabbar-phone.png"))

    @step("phone: More opens a sheet with the other pages, the theme and sign out; a page opened from it marks More")
    def _():
        page.locator("#tabbar button", has_text="More").click()
        page.locator("#modal .tiles").wait_for()
        names = page.locator("#modal .tiles button span").all_inner_texts()
        assert names == ["Weight", "Prediction", "Goals", "Exercise plans", "Feedback", "My account", "About"], names
        assert page.locator("#modal [data-theme-pick]").count() == 3 and page.locator("#modal button", has_text="Sign out").count() == 1
        page.screenshot(path=os.path.join(SHOTS, "app-more-sheet.png"))
        page.keyboard.press("Escape"); page.locator("#modal").wait_for(state="detached")
        page.locator("#tabbar button", has_text="More").click()
        page.locator("#modal .tiles button", has_text="Weight").click()
        page.locator("#main", has_text="Log your weight").wait_for()
        assert page.locator("#tabbar [aria-current=page]").inner_text() == "More"
        page.locator("#tabbar button", has_text="Home").click()
        page.locator("#main", has_text="Recent activity").wait_for()
        assert page.locator("#tabbar [aria-current=page]").inner_text() == "Home"

    @step("phone: the tab bar slides away while you type and comes back afterwards")
    def _():
        page.locator("#tabbar button", has_text="Fitness").click()
        page.locator("#main", has_text="Log an activity").wait_for()
        assert page.locator("#tabbar").is_visible()
        page.locator("form[data-form=activity] [name=type]").focus()
        page.wait_for_timeout(450)
        assert page.locator("#tabbar").is_hidden() or page.evaluate("getComputedStyle(document.getElementById('tabbar')).opacity") == "0"
        page.evaluate("document.activeElement.blur()"); page.wait_for_timeout(600)
        assert page.locator("#tabbar").is_visible()

    @step("phone: logging an activity works end to end with the tab bar")
    def _():
        f = "form[data-form=activity] "
        page.fill(f + "[name=type]", "Yoga"); page.fill(f + "[name=durationMin]", "25")
        page.click(f + "button[type=submit]")
        expect_toast("Activity saved")
        t = page.locator("#toast").bounding_box(); b = page.locator("#tabbar").bounding_box()
        assert t["y"] + t["height"] <= b["y"] + 1, "the toast sits above the tab bar"
        page.locator("#main li", has_text="Yoga").wait_for()

    @step("phone: pop-ups open as a bottom sheet above the tab bar")
    def _():
        page.locator("#tabbar button", has_text="More").click()
        page.locator("#modal .tiles button", has_text="Goals").click()
        page.locator("#main", has_text="New goal").wait_for()
        page.locator("#main button", has_text="New goal").first.click()
        page.locator("#modal .modal-box").wait_for(); page.wait_for_timeout(500)
        box = page.locator("#modal .modal-box").bounding_box()
        assert abs(box["y"] + box["height"] - 844) <= 2, box
        z = page.evaluate("[getComputedStyle(document.getElementById('modal')).zIndex, getComputedStyle(document.getElementById('tabbar')).zIndex]")
        assert int(z[0]) > int(z[1]), z
        page.keyboard.press("Escape")

    @step("phone: the landing page fits, with Sign in in the header and the main button in the hero")
    def _():
        sign_out()
        over = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        assert over <= 1, over
        assert page.locator(".lp-head [data-act=openLogin]").is_visible()
        assert page.locator("#v-landing .hero [data-act=toRegister]").is_visible()
        assert page.locator(".lp-nav").is_hidden()
        scroll_through(page)
        assert page.evaluate("document.documentElement.scrollWidth - window.innerWidth") <= 1
        small = page.evaluate("""() => Array.from(document.querySelectorAll('#v-landing button, #v-landing .btn')).filter(el => el.offsetParent && el.getBoundingClientRect().height < 34).map(el => el.textContent.trim().slice(0, 20))""")
        assert not small, small
        page.evaluate("window.scrollTo(0, 0)"); page.wait_for_timeout(300)
        page.screenshot(path=os.path.join(SHOTS, "landing-phone.png"))
        page.screenshot(path=os.path.join(SHOTS, "landing-phone-full.png"), full_page=True)

    @step("phone: Sign in is a bottom sheet and the keyboard-friendly fields fit")
    def _():
        page.locator(".lp-head [data-act=openLogin]").click()
        page.locator("#modal .modal-box").wait_for(); page.wait_for_timeout(500)
        box = page.locator("#modal .modal-box").bounding_box()
        assert abs(box["y"] + box["height"] - 844) <= 2 and box["width"] >= 389, box
        page.keyboard.press("Escape")

    @step("dark and green themes keep text readable (contrast of body text, muted text and buttons)")
    def _():
        page.set_viewport_size({"width": 1280, "height": 860})
        open_login(); page.locator("#modal [data-who=history]").click()
        page.locator("#main h1", has_text="Demo").wait_for(timeout=6000)
        def lum(rgb):
            c = [v / 255 for v in rgb]
            c = [v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4 for v in c]
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        def ratio(a, b):
            la, lb = lum(a), lum(b)
            hi, lo = max(la, lb), min(la, lb)
            return (hi + 0.05) / (lo + 0.05)
        for theme in ["light", "dark", "green"]:
            page.locator(f".side-foot [data-theme-pick={theme}]").click()
            page.locator("#nav button", has_text="Dashboard").click()
            page.locator("#main", has_text="Recent activity").wait_for()
            pairs = page.evaluate("""() => {
              const rgb = s => (s.match(/\\d+(\\.\\d+)?/g) || []).slice(0, 3).map(Number);
              const out = {};
              const bodyStyle = getComputedStyle(document.body);
              out.body = [rgb(bodyStyle.color), rgb(bodyStyle.backgroundColor)];
              const card = document.querySelector('#main .card');
              out.muted = [rgb(getComputedStyle(card.querySelector('.sub')).color), rgb(getComputedStyle(card).backgroundColor)];
              const ink = document.querySelector('#main .ink-card');
              out.ink_text = [rgb(getComputedStyle(ink).color), rgb(getComputedStyle(ink).backgroundColor)];
              out.ink_muted = [rgb(getComputedStyle(ink.querySelector('.k')).color.replace(/rgba\\((\\d+), (\\d+), (\\d+).*/, 'rgb($1,$2,$3)')), rgb(getComputedStyle(ink).backgroundColor)];
              const tile = document.querySelector('#main .tiles button');
              out.tile = [rgb(getComputedStyle(tile).color), rgb(getComputedStyle(tile).backgroundColor)];
              const pill = document.querySelector('#main .ink-card .btn:not(.secondary)');
              out.ink_button = [rgb(getComputedStyle(pill).color), rgb(getComputedStyle(pill).backgroundColor)];
              const nav = document.querySelector('#nav [aria-current=page]');
              out.nav_active = [rgb(getComputedStyle(nav).color), rgb(getComputedStyle(nav).backgroundColor)];
              return out;
            }""")
            for k, (fg, bg) in pairs.items():
                r = ratio(fg, bg)
                assert r >= 4.5, f"{theme} theme, {k}: contrast {r:.2f} is below 4.5 ({fg} on {bg})"
            page.screenshot(path=os.path.join(SHOTS, f"theme-{theme}.png"))
        page.locator(".side-foot [data-theme-pick=light]").click()

    @step("a session that expires sends you back to the landing page with a message")
    def _():
        page.evaluate("TOKEN = 'expired-token'; READ_CACHE = {}")
        page.locator("#nav button", has_text="Fitness").click()
        page.locator("#v-landing").wait_for(state="visible", timeout=5000)
        assert "session expired" in page.locator("#toast").inner_text().lower()

    ctx.close()

    # ------------------------------------------------------------------ reduced motion
    print("Reduced motion")
    ctx2 = new_ctx(viewport={"width": 1280, "height": 860}, reduced_motion="reduce")
    page = ctx2.new_page(); watch(page)
    page.goto(URL)

    @step("with 'reduce motion' there is no loader, no fade-in waiting, no painted trail, and the numbers are final")
    def _():
        page.wait_for_timeout(500)
        assert page.locator("#loader").is_hidden()
        assert page.locator("#v-landing h1").is_visible()
        opacity = page.evaluate("getComputedStyle(document.querySelector('.work')).opacity")
        assert opacity == "1", opacity
        word = page.evaluate("getComputedStyle(document.querySelector('.statement .w')).opacity")
        assert word == "1", word
        page.mouse.move(200, 250); page.mouse.move(800, 420, steps=10); page.wait_for_timeout(200)
        painted = page.evaluate("""() => { const c = document.getElementById('heroTrail'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0; for (let i = 3; i < d.length; i += 200) if (d[i] > 10) n++; return n; }""")
        assert painted == 0, painted
        assert page.evaluate("Array.from(document.querySelectorAll('.n[data-count]')).map(e => e.textContent).join()") == "8,15,20,30"
    ctx2.close()

    @step("no errors were reported in the browser console during the whole run")
    def _():
        assert not errors, errors[:5]

    browser.close()
server.terminate()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)} of {len(results)} browser checks passed")
for name, ok, why in failed:
    print("FAILED:", name, "\n   ", why)
sys.exit(1 if failed else 0)
