import {machine} from "./cpu.mjs";
const check = (ok, msg) => { if (!ok) throw Error(msg); };
async function load(name) {
    const url = new URL(name+".bin",import.meta.url);
    const bytes = url.protocol === "file:" ? await (await import("node:fs/promises")).readFile(url)
        : new Uint8Array(await (await fetch(url)).arrayBuffer());
    return machine(bytes);
}
function reject(words, pattern) {
    try { machine(new Uint8Array(new Uint32Array(words).buffer))(4); }
    catch (e) { if (pattern.test(e.message)) return; throw e; }
    throw Error("Expected failure");
}
reject([0],/Unsupported/);
reject([0x14000000],/budget/);
reject([0xd69f03e0],/ERET/);
reject([0xd4000002],/PSCI/);
const boot = (await load("boot"))();
check(boot.uart === "ARM64 TCG BOOT OK\n","Unexpected boot UART");
const probe = (await load("exception"))();
check(probe.x[1] === 4n && probe.x[2] === 0x56000042n && probe.x[3] === 16n,"EL1 exception mismatch");
const loop = await load("loop");
const times = [];
for (let i=0; i<8; i++) {
    const start = performance.now();
    const result = loop();
    const duration = performance.now()-start;
    check(result.uart === "SE" && result.x[1] === 50331648n,"Loop sum mismatch");
    if (i) times.push(duration);
}
export const report = {boot:boot.uart.trim(),exception:"pass",warmMedianMs:[...times].sort((a,b)=>a-b)[3],times};
console.log(JSON.stringify(report));

// Exercise repeated ROM reads, untaken branches and the end of the image.
const scan = await load("scan");
const scanned = scan();
check(scanned.x[1] === 4140n && scanned.x[2] === 171n && scanned.x[5] === 0n,"ROM scan mismatch");
const words = (...ops) => new Uint8Array(new Uint32Array(ops).buffer);
// MOVZ X1,#1,LSL #32 followed by LDRB W2,[X1],#1 must not wrap to zero.
try {
    machine(words(0xd2c00021,0x38401422))();
    throw Error("Expected address trap");
} catch (error) {
    if (!(error instanceof WebAssembly.RuntimeError)) throw error;
}
// Initialize W0, then repeat ADD X1,X1,#3 / SUB W0,W0,#1 / CBNZ W0.
// Check the WebAssembly fuel edge and register writeback on both exits.
for (const n of [1,2,3,16383,16384,16385,32769]) {
    const run = machine(words(0x52800000 | (n<<5),0x91000c21,0x51000400,0x35ffffc0,
        0x52800100,0x72b08000,0xd4000002));
    check(run().x[1] === BigInt(n*3),"Wrong loop exit at "+n);
}
// MOVZ X1,#1,LSL #32 / ADD W1,W1,#1 clears the upper half.
check(machine(words(0xd2c00021,0x11000421,0x52800100,0x72b08000,0xd4000002))().x[1] === 1n,
    "W register did not zero-extend");
