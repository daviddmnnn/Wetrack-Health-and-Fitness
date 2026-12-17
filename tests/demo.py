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

        page.locator(".lp-head [data-act=openLogin]").click()
        page.fill("#loginForm input[name=username]", "demo")
        page.fill("#loginPw", "demo12345")
        page.click("#loginForm button[type=submit]")
        page.locator("#main", has_text="Demo").wait_for(timeout=8000)
        page.wait_for_timeout(1200)
        page.screenshot(path=os.path.join(SHOTS, f"demo-{label}-app.png"))
        check("demo account signs in", True)
        check("no sideways scrolling", page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 1)

        page.reload()
        page.locator("#main", has_text="Demo").wait_for(timeout=8000)
        check("reload keeps you signed in", True)

        person = dict(firstName="Test", lastName="Person", username="visitor", email="v@example.com", contact="09171234567",
                      password="longpassword1", password2="longpassword1", gender="Other", birthdate="1995-05-05", terms=True)
        check("register", call("publicRegister", person)["ok"])
        token = call("signIn", "visitor", "longpassword1")["token"]
        today = call("api", token, "meta", {})["data"]["today"]
        check("save a sleep record", call("api", token, "addSleep", {"date": today, "hours": 8, "quality": "Good"})["ok"])
        page.reload()
        check("record survives a reload", len(call("api", token, "sleep", {})["data"]) == 1)
        fresh = call("signIn", "newuser", "demo12345")["token"]
        check("new sample account is empty", call("api", fresh, "sleep", {})["data"] == [])
        check("wrong password is refused", not call("signIn", "visitor", "nope-nope")["ok"])

        page.evaluate("() => { const k='wetrack-demo', s=JSON.parse(localStorage[k]); s.seededOn='2000-01-01'; s.build='older'; localStorage[k]=JSON.stringify(s); }")
        page.reload()
        check("daily refresh keeps a visitor's own account", call("signIn", "visitor", "longpassword1")["ok"])
        check("daily refresh rebuilds the demo account", call("signIn", "demo", "demo12345")["ok"])

        page.on("dialog", lambda d: d.accept())
        with page.expect_navigation():
            page.locator(".demo-strip button").click()
        check("reset erases the visitor's account", not call("signIn", "visitor", "longpassword1")["ok"])
        check("no page errors " + str(errors), not errors)
        page.close()
    browser.close()
server.shutdown()
