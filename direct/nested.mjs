// Run against the existing launcher. No Windows media or persistent disk.
import {createKernel,CowDisk,ZeroBase} from "/dist/web.mjs";
const read = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());
const debian = await read("/debian.erofs");
const vm = await createKernel({
    kernel:"/kernel.wasm", memoryMiB:1536, cpus:1,
    distro:{size:debian.length, readOnly:true, write(){throw Error("Read-only")}, async read(offset,parts) {
        for (const p of parts) { p.set(debian.subarray(offset,offset+p.length)); offset+=p.length; }
    }},
    disks:[new CowDisk(new ZeroBase(4*1024**3))]
});
try {
    async function install(cmd, path) {
        const r = await vm.exec("bash",["-ec",cmd],{user:"root",input:await read(path)});
        if (r.exitCode) throw Error(r.stderr);
    }
    await install("tar xf - -C /tmp","/tools.tar");
    await install("cat >/tmp/loop.bin","/direct/loop.bin");
    const proc = await vm.spawn("bash",["-ec",`
        cd /tmp
        export LD_LIBRARY_PATH=/tmp/usr/lib/aarch64-linux-gnu
        exec usr/bin/qemu-system-aarch64 -M virt,memory-backend=ram -cpu max -accel tcg,thread=single \\
          -object memory-backend-file,id=ram,size=4G,mem-path=/dev/wdb,share=on \\
          -icount shift=3,align=off,sleep=off -smp 2 -m 4G -nodefaults -display none -serial stdio -kernel loop.bin
    `],{user:"root",pty:false});
    proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream({write:s=>console.warn(s)}));
    let start, elapsed, uart="";
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
        const now = performance.now();
        if (chunk.includes("S")) start=now;
        if (chunk.includes("E")) elapsed=now-start;
        uart+=chunk;
    }
    await proc.ended;
    if (uart!=="SE" || !(elapsed>0)) throw Error("Missing or coalesced UART markers: "+uart);
    console.log("Nested UART interval ms",elapsed);
} finally {
    await vm.stop();
}
