"""Exercise Unkernel IndexedDB with real guest instructions in an isolated profile."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent
dist = Path(os.getenv("UNKERNEL_ROOT", "../web-luix-thing")) / "dist"
files = {"/direct/" + f: root / f for f in (
    "cpu.mjs", "integer.mjs", "timer.mjs", "memory.mjs", "system-test.mjs", "block.mjs",
    "control.bin", "timer.bin", "execute.bin", "paging.bin", "write.bin", "read.bin")}
files.update({"/dist/" + f.relative_to(dist).as_posix(): f for f in dist.rglob("*.mjs")})


def respond(route):
    path = route.request.url.removeprefix("http://localhost")
    if path == "/":
        route.fulfill(body="Guest disk test", content_type="text/html")
    elif path in files:
        route.fulfill(path=files[path], content_type="text/javascript")
    else:
        route.abort()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME", "/usr/bin/chromium"))
    page = browser.new_page()
    page.route("**/*", respond)
    page.goto("http://localhost/")
    for op in ("write", "read"):
        if op == "read":
            page.reload()
        page.evaluate("""async op => {
            const {openDataDisk} = await import('/dist/web.mjs');
            const {openScratch} = await import('/direct/block.mjs');
            const {transfer} = await import('/direct/system-test.mjs');
            const disk = await openScratch(openDataDisk);
            await transfer(op,disk);
        }""", op)
        print("ARM64 IndexedDB", op, "passed")
    browser.close()
