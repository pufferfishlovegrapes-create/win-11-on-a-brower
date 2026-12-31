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
