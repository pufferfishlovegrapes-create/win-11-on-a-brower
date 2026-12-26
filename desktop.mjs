import {createKernel, openDataDisk, CowDisk, SparseBase} from "/dist/web.mjs";

const canvas = document.querySelector("canvas");
const status = document.querySelector("#status");
const output = document.querySelector("pre");
const blank = gib => new CowDisk(new SparseBase(gib * 1024 ** 3, new Map()));
export function readOnlyDisk(file, progress) {
    let total = 0;
    let previousEnd = -1;
    let cacheStart = 0;
    let cache = new Uint8Array();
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
        const bytes = new Uint8Array(await file.slice(offset, limit).arrayBuffer());
        if (bytes.length !== limit - offset) throw Error("Incomplete media read");
        if (stream) {
            cacheStart = offset;
            cache = bytes;
        }
        return bytes.subarray(0, length);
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
async function boot() {
    const iso = document.querySelector("#media").files[0];
    if (iso && (!iso.size || iso.size % 2048)) throw Error("Select an intact ARM64 ISO");
    document.querySelector("#start").disabled = true;
    status.textContent = "Loading Debian and QEMU…";
    const [debian, tools] = await Promise.all([load("/debian.erofs"), load("/tools.tar")]);
    const disks = [blank(4), await systemDisk()];
    if (iso) {
        const progress = document.createElement("p");
        progress.textContent = "Waiting for the first ISO read…";
        status.after(progress);
        disks.push(readOnlyDisk(iso, progress));
    }
    const vm = await createKernel({
        kernel: "/kernel.wasm", distro: readOnlyDisk(debian), disks,
        memoryMiB: 1536, cpus: 1, log: console.log
    });
    try {
        await displayMachine(vm, iso, tools);
        await disks[1].flush();
    } finally {
        await vm.stop();
    }
}

async function displayMachine(vm, iso, tools) {
    const run = cmd => vm.exec("bash", ["-ec", cmd], {user:"root"});
    const unpack = await vm.exec("tar", ["xf", "-", "-C", "/tmp"], {
        user:"root", input:new Uint8Array(await tools.arrayBuffer())
    });
    if (unpack.exitCode) throw Error(unpack.stderr);
    status.textContent = "Starting ARM64 UEFI…";
    const media = iso ? "-drive if=none,id=cd,format=raw,readonly=on,media=cdrom,file=/dev/wdd -device usb-bot,id=optical -device scsi-cd,bus=optical.0,drive=cd,bootindex=1" : "";
    const proc = await vm.spawn("bash", ["-ec", `
        cd /tmp
        export LD_LIBRARY_PATH=/tmp/usr/lib/aarch64-linux-gnu
        test "$(cat /sys/block/wdb/size)" = 8388608
        test "$(cat /sys/block/wdc/size)" = 167772160
        exec usr/bin/qemu-system-aarch64 -M virt,memory-backend=ram -cpu max -accel tcg \\
            -object memory-backend-file,id=ram,size=4G,mem-path=/dev/wdb,share=on \\
            -smp 2 -m 4G -nodefaults -display none -L usr/share/seabios -device ramfb -monitor stdio \\
            -bios usr/share/qemu-efi-aarch64/QEMU_EFI.fd -device qemu-xhci -device usb-kbd -device usb-tablet \\
            -drive if=none,id=system,file=/dev/wdc,format=raw -device nvme,drive=system,serial=WIN11,bootindex=2 ${media}
    `], {user:"root",pty:false});
    let active = true;
    const writer = proc.stdin.getWriter();
    const send = cmd => writer.write(new TextEncoder().encode(cmd + "\n"));
    async function drain(stream, monitor = false) {
        for await (const text of stream.pipeThrough(new TextDecoderStream())) {
            if (monitor) continue;
            output.textContent = (output.textContent + text.replace(/\x1b\[[0-9;]*[A-Za-z]/g,"")).slice(-1200);
        }
    }
    drain(proc.stdout, true);
    drain(proc.stderr);
    proc.ended.then(() => { active = false; status.textContent = "QEMU stopped"; });
    canvas.focus();
    canvas.onkeydown = event => {
        const key = ({Enter:"ret",Escape:"esc",ArrowUp:"up",ArrowDown:"down",ArrowLeft:"left",ArrowRight:"right",Backspace:"backspace",Tab:"tab"," ":"spc"})[event.key]
            || (/^[a-z0-9]$/i.test(event.key) && event.key.toLowerCase());
        if (key) { event.preventDefault(); send("sendkey " + key); }
    };
    while (active) {
        await send("screendump /tmp/new.png -f png");
        await new Promise(resolve => setTimeout(resolve, 1500));
        const frame = await run("if test -s /tmp/new.png; then mv /tmp/new.png /tmp/frame.png; base64 -w0 /tmp/frame.png; fi");
        if (!frame.stdout || !active) continue;
        const image = new Image();
        image.src = "data:image/png;base64," + frame.stdout;
        try { await image.decode(); } catch { continue; }
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext("2d").drawImage(image,0,0);
        status.textContent = image.width === 640 && image.height === 480
            ? "Display connected · Waiting for firmware"
            : "Live display · Click the screen to use the keyboard";
    }
    await run("sync");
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
