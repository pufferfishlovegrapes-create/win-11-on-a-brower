// Experimental A64 block translator for small, trusted, flat ROMs.
// Register file in Wasm memory. Blocks return the next byte PC.
function leb(value, signed = false) {
    let n = BigInt(value);
    const out = [];
    for (;;) {
        const b = Number(n & 127n);
        n >>= 7n;
        const end = signed ? n === (b & 64 ? -1n : 0n) : n === 0n;
        out.push(end ? b : b | 128);
        if (end) return out;
    }
}
const sized = bytes => [...leb(bytes.length), ...bytes];
const i32 = n => [0x41, ...leb(n|0, true)];
const i64 = n => [0x42, ...leb(BigInt.asIntN(64, BigInt(n)), true)];
const reload = r => r === 31 ? i64(0) : [...i32(r*8), 0x29,3,0];
const spill = (r, expr) => r === 31 ? [...expr,0x1a] : [...i32(r*8), ...expr, 0x37,3,0];
const narrow = [0xa7,0xad]; // wrap i64 to i32 and zero-extend

function compile(memory, body) {
    const module = new WebAssembly.Module(Uint8Array.from([
        0,97,115,109,1,0,0,0,
        1,...sized([1,0x60,1,0x7f,1,0x7f]), // (fuel) -> pc
        2,...sized([1,1,109,1,114,2,0,1]), // m.r memory
        3,...sized([1,0]),
        7,...sized([1,1,102,0,0]),
        10,...sized([1,...sized([1,31,0x7e,...body,0x0b])])
    ]));
    return new WebAssembly.Instance(module,{m:{r:memory}}).exports.f;
}

import {integer} from "./integer.mjs";
import {Timer} from "./timer.mjs";
import {Ram,Mmu,Abort,BASE} from "./memory.mjs";
export function machine(bytes,{ram=new Ram(),device,trace,onSerial}={}) {

    let timer, masked, savedMask, daif;
    let far = 0n;
    const rom = new DataView(Uint8Array.from(bytes).buffer);
    const memory = new WebAssembly.Memory({initial:Math.ceil((256 + rom.byteLength)/65536)});
    new Uint8Array(memory.buffer,256).set(new Uint8Array(rom.buffer));
    const x = new BigUint64Array(memory.buffer,0,32);
    const mmu=new Mmu(ram,rom);
    const state={x};
    const extend=(w,size,v)=>w&0x800000 ?
        BigInt.asUintN(w&0x400000?32:64,BigInt.asIntN(size*8,v)) : v;
    const regs=new Map();
    const serial=new Uint32Array(1024);
    function access(va,size,value) {
        const addr=mmu.resolve(va,value!==undefined);
        if (addr>=BASE && addr+size<=ram.end) {
            if (value===undefined) return ram.load(addr,size);
            ram.store(addr,size,value);
            return;
        }
        if (addr+size<=rom.byteLength && value===undefined)
            return size===8 ? rom.getBigUint64(addr,true) : BigInt(rom['getUint'+size*8](addr,true));
        throw new Abort(va,value!==undefined,0x10);
    }
    const blocks = new Map();
    let pc = 0, uart = "", halted = false;
    let vbar = 0, elr = 0, esr = 0, exception = false;
    function translate(start,physical) {
        let p = start;
        const body = [0x03,0x40]; // loop
        // Keep guest registers in i64 locals across backedges. Local zero
        // is the i32 fuel counter. All normal exits share the writeback.
        const reads = new Set(), writes = new Set();
        function get(r) {
            if (r === 31) return i64(0);
            if (!writes.has(r)) reads.add(r);
            return [0x20,r+1];
        }
        function put(r,expr) {
            if (r === 31) return [...expr,0x1a];
            writes.add(r);
            return [...expr,0x21,r+1];
        }
        function finish(next) {
            const init = [...reads].flatMap(r => [...reload(r),0x21,r+1]);
            const save = [...writes].flatMap(r => spill(r,[0x20,r+1]));
            return compile(memory,[...init,...body,0x0b,...next,...save]);
        }
        // Side effects end a block. Dispatch these individually in JS.
        function boundary(fn) {
            return p === start ? fn : finish(i32(p));
        }
        // One physical page per block, including branches into an alias.
        const end = Math.min(start+256, start+4096-start%4096);
        for (; p < end; p += 4) {
            const at = physical+(p-start);
            if (at+4>rom.byteLength && (at<BASE || at+4>ram.end)) break;
            const w = at>=BASE ? Number(ram.load(at,4)) : rom.getUint32(at,true);
            const rd = w & 31, rn = w >>> 5 & 31;
            const is = (mask, value) => ((w & mask) >>> 0) === value;
            const wide = w >>> 31;
            if (is(0x1f800000,0x12800000) && (w >>> 29 & 3) >= 2) {
                const shift = BigInt((w >>> 21 & 3)*16);
                if (!wide && shift >= 32n) break;
                const imm = BigInt(w >>> 5 & 65535) << shift;
                const expr = w & 0x20000000
                    ? [...get(rd),...i64(~(65535n << shift)),0x83,...i64(imm),0x84]
                    : i64(imm);
                body.push(...put(rd,wide ? expr : [...expr,...narrow]));
            } else if (is(0x3f800000,0x11000000) && rn !== 31 && rd !== 31) {
                const imm = (w >>> 10 & 4095) << (w & 0x400000 ? 12 : 0);
                const expr = [...get(rn),...i64(imm),w & 0x40000000 ? 0x7d : 0x7c];
                body.push(...put(rd,wide ? expr : [...expr,...narrow]));
            } else if (is(0x9f000000,0x10000000)) {
                const delta = ((w << 8 >> 13) * 4) + (w >>> 29 & 3);
                body.push(...put(rd,i64(p + delta)));
            } else if ((is(0xfffffc1f,0xd61f0000) || is(0xfffffc1f,0xd65f0000)) && rn!==31) {
                return boundary(()=>{
                    if (x[rn]>0xffffffffn || x[rn]%4n) throw Error("Unsupported branch target");
                    return Number(x[rn]);
                });
            } else if (is(0xffffffe0,0xd50b7e20) || is(0xffffffe0,0xd5087620) || is(0xffffffe0,0xd5088760) || is(0xffffffe0,0xd50b7b20) || is(0xffffffe0,0xd50b7520)) {
                // DC CVAU and IC IVAU: RAM writes already invalidate the page.
                return boundary(()=>p+4);
            } else if (is(0xfc000000,0x14000000)) {
                return finish(i32(p + (w << 6 >> 4)));
            } else if (is(0x7e000000,0x34000000)) {
                const target = p + ((w << 8 >> 13)*4);
                const take = [...get(rd),...(wide ? [0x50] : [0xa7,0x45])];
                if (w & 0x1000000) take.push(0x45);
                if (target === start) {
                    // Bound native backedges so a guest cannot monopolize the thread.
                    body.push(...take,0x04,0x40,0x20,0,...i32(1),0x6b,0x22,0,
                        0x0d,1,0x0b);
                    // Zero fuel means the branch was taken and must resume at start.
                    return finish([...i32(p+4),...i32(start),0x20,0,0x1b]);
                }
                return finish([...i32(target),...i32(p + 4),...take,0x1b]);
            } else if (is(0xfffffc00,0x38401400) && rn !== 31 && rd !== rn) {
                if (mmu.enabled) return boundary(() => {
                    const addr=mmu.resolve(x[rn]);
                    let byte;
                    if (addr<rom.byteLength) byte=BigInt(rom.getUint8(addr));
                    else if (addr>=BASE && addr<ram.end) byte=ram.load(addr,1);
                    else throw new Abort(x[rn],false,0x10);
                    if (rd!==31) x[rd]=byte;
                    x[rn]++;
                    return p+4;
                });
                // LDRB post-index #1. Check the full address before i32.wrap
                // so high addresses cannot alias the ROM or register file.
                body.push(...get(rn),...i64(rom.byteLength),0x5a,0x04,0x40,0x00,0x0b,
                    ...put(rd,[...get(rn),0xa7,0x31,0,...leb(256)]),
                    ...put(rn,[...get(rn),...i64(1),0x7c]));
            } else if (is(0x3f000000,0x39000000)) {
                const size = 1 << (w >>> 30);
                const load = !!(w & 0xc00000);
                const offset = BigInt((w >>> 10 & 4095)*size);
                return boundary(() => {
                    const va = BigInt.asUintN(64,(rn===31?state.sp:x[rn])+offset);
                    if (va%BigInt(size)) throw new Abort(va,!load,0x21);
                    const addr = mmu.resolve(va,!load);
                    let value;
                    if (addr>=BASE && addr+size<=ram.end) {
                        if (load) value=ram.load(addr,size);
                        else ram.store(addr,size,x[rd]);
                    } else if (load && addr+size<=rom.byteLength) {
                        value=size===8 ? rom.getBigUint64(addr,true) : BigInt(rom['getUint'+size*8](addr,true));
                    } else if (addr>=0x09000000 && addr<0x09001000 && !(addr&3)) {
                        const off=addr-0x09000000;
                        if (load) value=BigInt(off===0x18?0x90:serial[off/4]);
                        else if (!off) {
                            const ch=String.fromCharCode(Number(x[rd]&255n));
                            uart+=ch;
                            onSerial?.(ch);
                        } else serial[off/4]=Number(x[rd]&0xffffffffn);
                    } else if (size===4 && addr>=0x08000000 && addr<0x08020000) {
                        value=BigInt(timer.access(addr-0x08000000,load,x[rd]));
                    } else if (device && size===4 && addr>=0xa000000 && addr<0xa000200) {
                        if (load) value=BigInt(device.read(addr-0xa000000));
                        else {
                            const pending=device.write(addr-0xa000000,Number(x[rd]&0xffffffffn));
                            if (pending) return pending.then(()=>p+4);
                        }
                    } else throw new Abort(va,!load,0x10);
                    if (load && rd!==31) x[rd]=extend(w,size,value);
                    return p+4;
                });
            } else if (is(0xffffffe0,0xd53b4220) || is(0xffffffe0,0xd51b4220) ||
                       is(0xfffff0df,0xd50340df) || w===0xd503207f) {
                return boundary(()=>{
                    if (w===0xd503207f) timer.wait();
                    else {
                        let bits=daif|(masked?128:0);
                        const mask=(w>>>8&15)<<6;
                        if (is(0xffffffe0,0xd53b4220)) {
                            if (rd!==31) x[rd]=BigInt(bits);
                        } else if (is(0xffffffe0,0xd51b4220)) bits=Number(x[rd]&960n);
                        else bits=w&32 ? bits&~mask : bits|mask;
                        masked=!!(bits&128);
                        daif=bits&0x340;
                    }
                    return p+4;
                });
            } else if ([0xd53be000,0xd53be040,0xd53be300,0xd53be320,0xd53be340,
                        0xd51be300,0xd51be320,0xd51be340].includes((w&~31)>>>0)) {
                return boundary(()=>{
                    const value=timer.sys((w&~31)>>>0,x[rd]);
                    if (value!==undefined && rd!==31) x[rd]=value;
                    return p+4;
                });
            } else if (is(0xfffff0ff,0xd50330bf) || is(0xfffff0ff,0xd503309f) || w===0xd5033fdf) {
                // DSB SY and ISB: single CPU, ordered device completion, no TLB.
                return boundary(()=>p+4);
            } else if (is(0xffffffe0,0xd5382040) || is(0xffffffe0,0xd5382000)) {
                return boundary(()=>{
                    if(rd!==31)x[rd]=(w&64)?mmu.tcr:mmu.root;
                    return p+4;
                });
            } else if (is(0xffffffe0,0xd5182000) || is(0xffffffe0,0xd5182040) ||
                       is(0xffffffe0,0xd5181000) || is(0xffffffe0,0xd5386000)) {
                return boundary(() => {
                    switch (w & 0xffe0) {
                        case 0x2000: mmu.root=x[rd]; break;
                        case 0x2040: mmu.tcr=x[rd]; break;
                        case 0x6000: if (rd!==31) x[rd]=far; break;
                        case 0x1000:
                            if (x[rd]&1n && ![0x800019n,0x18080351cn].includes(mmu.tcr)) throw Error("Unsupported TCR");
                            regs.set(0xd5181000,x[rd]);
                            blocks.clear();
                            mmu.enabled=!!(x[rd]&1n);
                    }
                    return p+4;
                });
            } else if (is(0xffffffe0,0xd518c000)) {
                return boundary(() => {
                    if (x[rd] & 2047n || x[rd] > 0xffffffffn) throw Error("Invalid VBAR");
                    vbar = Number(x[rd]);
                    return p+4;
                });
            } else if (is(0xffffffe0,0xd5384240) || is(0xffffffe0,0xd5385200) || is(0xffffffe0,0xd5384020)) {
                return boundary(() => {
                    const reg = (w & 0xffe0);
                    if (rd !== 31) x[rd] = BigInt(reg === 0x4240 ? 4 : reg === 0x5200 ? esr : elr);
                    return p+4;
                });
            } else if (is(0xffe0001f,0xd4000001)) {
                return boundary(() => {
                    if (exception) throw Error("Nested exception unsupported");
                    savedMask=masked; masked=true; exception=true;
                    elr = p+4;
                    esr = 0x56000000 + (w >>> 5 & 65535);
                    return vbar+0x200; // synchronous exception, current EL using SP_EL1
                });
            } else if (w === 0xd69f03e0) {
                return boundary(() => {
                    if (!exception) throw Error("Unexpected ERET");
                    masked=savedMask; exception=false;
                    return elr;
                });
            } else if (w === 0xd4000002) {
                return boundary(() => {
                    if (x[0] !== 0x84000008n) throw Error("Unknown PSCI call");
                    halted = true;
                    return p+4;
                });
            } else if (is(0x3f200c00,0x38200800) || is(0x3f200000,0x38000000)) {
                const bytes=1<<(w>>>30), regOffset=!!(w&0x200000), mode=w>>>10&3;
                const rm=w>>>16&31, option=w>>>13&7;
                return boundary(()=>{
                    const base=rn===31?state.sp:x[rn];
                    const delta=regOffset ? (option&4?BigInt.asIntN:BigInt.asUintN)(option&1?64:32,x[rm])*
                        BigInt(w&4096?bytes:1) : BigInt(w<<11>>23);
                    const addr=BigInt.asUintN(64,base+(!regOffset&&mode===1?0n:delta));
                    if(w&0xc00000) {
                        const v=access(addr,bytes);
                        if(rd!==31)x[rd]=extend(w,bytes,v);
                    } else access(addr,bytes,x[rd]);
                    if(!regOffset && mode&1) {
                        if(rn===31) state.sp=base+delta;
                        else x[rn]=base+delta;
                    }
                    return p+4;
                });
            } else if (is(0x3e000000,0x28000000) && !(w&0x40000000) && (w>>>23&3)) {
                const size=wide?8:4, mode=w>>>23&3, rt2=w>>>10&31;
                const offset=BigInt((w<<10>>25)*size);
                return boundary(()=>{
                    const base=rn===31?state.sp:x[rn];
                    const addr=mode===1?base:base+offset;
                    const second=addr+BigInt(size);
                    if (w&0x400000) {
                        const a=access(addr,size),b=access(second,size);
                        if(rd!==31)x[rd]=a;
                        if(rt2!==31)x[rt2]=b;
                    } else {
                        access(addr,size,x[rd]);
                        access(second,size,x[rt2]);
                    }
                    if(mode!==2) {
                        if(rn===31) state.sp=base+offset;
                        else x[rn]=base+offset;
                    }
                    return p+4;
                });
            } else if (is(0xbf000000,0x18000000)) {
                return boundary(()=>{
                    const v=access(BigInt(p+((w<<8>>13)*4)),w&0x40000000?8:4);
                    if(rd!==31)x[rd]=v;
                    return p+4;
                });
            } else if ([0xd518a200,0xd5181040,0xd5381040,0xd5380700,0xd5380400,
                        0xd51bd040,0xd53bd040,0xd53800a0,0xd5381000,0xd53b0020].includes((w&~31)>>>0)) {
                return boundary(()=>{
                    const key=(w&~0x20001f)>>>0;
                    if (w&0x200000) {
                        if(rd!==31)x[rd]=regs.get(key)??0n;
                    } else regs.set(key,x[rd]);
                    return p+4;
                });
            } else if ([0xd508871f,0xd508751f,0xd503379f,0xd503201f].includes(w)) {
                return boundary(()=>p+4);
            } else return boundary(()=>{
                const result=integer(w,p,state);
                if(result===undefined) throw Error("Unsupported instruction 0x"+w.toString(16)+" at 0x"+p.toString(16));
                return result;
            });
        }
        if (p === start) throw Error("Unsupported instruction or address at 0x"+p.toString(16));
        return finish(i32(p));
    }
    function run(limit = 10000) {
        state.sp=0n;
        state.flags={N:false,Z:false,C:false,V:false};
        serial.fill(0); serial[12]=0x300;
        regs.clear();
        regs.set(0xd5180700,1n); // 36 physical address bits
        regs.set(0xd5180400,0x11n);
        regs.set(0xd51800a0,0x80000000n);
        regs.set(0xd51b0020,0x8444c004n);
        timer=new Timer(); masked=true; daif=0x340;
        pc = 0;
        x.fill(0n);
        halted = exception = false;
        vbar = elr = esr = 0;
        uart = "";
        if (mmu.enabled) blocks.clear();
        mmu.reset();
        far=0n;
        return resume();
        function resume() {
            while (!halted) {
                if (--limit < 0) throw Error("Dispatch budget exhausted");
                // Deterministic block clock, accelerated through idle waits.
                timer.count++;
                if (!masked && !exception && timer.pending) {
                    savedMask=masked;
                    masked=exception=true;
                    elr=pc;
                    pc=vbar+0x280;
                }
                const physical=mmu.enabled ? mmu.resolve(BigInt(pc),false,true) : pc;
                const version=physical>=BASE ? ram.generation(physical) : 0;
                if(trace) trace(pc);
                let block=blocks.get(pc);
                if (!block || block.physical!==physical || block.version!==version) {
                    block={physical,version,run:translate(pc,physical)};
                    blocks.set(pc,block);
                }
                try {
                    const next = block.run(16384);
                    if (typeof next !== "number") return next.then(target=>{pc=target; return resume();});
                    pc=next>>>0;
                } catch (e) {
                    if (!(e instanceof Abort) || exception || !vbar) throw e;
                    savedMask=masked; masked=true; exception=true;
                    far=e.address;
                    esr=e.syndrome;
                    elr=pc;
                    pc=vbar+0x200;
                }
            }
            return {x,uart,blocks:blocks.size};
        }
    }
    return run;
}
