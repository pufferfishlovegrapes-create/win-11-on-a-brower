import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.env.UNKERNEL_ROOT || "../web-luix-thing");
const { createKernel } = await import(pathToFileURL(resolve(root, "dist/node.mjs")));
const input = readFileSync(new URL("./kvm-probe", import.meta.url));
const vm = await createKernel({
    kernel: resolve(root, "dist/unkernel.wasm"),
    distro: resolve(root, "vendor/build/distro/debian.erofs"),
    memoryMiB: 1024,
    cpus: 2,
    jit: true,
});
try {
    const result = await vm.exec("bash", ["-ec", `
        uname -m
        cat /sys/devices/system/cpu/online
        cat >/tmp/kvm-probe
        chmod +x /tmp/kvm-probe
        exec /tmp/kvm-probe
    `], { user: "root", input });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.exitCode ?? 1;
} finally {
    await vm.stop();
}
