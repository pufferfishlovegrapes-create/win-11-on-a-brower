import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(process.env.UNKERNEL_ROOT || "../web-luix-thing");
const { createKernel } = await import(pathToFileURL(join(root, "dist/node.mjs")));
const tmp = mkdtempSync(join(tmpdir(), "win11-probe-"));
try {
    const disk = join(tmp, "scratch.img");
    const binary = join(tmp, "ram");
    execFileSync(process.env.CC || "aarch64-linux-gnu-gcc", ["-static", "ram.c", "-o", binary]);
    writeFileSync(disk, "");
    truncateSync(disk, 5 * 1024 ** 3);
    const vm = await createKernel({
        kernel: join(root, "dist/unkernel.wasm"),
        distro: join(root, "vendor/build/distro/debian.erofs"),
        disks: [{ kind: "file", path: disk, snapshot: true }],
        memoryMiB: 1024,
    });
    try {
        const result = await vm.exec("bash", ["-ec", `
            uname -m
            test "$(cat /sys/block/wdb/size)" = 10485760
            cat >/tmp/ram
            chmod +x /tmp/ram
            /tmp/ram /dev/wdb
        `], { user: "root", input: readFileSync(binary) });
        if (result.exitCode !== 0) throw new Error(result.stderr || "RAM probe failed");
        console.log(result.stdout);
    } finally {
        await vm.stop();
    }
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
