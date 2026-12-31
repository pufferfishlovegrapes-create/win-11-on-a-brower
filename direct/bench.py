"""Compare with the first translator in a single headless Chromium tab."""
import os
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent
base = "f0444aadd8fd053bb91b612ad3600a589287c259"
old = subprocess.check_output(["git", "show", base + ":direct/cpu.mjs"], cwd=root)
files = {name: (root / name).read_bytes() for name in
         ("integer.mjs", "timer.mjs", "memory.mjs", "cpu.mjs", "test.mjs", "boot.bin", "exception.bin", "loop.bin", "scan.bin")}
files["baseline.mjs"] = old


def respond(route):
    name = route.request.url.split("/")[-1]
    if not name:
        route.fulfill(body="Benchmark", content_type="text/html")
    elif name in files:
        route.fulfill(body=files[name], content_type="text/javascript")
    else:
        route.abort()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME", "/usr/bin/chromium"))
    page = browser.new_page()
    page.route("**/*", respond)
    page.goto("http://localhost/")
    page.evaluate("async () => { await import('/test.mjs'); }")
    print(page.evaluate("""async () => {
        const result = {};
        for (const name of ["loop","scan"]) {
            const bytes = new Uint8Array(await (await fetch(name+".bin")).arrayBuffer());
            const run = await Promise.all(["baseline","cpu"].map(async f =>
                (await import("/"+f+".mjs")).machine(bytes)));
            const samples = [[],[]];
            for (let n=0; n<20; n++) {
                for (const i of (n%2 ? [0,1] : [1,0])) {
                    const start = performance.now();
                    const r = run[i](1000000);
                    const elapsed = performance.now()-start;
                    if (name==="scan" ? r.x[2]!==171n || r.x[1]!==BigInt(bytes.length)
                                      : r.uart!=="SE" || r.x[1]!==50331648n)
                        throw Error("Incorrect "+name+" result");
                    if (n>=5) samples[i].push(elapsed);
                }
            }
            result[name] = samples.map(a=>a.sort((a,b)=>a-b)[7]);
        }
        return result;
    }"""))
    browser.close()
