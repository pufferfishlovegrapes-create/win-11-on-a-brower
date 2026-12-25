// Read a tar of ARM64 QEMU, libraries and boot.bin from standard input.
import { readFileSync, mkdtempSync, rmSync, writeFileSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.env.UNKERNEL_ROOT || "../web-luix-thing");
const { createKernel } = await import(pathToFileURL(join(root, "dist/node.mjs")));
const uefi = process.argv.includes("--uefi");
const boot = uefi
    ? "-bios usr/share/qemu-efi-aarch64/QEMU_EFI.fd -drive if=virtio,format=raw,file=fat:rw:esp"
    : "-kernel boot.bin";
const input = readFileSync(0);
const tmp = mkdtempSync(join(tmpdir(), "tcg-"));
try {
    const disk = join(tmp, "scratch.img");
    writeFileSync(disk, "");
    truncateSync(disk, 4 * 1024 ** 3);
    const vm = await createKernel({
        kernel: join(root, "dist/unkernel.wasm"),
        distro: join(root, "vendor/build/distro/debian.erofs"),
        disks: [{ kind: "file", path: disk, snapshot: true }],
        memoryMiB: 1536,
        cpus: 2,
    });
    try {
        const result = await vm.exec("bash", ["-ec", `
            cd /tmp
            tar xf -
            export LD_LIBRARY_PATH=/tmp/usr/lib/aarch64-linux-gnu
            usr/bin/qemu-system-aarch64 --version
            test "$(cat /sys/block/wdb/size)" = 8388608
            mkdir esp
            printf 'echo ARM64_UEFI_%s\\r\\nreset -s\\r\\n' READY >esp/startup.nsh
            exec usr/bin/qemu-system-aarch64 -M virt,memory-backend=ram -cpu max -accel tcg \\
                -object memory-backend-file,id=ram,size=4G,mem-path=/dev/wdb,share=on \\
                -smp 2 -m 4G -nodefaults -display none -serial stdio ${boot}
        `], { user: "root", input, timeout: 240000 });
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
        const marker = uefi ? "ARM64_UEFI_READY" : "ARM64 TCG BOOT OK";
        if (result.exitCode !== 0 || !result.stdout.split(/\r?\n/).includes(marker)) process.exitCode = 1;
    } finally {
        await vm.stop();
    }
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
