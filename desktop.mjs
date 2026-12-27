import {createKernel, openDataDisk, CowDisk, ZeroBase, isZeroBlock} from "/dist/web.mjs";

const canvas = document.querySelector("canvas");
const status = document.querySelector("#status");
const output = document.querySelector("pre");
// Linux writes QEMU RAM back as ordinary data, including whole zero pages.
// On this temporary disk only, a zero page can return to the implicit base.
export class RamDisk extends CowDisk {
    constructor() {
        super(new ZeroBase(4 * 1024 ** 3));
        this.zeroBytes = 0;
    }
    write(offset, views) {
        if (offset % 4096 || views.some(view => view.length % 4096)) {
            return super.write(offset, views);
        }
        // ZeroBase has no asynchronous store. Keep each synchronous run together.
        for (const view of views) {
            let start = 0;
            while (start < view.length) {
                const zero = isZeroBlock(view.subarray(start, start + 4096));
                let end = start + 4096;
                while (end < view.length && isZeroBlock(view.subarray(end, end + 4096)) === zero) {
                    end += 4096;
                }
                if (zero) {
                    super.writeZeroes(offset + start, end - start);
                    this.zeroBytes += end - start;
                } else {
                    super.write(offset + start, [view.subarray(start, end)]);
                }
                start = end;
            }
            offset += view.length;
        }
    }
}

export function readOnlyDisk(file, progress) {
    let total = 0;
    let previousEnd = -1;
    let cacheStart = 0;
    let cache = new Uint8Array();
    let pending;
    async function readBytes(offset, length) {
        const end = offset + length;
        if (offset < 0 || end > file.size) throw Error("Read outside media");
        const sequential = offset === previousEnd;
        previousEnd = end;
        if (offset >= cacheStart && end <= cacheStart + cache.length) {
            return cache.subarray(offset - cacheStart, end - cacheStart);
        }
        // QEMU streams the installer in 128 KiB requests. Keep random
        // firmware probes and Debian root filesystem reads exact-sized.
        const stream = progress && sequential && length >= 65536 && length <= 2097152;
        const limit = stream ? Math.min(file.size, offset + 2097152) : end;
        // QEMU can submit a second request before the first slice resolves.
        if (pending && offset >= pending.start && end <= pending.end) {
            const request = pending;
            const data = await request.data;
            return data.subarray(offset - request.start, end - request.start);
        }
        const data = file.slice(offset, limit).arrayBuffer().then(buffer => {
            if (buffer.byteLength !== limit - offset) throw Error("Incomplete media read");
            return new Uint8Array(buffer);
        });
        const request = {start: offset, end: limit, data};
        if (stream) pending = request;
        try {
            const bytes = await data;
            if (pending === request) {
                cacheStart = offset;
                cache = bytes;
            }
            return bytes.subarray(0, length);
        } finally {
            if (pending === request) pending = undefined;
        }
    }
    return {
        size: file.size, readOnly: true,
        async read(offset, views) {
            const length = views.reduce((sum, view) => sum + view.byteLength, 0);
            try {
                const bytes = await readBytes(offset, length);
                let cursor = 0;
                for (const view of views) {
                    view.set(bytes.subarray(cursor, cursor + view.byteLength));
                    cursor += view.byteLength;
                }
                total += length;
                if (progress) progress.textContent = `ISO reads: ${(total / 1048576).toFixed(3)} MiB · Last offset: ${offset}`;
            } catch (error) {
                if (progress) progress.textContent = `ISO read failed at byte ${offset}: ${error.message}`;
                throw error;
            }
        },
        write() { throw Error("Read-only media"); }
    };
}
async function load(path) {
    const response = await fetch(path);
    if (!response.ok) throw Error(path + " HTTP " + response.status);
    return response.blob();
}
export async function systemDisk(name = "windows11-arm64") {
    const disk = await openDataDisk({
        name, template: {size: 80 * 1024 ** 3, blockSize: 4096, indices: []},
        onError(error) {
            document.querySelector("#storage").textContent = "Disk save failed: " + error;
        }
    });
    if (!disk.persistent) throw Error("Browser storage unavailable. Enable IndexedDB and reload.");
    return disk;
}
const timing = document.createElement("select");
timing.add(new Option("Standard", "standard"));
timing.add(new Option("Experimental · 64 ns per instruction", "64"));
timing.add(new Option("Experimental · 512 ns per instruction", "512"));
const timingLabel = document.createElement("label");
timingLabel.append("Installer clock ", timing);
document.querySelector("#start").before(timingLabel);

async function boot() {

    const iso = document.querySelector("#media").files[0];
    if (iso && (!iso.size || iso.size % 2048)) throw Error("Select an intact ARM64 ISO");
    document.querySelector("#start").disabled = true;
    timing.disabled = true;
    status.textContent = "Loading Debian and QEMU…";
    const [debian, tools] = await Promise.all([load("/debian.erofs"), load("/tools.tar")]);
    const disks = [new RamDisk(), await systemDisk()];
    if (iso) {
        const progress = document.createElement("p");
        progress.textContent = "Waiting for the first ISO read…";
        status.after(progress);
        disks.push(readOnlyDisk(iso, progress));
    }
    const relay = new URL("/wisp/", location.href);
    relay.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const network = document.createElement("p");
    network.textContent = "Wisp · Waiting for guest traffic";
    status.after(network);
    const vm = await createKernel({
        net: {kind: "net", backend: {kind: "wisp", servers: [relay.href]}},
        kernel: "/kernel.wasm", distro: readOnlyDisk(debian), disks,
        shm: true, memoryMiB: 1536, cpus: 1,
        log(message) {
            console.log(message);
            if (message.includes("[net] wisp")) network.textContent = message;
        }
    });
    try {
        await displayMachine(vm, iso, tools, disks[0]);
    } finally {
        try {
            await vm.exec("sync", [], {user: "root"});
            await disks[1].flush();
        } finally {
            await vm.stop();
        }
    }
}

// Trace only while the panel is open. The RAM backing disk belongs to Debian,
// so its traffic cannot be inferred from QEMU's CD and NVMe counters.
function bootTrace(vm, command, running, ram) {
    const panel = document.createElement("details");
    const label = document.createElement("summary");
    label.textContent = "Boot diagnostics · Open to sample every 30 seconds";
    const log = document.createElement("pre");
    const save = document.createElement("button");
    save.textContent = "Save local trace";
    save.disabled = true;
    panel.append(label, log, save);
    (document.querySelector("#metrics") ?? canvas).after(panel);
    const samples = [];
    let timer, busy = false;
    const start = performance.now();
    save.onclick = () => {
        const link = document.createElement("a");
        link.download = "arm64-boot.json";
        link.href = URL.createObjectURL(new Blob([JSON.stringify(samples, null, 2)], {type:"application/json"}));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    };
    async function sample() {
        if (busy || !running() || !panel.open) return;
        busy = true;
        try {
            const stats = await command("query-blockstats");
            const disks = Object.fromEntries(stats.filter(d => d.device).map(d =>
                [d.device, {readBytes:d.stats.rd_bytes, writtenBytes:d.stats.wr_bytes}]));
            const cpus = [];
            for (const cpu of await command("query-cpus-fast")) {
                const registers = await command("human-monitor-command", {
                    "command-line":"info registers", "cpu-index":cpu["cpu-index"]
                });
                cpus.push(registers.match(/\bPC=([a-f0-9]+)/i)?.[1] ?? "unavailable");
            }
            const result = await vm.exec("cat", ["/proc/meminfo", "/proc/vmstat", "/sys/block/wdb/stat"], {user:"root"});
            const fields = result.stdout.trim().split("\n").pop().trim().split(/\s+/);
            const available = result.stdout.match(/^MemAvailable:\s+(\d+)/m);
            const faults = result.stdout.match(/^pgmajfault\s+(\d+)/m);
            if (result.exitCode || !available || !faults || fields.length < 7) {
                throw Error(result.stderr || "Missing Linux memory counters");
            }
            const row = {
                seconds:Math.round((performance.now()-start)/1000), cpus, disks,
                ramPageBytes:ram.mem.size * 4096, zeroBytes:ram.zeroBytes,
                availableKiB:Number(available[1]), majorFaults:Number(faults[1]),
                ramReadBytes:Number(fields[2])*512, ramWrittenBytes:Number(fields[6])*512
            };
            const prev = samples.at(-1);
            samples.push(row);
            if (samples.length > 720) samples.shift();
            save.disabled = false;
            const mib = bytes => (bytes / 1048576).toFixed(1);
            const size = bytes => bytes < 104858 ? bytes + " B" : mib(bytes) + " MiB";
            const lines = [
                `QEMU +${row.seconds}s · CPU program counters ${cpus.join(" / ")}`,
                `Debian available memory ${mib(row.availableKiB*1024)} MiB`,
                `RAM backing pages ${mib(row.ramPageBytes)} MiB · Zero writes ${mib(row.zeroBytes)} MiB total`,
                ...Object.entries(disks).map(([name,d]) =>
                    `${name} total · ${size(d.readBytes)} read · ${size(d.writtenBytes)} written`)
            ];
            if (prev) lines.push(
                `Last ${row.seconds-prev.seconds}s · ${row.majorFaults-prev.majorFaults} Linux major faults`,
                `RAM backing · ${size(row.ramReadBytes-prev.ramReadBytes)} read · ${size(row.ramWrittenBytes-prev.ramWrittenBytes)} written`
            );
            log.textContent = lines.join("\n");
        } catch (error) {
            log.textContent = "Boot diagnostics unavailable · " + error.message;
        } finally {
            busy = false;
            if (panel.open && running()) timer = setTimeout(sample, 30000);
        }
    }
    panel.ontoggle = () => {
        clearTimeout(timer);
        if (panel.open) {
            canvas.focus({preventScroll:true});
            sample();
        }
    };
}

async function displayMachine(vm, iso, tools, ram) {
    const unpack = await vm.exec("tar", ["xf", "-", "-C", "/tmp"], {
        user:"root", input:new Uint8Array(await tools.arrayBuffer())
    });
    if (unpack.exitCode) throw Error(unpack.stderr);
    status.textContent = "Starting ARM64 UEFI…";
    const media = iso ? "-drive if=none,id=cd,format=raw,readonly=on,media=cdrom,file=/dev/wdd -device usb-bot,id=optical -device scsi-cd,bus=optical.0,drive=cd,bootindex=1" : "";
    // A fixed virtual clock also changes guest timers. Keep it opt-in.
    const slowCapture = timing.value === "64";
    const clock = slowCapture ? "-icount shift=6,align=off,sleep=off"
        : timing.value === "512" ? "-icount shift=9,align=off,sleep=off" : "";
    let bootSpace = timing.value === "512" && !!iso;
    const proc = await vm.spawn("bash", ["-ec", `
        cd /tmp
        export LD_LIBRARY_PATH=/tmp/usr/lib/aarch64-linux-gnu
        test "$(cat /sys/block/wdb/size)" = 8388608
        test "$(cat /sys/block/wdc/size)" = 167772160
        exec usr/bin/qemu-system-aarch64 -M virt,memory-backend=ram -cpu max -accel tcg,thread=single ${clock} \\
            -object memory-backend-file,id=ram,size=4G,mem-path=/dev/wdb,share=on \\
            -smp 2 -m 4G -nodefaults -display none -L usr/share/seabios -device ramfb -qmp stdio -chardev ringbuf,id=uart,size=65536 -serial chardev:uart \\
            -bios usr/share/qemu-efi-aarch64/QEMU_EFI.fd -device qemu-xhci -device usb-kbd -device usb-tablet \\
            -netdev user,id=internet -device e1000e,netdev=internet,romfile= \\
            -drive if=none,id=system,file=/dev/wdc,format=raw -device nvme,drive=system,serial=WIN11,bootindex=2 ${media}
    `], {user:"root",pty:false});
    let active = true;
    const writer = proc.stdin.getWriter();
    let sequence = 0;
    const pending = new Map();
    function command(execute, args = {}) {
        const id = ++sequence;
        const line = JSON.stringify({execute, arguments: args, id}) + "\n";
        return new Promise((resolve, reject) => {
            pending.set(id, {resolve, reject});
            writer.write(new TextEncoder().encode(line)).catch(error => {
                pending.delete(id);
                reject(error);
            });
        });
    }
    async function monitor() {
        let buffer = "";
        for await (const text of proc.stdout.pipeThrough(new TextDecoderStream())) {
            buffer += text;
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (const line of lines) {
                if (!line.trim()) continue;
                const response = JSON.parse(line);
                const request = pending.get(response.id);
                if (!request) continue;
                pending.delete(response.id);
                if (response.error) request.reject(Error(response.error.desc));
                else request.resolve(response.return);
            }
        }
    }
    function disconnect(error) {
        active = false;
        for (const request of pending.values()) request.reject(error);
        pending.clear();
        status.textContent = error.message;
    }
    monitor().catch(disconnect);
    proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({
        write(text) { output.textContent = (output.textContent + text).slice(-1200); }
    })).catch(disconnect);
    proc.ended.then(() => disconnect(Error("QEMU stopped")));
    await command("qmp_capabilities");
    bootTrace(vm, command, () => active, ram);
    const adapters = await command("query-pci");
    console.log("QEMU network adapters", adapters.flatMap(bus =>
        bus.devices.filter(device => device.class_info.class === 0x0200)));
    // Read the PL011 console independently of framebuffer updates.
    let serialTail = "";
    let fault = "";
    async function reportFault(address) {
        fault = "ARM64 firmware exception at " + address;
        status.textContent = fault;
        // Use only a hexadecimal address from the guest, never arbitrary monitor input.
        const inspect = line => command("human-monitor-command", {"command-line": line, "cpu-index": 0});
        try {
            const instruction = await inspect("x /4i " + address);
            const registers = await inspect("info registers");
            output.textContent = [fault, instruction, registers].join("\n");
            console.error(output.textContent);
        } catch (error) {
            console.warn("Could not inspect CPU", error);
        }
    }
    async function readFirmware() {
        if (!active) return;
        try {
            const data = await command("ringbuf-read", {device:"uart", size:65536, format:"base64"});
            if (data) {
                const text = atob(data).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
                console.debug("ARM64 UART", text);
                serialTail = (serialTail + text).slice(-4096);
                if (/Synchronous Exception|ASSERT_FAILED|Fatal Exception/i.test(serialTail)) {
                    if (!fault) output.textContent = serialTail;
                    const match = /Synchronous Exception at (0x[0-9a-f]{1,16})\b/i.exec(serialTail);
                    if (match && !fault) await reportFault(match[1]);
                }
            }
            if (active) setTimeout(readFirmware, 3000);
        } catch (error) {
            console.warn("Firmware log unavailable", error);
        }
    }
    readFirmware();
    const displayStart = performance.now();
    let nextFrame = 0;
    let unchanged = 0;
    function input(name, args) {
        if (!active) return;
        nextFrame = 0;
        unchanged = 0;
        return command(name, args).catch(error => { output.textContent = error.message; });
    }
    const expand = document.querySelector("#expand");
    const metrics = document.querySelector("#metrics");
    const screen = canvas.parentElement;
    if (expand && document.fullscreenEnabled) {
        expand.disabled = false;
        expand.onclick = async () => {
            try {
                await screen.requestFullscreen();
                canvas.focus({preventScroll:true});
            } catch (error) {
                output.textContent = error.message;
            }
        };
        document.addEventListener("fullscreenchange", () => canvas.focus({preventScroll:true}));
    }
    canvas.focus();
    function pointer(event, button) {
        const rect = canvas.getBoundingClientRect();
        const absolute = fraction => Math.round(Math.min(1, Math.max(0, fraction)) * 32767);
        const events = [
            {type: "abs", data: {axis: "x", value: absolute((event.clientX - rect.left) / rect.width)}},
            {type: "abs", data: {axis: "y", value: absolute((event.clientY - rect.top) / rect.height)}}
        ];
        if (button !== undefined) events.push({type: "btn", data: {button: "left", down: button}});
        return input("input-send-event", {events});
    }
    let moving = false;
    let latest;
    canvas.onpointermove = async event => {
        latest = event;
        if (moving) return;
        moving = true;
        while (latest) {
            const next = latest;
            latest = undefined;
            await pointer(next);
        }
        moving = false;
    };
    canvas.onpointerdown = event => {
        if (event.button !== 0) return;
        latest = undefined;
        canvas.setPointerCapture(event.pointerId);
        pointer(event, true);
    };
    canvas.onpointerup = canvas.onpointercancel = event => {
        if (!canvas.hasPointerCapture(event.pointerId)) return;
        latest = undefined;
        pointer(event, false);
    };
    canvas.onkeydown = event => {
        const key = ({Enter:"ret",Escape:"esc",ArrowUp:"up",ArrowDown:"down",ArrowLeft:"left",ArrowRight:"right",Backspace:"backspace",Tab:"tab"," ":"spc"})[event.key]
            || (/^[a-z0-9]$/i.test(event.key) && event.key.toLowerCase());
        if (!key || !active) return;
        event.preventDefault();
        if (event.repeat && key === "spc") return;
        const args = {keys: [{type: "qcode", data: key}]};
        if (bootSpace && key === "spc") {
            args["hold-time"] = 500;
            bootSpace = false;
        }
        input("send-key", args);
    };
    const context = canvas.getContext("2d");
    let image;
    let captures = 0, updates = 0, lastChange = 0, reported = -Infinity;
    while (active) {
        const now = await new Promise(requestAnimationFrame);
        if (now < nextFrame || document.hidden || !active) continue;
        // Keep only one capture in flight. Back off on static screens so
        // firmware and Setup get CPU time even on the single-CPU kernel.
        const interval = slowCapture ? (now - displayStart > 300000 ? 1500 : 200)
            : unchanged >= 4 ? 450 : 20;
        nextFrame = now - nextFrame > interval ? now + interval : nextFrame + interval;
        try {
            await command("screendump", {filename: "/dev/shm/display.ppm", format: "ppm"});
        } catch (error) {
            if (!active) break;
            throw error;
        }
        const file = await vm.shm.open("display.ppm");
        let bytes;
        try {
            bytes = await file.read();
        } finally {
            await file.close();
        }
        const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(new TextDecoder().decode(bytes.subarray(0, 64)));
        if (!header) throw Error("Invalid QEMU frame header");
        const width = Number(header[1]), height = Number(header[2]);
        const offset = header[0].length;
        if (bytes.length !== offset + width * height * 3) throw Error("Incomplete QEMU frame");
        let changed = !image || image.width !== width || image.height !== height;
        if (changed) {
            canvas.style.setProperty("--aspect", String(width / height));
            canvas.width = width;
            canvas.height = height;
            image = context.createImageData(width, height);
            image.data.fill(255);
        }
        for (let i = offset, j = 0; i < bytes.length; i += 3, j += 4) {
            changed ||= image.data[j] !== bytes[i] || image.data[j+1] !== bytes[i+1] || image.data[j+2] !== bytes[i+2];
            image.data[j] = bytes[i];
            image.data[j + 1] = bytes[i + 1];
            image.data[j + 2] = bytes[i + 2];
        }
        captures++;
        const captured = performance.now();
        if (changed) {
            updates++;
            lastChange = captured;
        }
        if (metrics && captured - reported >= 1000) {
            reported = captured;
            const age = Math.floor((captured - lastChange) / 1000);
            metrics.textContent = `${width} × ${height} · ${captures} captures · ${updates} visible changes · Last change ${age}s ago`;
        }
        if (!changed) {
            unchanged++;
            continue;
        }
        unchanged = 0;
        nextFrame = Math.min(nextFrame, now + 20);
        context.putImageData(image, 0, 0);
        status.textContent = fault || (image.width === 640 && image.height === 480
            ? "Display connected · Waiting for firmware"
            : "Live display · Click the screen to use the keyboard");
    }

}
document.querySelector("#start").onclick = () => navigator.locks.request(
    "windows11-arm64", {ifAvailable:true}, async lock => {
        if (!lock) throw Error("Close the running machine in the other tab first.");
        await boot();
    }
).catch(error => {
    status.textContent = error.message;
    console.error(error);
});
