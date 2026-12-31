"""Run from the repo root with serve.py running, Python Playwright and Chromium installed."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME", "/usr/bin/chromium"),
                                args=["--disable-dev-shm-usage"])
    page = browser.new_page()
    page.on("console", lambda m: print(m.text, flush=True))
    page.on("pageerror", lambda e: print(e, flush=True))
    for name in ("integer.mjs", "timer.mjs", "memory.mjs", "cpu.mjs", "test.mjs", "nested.mjs", "boot.bin", "exception.bin", "loop.bin", "scan.bin"):
        page.route("**/direct/" + name, lambda r, request, name=name: r.fulfill(
            path=root / name, content_type="text/javascript" if name.endswith(".mjs") else "application/octet-stream"))
    page.goto("http://127.0.0.1:" + os.getenv("PORT","8080"))
    for test in ("test", "nested"):
        page.evaluate("""name => Promise.race([
            import('/direct/'+name+'.mjs').then(()=>true),
            new Promise((_,reject)=>setTimeout(()=>reject(Error('Test timeout')),240000))
        ])""",test)
    browser.close()
