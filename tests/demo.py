"""
Browser check of the BUILT demo (dist/), the same files Cloudflare serves. Run: npm run test:demo
Needs Python with Playwright and Chromium.
"""
import functools, os, threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "tests", "shots")
os.makedirs(SHOTS, exist_ok=True)

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

server = ThreadingHTTPServer(("localhost", 0), functools.partial(Quiet, directory=os.path.join(ROOT, "dist")))
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://localhost:{server.server_address[1]}/"

# the server API, called the way the page calls it
CALL = """([fn, args]) => new Promise((ok, bad) => google.script.run.withSuccessHandler(ok).withFailureHandler(bad)[fn](...args))"""

def check(name, condition):
    print(("  PASS " if condition else "  FAIL ") + name)
    assert condition, name

with sync_playwright() as p:
    browser = p.chromium.launch()
    for label, size in (("desktop", {"width": 1280, "height": 800}), ("phone", {"width": 390, "height": 844})):
        print(label)
        page = browser.new_page(viewport=size)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL)
        call = lambda fn, *args: page.evaluate(CALL, [fn, list(args)])

        page.locator(".lp-head [data-act=openLogin]").wait_for()
        page.wait_for_timeout(5000)
        page.screenshot(path=os.path.join(SHOTS, f"demo-{label}-landing.png"))
        check("demo notice is visible", page.locator(".demo-strip").is_visible())

        check("no sign-up button is offered", page.locator("[data-act=toRegister]:visible").count() == 0)
        page.locator(".lp-head [data-act=openLogin]").click()
        check("no username or password form", page.locator("#loginForm").count() == 0)
        page.locator("#modal [data-who=history]").click()
        page.locator("#main h1", has_text="Demo").wait_for(timeout=8000)
        page.wait_for_timeout(1200)
        page.screenshot(path=os.path.join(SHOTS, f"demo-{label}-app.png"))
        check("three month account opens", True)
        check("no sideways scrolling", page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 1)
        page.reload()
        page.locator("#main h1", has_text="Demo").wait_for(timeout=8000)
        check("reload keeps you signed in", True)

        token = call("signIn", "demo", "demo12345")["token"]
        person = dict(firstName="Test", lastName="Person", username="visitor", email="v@example.com", contact="09171234567",
                      password="longpassword1", password2="longpassword1", gender="Other", birthdate="1995-05-05", terms=True)
        check("server refuses sign-up", not call("publicRegister", person)["ok"])
        check("server refuses password changes", not call("api", token, "updateAccount", {"username": "demo", "password": "longpassword1", "again": "longpassword1", "current": "demo12345"})["ok"])
        check("server refuses deleting a sample account", not call("api", token, "deleteAccount", {"current": "demo12345"})["ok"])
        page.evaluate("go('account')"); page.locator("#main", has_text="Sample details").wait_for()
        check("account page hides password and delete", page.locator("form[data-form=security], [data-act=deleteAccount]").count() == 0)

        today = call("api", token, "meta", {})["data"]["today"]
        fresh = call("signIn", "newuser", "demo12345")["token"]
        check("new sample account is empty", call("api", fresh, "sleep", {})["data"] == [])
        check("save a sleep record", call("api", fresh, "addSleep", {"date": today, "hours": 8, "quality": "Good"})["ok"])
        page.reload()
        check("record survives a reload", len(call("api", fresh, "sleep", {})["data"]) == 1)
        page.on("dialog", lambda d: d.accept())
        with page.expect_navigation():
            page.locator(".demo-strip button").click()
        fresh = call("signIn", "newuser", "demo12345")["token"]
        check("reset empties the new account again", call("api", fresh, "sleep", {})["data"] == [])
        check("no page errors " + str(errors), not errors)
        page.close()

    print("swipe to close")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    cdp = ctx.new_cdp_session(page)
    def swipe(dy, hold=0):
        page.wait_for_timeout(500)
        box = page.locator("#modal .modal-box").bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + 24
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        for i in range(1, 9):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y + dy * i / 8}]})
            page.wait_for_timeout(hold)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(400)
    gone = lambda: page.locator("#modal").count() == 0
    opener = page.locator(".lp-head [data-act=openLogin]")
    opener.tap(); swipe(40, 80)
    check("a short slow drag springs back", not gone())
    swipe(260)
    check("sample account sheet closes on swipe down", gone())
    page.locator("footer [data-act=showTerms]").tap(); swipe(300)
    check("terms sheet closes on swipe down", gone())
    opener.tap(); page.locator("#modal [data-who=history]").tap()
    page.locator("#main h1", has_text="Demo").wait_for()
    page.locator("#tabbar button", has_text="More").tap(); swipe(300)
    check("More sheet closes on swipe down", gone())
    page.evaluate("() => { window.answer = null; confirmBox({ title: 'Delete?', text: 'Test' }).then(a => { window.answer = a; }); }")
    swipe(300)
    check("swiping a yes/no question away means no", gone() and page.evaluate("window.answer") is False)
    page.evaluate("openModal('<h3>Long</h3>' + '<p>line</p>'.repeat(80)); document.querySelector('#modal .modal-box').scrollTop = 400")
    swipe(300)
    check("a scrolled sheet scrolls back instead of closing", not gone())
    check("no page errors " + str(errors), not errors)
    ctx.close()
    browser.close()
server.shutdown()
