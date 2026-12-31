import {machine} from "./cpu.mjs";
import {Ram,Mmu,Abort,BASE} from "./memory.mjs";
import {Block} from "./block.mjs";

function check(ok,msg) { if (!ok) throw Error(msg); }
function expect(fn,type) {
    try { fn(); } catch (e) { if (e instanceof type) return; throw e; }
    throw Error("Expected "+type.name);
}
async function fixture(name) {
    const url=new URL(name+".bin",import.meta.url);
    if (url.protocol==="file:") return (await import("node:fs/promises")).readFile(url);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
}
const ram=new Ram();
check(ram.load(ram.end-8,8)===0n && !ram.pages.size,"Sparse read");
ram.store(ram.end-8,8,0xfedcba9876543210n);
ram.store(BASE+4095,4,0x12345678n);
check(ram.load(ram.end-8,8)===0xfedcba9876543210n && ram.load(BASE+4095,4)===0x12345678n
      && ram.pages.size===3,"High physical address and crossing pages");
expect(()=>ram.store(ram.end-1,2,0n),RangeError);
expect(()=>ram.load(BASE-1,1),RangeError);

const execute=machine(await fixture("execute"));
check(execute().uart==="AB" && execute().uart==="AB","Stale RAM instructions");
const paged=new Ram();
const result=machine(await fixture("paging"),{ram:paged})();
check(result.uart==="\x07\x20lb" && result.x[11]===0x96000007n &&
    result.x[12]===0x80000020n && result.x[13]===0x6cn && result.x[9]===98n,
    "EL1 translation fault / retry");
const m=new Mmu(paged);
m.enabled=true;
m.root=BigInt(BASE);
const leaf=BASE+8192;
paged.store(leaf,8,0x40003483n);
check(m.resolve(0x80000020n)===BASE+0x3020,"Alias");
expect(()=>m.resolve(0x80000020n,true),Abort);
paged.store(leaf,8,0x40003003n);
expect(()=>m.resolve(0x80000020n),Abort);
expect(()=>m.resolve(1n<<39n),Abort);

export async function transfer(name,disk,fail=false) {
    const ram=new Ram(), device=new Block(ram,disk);
    const {x,uart}=await machine(await fixture(name),{ram,device})();
    check(x[15]===0x74726976n && x[16]===BigInt(disk.size/512),"Block device discovery");
    check(x[11]===1n && x[12]===(fail?1n:0n) && x[14]===(!fail && name==="read"?513n:1n),
        "Used ring and status: "+device.lastError);
    if (!fail) check(uart==="\x01\x00\x01\xef\xbe\xfe\xca","QEMU UART mismatch");
    if (!fail) check(x[13]===0xcafebeefn,"Sector payload");
    return device;
}
const data=new Uint8Array(512);
const disk={
    size:80*1024**3,
    write(off,[b]) {check(off===17*512,"Write offset");data.set(b);},
    read(off,[b]) {check(off===17*512,"Read offset");b.set(data);},
    flush(){}
};
const completed=await transfer("write",disk);
// A malformed descriptor cycle must stop without reissuing the write.
completed.ram.store(BASE+14,2,0n);
completed.ram.store(BASE+4096+2,2,2n);
let refused=false;
try { await completed.write(0x50,0); } catch (e) { refused=/descriptor chain/.test(e.message); }
check(refused && completed.last===1,"Cyclic descriptor");
completed.write(0x70,0);
check(!completed.read(0x44) && !completed.last,"Device reset");
await transfer("read",disk);
await transfer("read",{...disk,size:512},true);
await transfer("write",{...disk,flush(){throw Error("Quota");}},true);
console.log("Sparse RAM, fault recovery and VirtIO tests passed");

const irq=machine(await fixture("timer"))();
check(irq.uart==="\x1b\x05\x1b\x05" && irq.x[6]===0n && irq.x[8]===62500000n &&
    irq.x[10]-irq.x[9]>=2097152n,"PPI 27 IRQ, EOI, rearm and return");
const {Timer}=await import("./timer.mjs");
const timer=new Timer();
timer.access(0,false,1n);
timer.access(0x10000,false,1n);
timer.access(0x10004,false,255n);
timer.access(0x100,false,1n<<27n);
timer.sys(0xd51be300,10n);
timer.sys(0xd51be320,3n);
timer.count=11n;
check(!timer.pending && timer.sys(0xd53be320)===7n,"Masked timer");
timer.sys(0xd51be320,1n);
check(timer.pending && timer.access(0x1000c,true,0n)===27 && !timer.pending,"Active timer");
timer.access(0x10010,false,27n);
check(timer.pending,"Level interrupt must reassert on EOI");
timer.access(0x180,false,1n<<27n);
check(!timer.pending,"Disabled timer PPI");
console.log("Virtual timer and GICv2 IRQ tests passed");
const control=machine(await fixture("control"))();
check(control.uart==="\x33\x44\x45\x51\xce","Firmware integer and branch mismatch");
await transfer("write",{...disk,readOnly:true},true);
console.log("Control flow and read-only media tests passed");
