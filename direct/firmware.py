"""Run the experimental direct CPU against a local ARM64 firmware and virt DTB."""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("rom", type=Path)
parser.add_argument("dtb", type=Path)
parser.add_argument("--iso", type=Path)
parser.add_argument("--limit", type=int, default=1_500_000_000)
args = parser.parse_args()
if not 0 < args.limit <= 2_000_000_000:
    parser.error("limit must be between 1 and 2000000000")
root = Path(__file__).resolve().parent
modules = {"/"+name+".mjs" for name in ("firmware", "cpu", "integer", "memory", "timer", "block")}


def route(req):
    path = req.request.url.removeprefix("http://localhost")
    if path == "/":
        req.fulfill(body='<input type=file multiple>', content_type="text/html")
    elif path in modules:
        req.fulfill(path=root / path[1:], content_type="text/javascript")
    else:
        req.abort()


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv("CHROME", "/usr/bin/chromium"))
    page = browser.new_page()
    page.route("**/*", route)
    page.on("console", lambda msg: print(msg.text, flush=True))
    page.goto("http://localhost/")
    paths = [args.rom, args.dtb] + ([args.iso] if args.iso else [])
    page.locator("input").set_input_files([str(f.resolve()) for f in paths])
    result = page.evaluate("""limit => new Promise((resolve,reject)=>{
        const [rom,dtb,iso]=document.querySelector('input').files;
        const worker=new Worker('/firmware.mjs',{type:'module'});
        worker.onerror=e=>reject(Error(e.message));
        worker.onmessage=({data})=>{
            if(data.done) resolve(data);
            else console.log(JSON.stringify(data));
        };
        worker.postMessage({rom,dtb,iso,limit});
    })""", args.limit)
    print(json.dumps(result))
    browser.close()
    if "error" in result:
        raise SystemExit(1)
