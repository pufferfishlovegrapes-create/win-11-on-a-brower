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

export function readOnlyDisk(file, progress, label = "ISO") {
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
                if (progress) progress.textContent = `${label} reads: ${(total / 1048576).toFixed(3)} MiB · Last offset: ${offset}`;
            } catch (error) {
                if (progress) progress.textContent = `${label} read failed at byte ${offset}: ${error.message}`;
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

// Only use migration streams from your own trusted QEMU process. The trailer
// catches format and ISO mix-ups. It does not authenticate VM state.
async function openCheckpoint(file, iso) {
    if (!iso) throw Error("Select the same Windows ISO used to create the checkpoint.");
    const size = file.size - 4096;
    if (size < 8 || size > 6 * 1024 ** 3) throw Error("Invalid Setup checkpoint size");
    const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (!header.every((n, i) => n === [81,69,86,77,0,0,0,3][i])) throw Error("Expected a QEMU migration file");
    let info;
    try {
        info = JSON.parse(await file.slice(size).text());
    } catch {
        throw Error("Missing Setup checkpoint trailer");
    }
    if (info?.format !== "unkernel-setup-1" || info.bytes !== size || !/^10\.\d+\.\d+$/.test(info.version))
        throw Error("Incompatible or truncated Setup checkpoint");
    if (!globalThis.crypto?.subtle) throw Error("Checkpoint loading requires HTTPS or localhost");
    const sample = new Uint8Array(2 * 1048576);
    sample.set(new Uint8Array(await iso.slice(0, 1048576).arrayBuffer()));
    sample.set(new Uint8Array(await iso.slice(iso.size - 1048576, iso.size).arrayBuffer()), 1048576);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", sample));
    const hex = Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
    if (iso.size !== info.isoSize || hex !== info.isoSample)
        throw Error("Checkpoint and ISO do not match. Select the original ARM64 ISO.");
    // A virtio disk needs whole sectors. Exclude the trailer and pad only the last sector.
    const disk = {
        size: Math.ceil(size / 512) * 512,
        slice(begin, end) {
            if (end <= size) return file.slice(begin, end);
            return new Blob([file.slice(begin, size), new Uint8Array(end - size)]);
        }
    };
    const clock = info.clock ?? "standard";
    if (clock !== "standard" && clock !== "8ns") throw Error("Unsupported checkpoint clock");
    return {disk, version:info.version, clock};
}

const checkpointPicker = document.querySelector("#checkpoint");
const clearCheckpoint = document.querySelector("#clear-checkpoint");
function updateMode() {
    const restore = !!checkpointPicker.files.length;
    timing.disabled = restore;
    timingLabel.hidden = restore;
    clearCheckpoint.disabled = !restore;
    document.querySelector("#start").textContent = restore ? "Resume Setup preview" : "Boot machine";
}
if (checkpointPicker && clearCheckpoint) {
    checkpointPicker.onchange = updateMode;
    clearCheckpoint.onclick = () => {
        checkpointPicker.value = "";
        updateMode();
    };
    updateMode();
}

async function boot() {

    const iso = document.querySelector("#media").files[0];
    if (iso && (!iso.size || iso.size % 2048)) throw Error("Select an intact ARM64 ISO");
    const checkpointFile = document.querySelector("#checkpoint");
    const saved = checkpointFile?.files[0];
    const checkpoint = saved ? await openCheckpoint(saved, iso) : null;
    if (checkpointFile) checkpointFile.disabled = true;
    if (clearCheckpoint) clearCheckpoint.disabled = true;
    document.querySelector("#media").disabled = true;
    document.querySelector("#start").disabled = true;
    timing.disabled = true;
    status.textContent = "Loading Debian and QEMU…";
    const [debian, tools] = await Promise.all([load("/debian.erofs"), load("/tools.tar")]);
    const system = checkpoint ? new CowDisk(new ZeroBase(80 * 1024 ** 3)) : await systemDisk();
    const disks = [new RamDisk(), system];
    if (iso) {
        const progress = document.createElement("p");
        progress.textContent = "Waiting for the first ISO read…";
        status.after(progress);
        disks.push(readOnlyDisk(iso, progress));
    }
    if (checkpoint) {
        document.querySelector("#storage").textContent = "Setup preview · Temporary SATA disk. Changes disappear when the tab closes.";
        const progress = document.createElement("p");
        progress.id = "state";
        status.after(progress);
        disks.push(readOnlyDisk(checkpoint.disk, progress, "Checkpoint"));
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
        await displayMachine(vm, iso, tools, disks[0], checkpoint);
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

// QEMU 10 serializes ramfb as a packed big-endian RAMFBCfg. Only try the
// fixed Setup mode on virt. Confirm every pixel against QEMU before use.
async function setupOffset(disk) {
    const tail = new DataView(await disk.slice(Math.max(0, disk.size - 2097152), disk.size).arrayBuffer());
    let found;
    for (let i = 8; i + 20 <= tail.byteLength; i++) {
        if (tail.getUint32(i) !== 0x34325258 || tail.getUint32(i + 4) ||
            tail.getUint32(i + 8) !== 800 || tail.getUint32(i + 12) !== 600 ||
            ![0,3200].includes(tail.getUint32(i + 16))) continue;
        const offset = Number(tail.getBigUint64(i - 8) - 0x40000000n);
        if (offset < 0 || offset > 2 ** 32 - 1920000 || offset % 4096) continue;
        if (found !== undefined && found !== offset) return;
        found = offset;
    }
    return found;
}

async function setupReader(vm, disk, image) {
    const offset = await setupOffset(disk);
    if (offset === undefined) return;
    const file = await vm.shm.create("setup.raw", 1920000);
    let writer;
    async function close() {
        await writer?.close().catch(() => {});
        await file.close().catch(error => console.warn("Framebuffer close failed", error));
    }
    try {
        const proc = await vm.spawn("/tmp/ramfb-reader", [String(offset)], {user:"root",pty:false});
        writer = proc.stdin.getWriter();
        const reader = proc.stdout.getReader();
        const request = Uint8Array.of(1);
        async function capture(verify = false) {
            await writer.write(request);
            const reply = new Uint8Array(4);
            for (let used = 0; used < 4;) {
                const {value, done} = await reader.read();
                if (done) throw Error("Framebuffer reader stopped");
                reply.set(value, used);
                used += value.length;
            }
            const range = new DataView(reply.buffer);
            const first = verify ? 0 : range.getUint16(0, true);
            const last = verify ? 600 : range.getUint16(2, true);
            if (last < first || last > 600) throw Error("Invalid framebuffer region");
            if (last === first) return false;
            const bytes = await file.read(first * 3200, (last-first) * 3200);
            const rgba = image.data;
            let changed = false;
            for (let i = 0, j = first * 3200; i < bytes.length; i += 4, j += 4) {
                if (rgba[j] === bytes[i+2] && rgba[j+1] === bytes[i+1] && rgba[j+2] === bytes[i]) continue;
                if (verify) throw Error("Setup pixels differ from QEMU");
                changed = true;
                rgba[j] = bytes[i+2];
                rgba[j+1] = bytes[i+1];
                rgba[j+2] = bytes[i];
            }
            return changed;
        }
        await capture(true);
        return {capture, close};
    } catch (error) {
        await close();
        throw error;
    }
}

async function displayMachine(vm, iso, tools, ram, checkpoint) {
    const unpack = await vm.exec("tar", ["xf", "-", "-C", "/tmp"], {
        user:"root", input:new Uint8Array(await tools.arrayBuffer())
    });
    if (unpack.exitCode) throw Error(unpack.stderr);
    status.textContent = "Starting ARM64 UEFI…";
    const media = iso ? "-drive if=none,id=cd,format=raw,readonly=on,media=cdrom,file=/dev/wdd -device usb-bot,id=optical -device scsi-cd,bus=optical.0,drive=cd,bootindex=1" : "";
    // A fixed virtual clock also changes guest timers. Keep it opt-in.
    const slowCapture = !checkpoint && timing.value === "64";
    const clock = checkpoint ? (checkpoint.clock === "8ns" ? "-icount shift=3,align=off,sleep=off" : "")
        : slowCapture ? "-icount shift=6,align=off,sleep=off"
        : timing.value === "512" ? "-icount shift=9,align=off,sleep=off" : "";
    let bootSpace = !checkpoint && timing.value === "512" && !!iso;
    const controller = checkpoint ? "-device ich9-ahci,id=sata -device ide-hd,bus=sata.0" : "-device nvme";
    const incoming = checkpoint ? "-incoming defer" : "";
    const proc = await vm.spawn("bash", ["-ec", `
        cd /tmp
        export LD_LIBRARY_PATH=/tmp/usr/lib/aarch64-linux-gnu
        test "$(cat /sys/block/wdb/size)" = 8388608
        test "$(cat /sys/block/wdc/size)" = 167772160
        exec usr/bin/qemu-system-aarch64 -M virt,memory-backend=ram -cpu max -accel tcg,thread=single ${clock} ${incoming} \\
            -object memory-backend-file,id=ram,size=4G,mem-path=/dev/wdb,share=on \\
            -smp 2 -m 4G -nodefaults -display none -L usr/share/seabios -device ramfb -qmp stdio -chardev ringbuf,id=uart,size=65536 -serial chardev:uart \\
            -bios usr/share/qemu-efi-aarch64/QEMU_EFI.fd -device qemu-xhci -device usb-kbd -device usb-tablet \\
            -netdev user,id=internet -device e1000e,netdev=internet,romfile= \\
            -drive if=none,id=system,file=/dev/wdc,format=raw ${controller},drive=system,serial=WIN11,bootindex=2 ${media}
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
    if (checkpoint) {
        status.textContent = "Restoring Windows Setup…";
        const {qemu} = await command("query-version");
        const version = [qemu.major, qemu.minor, qemu.micro].join(".");
        if (checkpoint.version !== version)
            throw Error(`Checkpoint needs QEMU ${checkpoint.version}. Guest has ${version}.`);
        await command("migrate-incoming", {uri:"file:/dev/wde"});
        while (active) {
            const state = await command("query-status");
            if (state.running) break;
            if (state.status === "paused") {
                const migration = await command("query-migrate");
                if (migration.status === "completed") {
                    await command("cont");
                    break;
                }
                if (migration.status === "failed") throw Error(migration["error-desc"] || "Checkpoint restore failed");
            } else if (state.status !== "inmigrate" && state.status !== "prelaunch") {
                throw Error("Checkpoint restore stopped · " + state.status);
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        if (!active) throw Error("QEMU stopped during restore. Check the checkpoint and QEMU versions.");
        document.querySelector("#state").textContent = "Checkpoint restored · Running in Unkernel";
    }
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
    let lastInput = -Infinity, pendingInput, response;
    function input(name, args) {
        if (!active) return;
        lastInput = performance.now();
        if (name === "send-key" || args.events.some(e => e.type === "btn" && e.data.down)) {
            pendingInput = lastInput;
            response = undefined;
        }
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
    let fast, attempted = false, checkAt = 0;
    async function screenshot() {
        await command("screendump", {filename: "/dev/shm/display.ppm", format: "ppm"});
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
        return changed;
    }
    while (active) {
        const now = await new Promise(requestAnimationFrame);
        if (now < nextFrame || document.hidden || !active) continue;
        // Keep only one capture in flight. Back off on static screens so
        // firmware and Setup get CPU time even on the single-CPU kernel.
        let interval = unchanged >= 4 ? (fast ? 120 : 450) : 20;
        if (slowCapture) interval = now - displayStart > 300000 ? 1500 : 200;
        if (fast && now - lastInput < 1000) interval = 32;
        nextFrame = now - nextFrame > interval ? now + interval : nextFrame + interval;
        let changed;
        const started = performance.now();
        try {
            if (fast && now >= checkAt) {
                // Detect framebuffer relocation or a mode change after boot.
                changed = await screenshot();
                checkAt = now + 30000;
                if (image.width !== 800 || image.height !== 600) throw Error("Display mode changed");
                await fast.capture(true);
            } else if (fast) {
                changed = await fast.capture();
            } else {
                changed = await screenshot();
            }
        } catch (error) {
            if (!active) break;
            if (!fast) throw error;
            console.warn("Falling back to QEMU display", error);
            await fast.close();
            fast = null;
            changed = await screenshot() || changed;
        }
        const {width, height} = image;
        captures++;
        const captured = performance.now();
        if (changed) {
            updates++;
            lastChange = captured;
        }
        if (metrics && captured - reported >= 1000) {
            reported = captured;
            const age = Math.floor((captured - lastChange) / 1000);
            const delay = pendingInput !== undefined ? " · Awaiting pixel change" :
                response !== undefined ? ` · Input to next pixel change ${response} ms` : "";
            metrics.textContent = `${width} × ${height} · ${captures} captures · ${updates} visible changes · Last change ${age}s ago · ${fast ? "Shared RAM" : "QEMU"}${delay}`;
        }
        if (!changed) {
            unchanged++;
            continue;
        }
        unchanged = 0;
        nextFrame = Math.min(nextFrame, now + 20);
        context.putImageData(image, 0, 0);
        // This includes unrelated animations. It is not proof of a UI response.
        if (pendingInput !== undefined && started >= pendingInput) {
            response = Math.round(performance.now() - pendingInput);
            pendingInput = undefined;
            reported = -Infinity;
        }
        if (checkpoint && !attempted && width === 800 && height === 600) {
            attempted = true;
            try {
                fast = await setupReader(vm, checkpoint.disk, image);
                checkAt = performance.now() + 30000;
            } catch (error) {
                console.warn("Using QEMU display", error);
            }
        }
        status.textContent = fault || (image.width === 640 && image.height === 480
            ? "Display connected · Waiting for firmware"
            : "Live display · Click the screen to use the keyboard");
    }
    await fast?.close();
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
