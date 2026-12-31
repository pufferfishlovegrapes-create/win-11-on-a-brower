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
const i32 = n => [0x41, ...leb(n, true)];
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

export function machine(bytes) {
    const rom = new DataView(Uint8Array.from(bytes).buffer);
    const memory = new WebAssembly.Memory({initial:Math.ceil((256 + rom.byteLength)/65536)});
    new Uint8Array(memory.buffer,256).set(new Uint8Array(rom.buffer));
    const x = new BigUint64Array(memory.buffer,0,32);
    const blocks = new Map();
    let pc = 0, uart = "", halted = false;
    let vbar = 0, elr = 0, esr = 0, exception = false;
    function translate(start) {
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
        for (; p < start + 256; p += 4) {
            if (p + 4 > rom.byteLength) break;
            const w = rom.getUint32(p,true), rd = w & 31, rn = w >>> 5 & 31;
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
            } else if (is(0xfc000000,0x14000000)) {
                return finish(i32(p + (w << 6 >> 4)));
            } else if (is(0x7e000000,0x34000000)) {
                const target = p + (w << 8 >> 11);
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
                // LDRB post-index #1. Check the full address before i32.wrap
                // so high addresses cannot alias the ROM or register file.
                body.push(...get(rn),...i64(rom.byteLength),0x5a,0x04,0x40,0x00,0x0b,
                    ...put(rd,[...get(rn),0xa7,0x31,0,...leb(256)]),
                    ...put(rn,[...get(rn),...i64(1),0x7c]));
            } else if (is(0xfffffc00,0xb9000000) && rn !== 31) {
                return boundary(() => {
                    if (x[rn] !== 0x09000000n) throw Error("Unknown MMIO");
                    uart += String.fromCharCode(Number(x[rd] & 255n));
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
                    exception = true;
                    elr = p+4;
                    esr = 0x56000000 + (w >>> 5 & 65535);
                    return vbar+0x200; // synchronous exception, current EL using SP_EL1
                });
            } else if (w === 0xd69f03e0) {
                return boundary(() => {
                    if (!exception) throw Error("Unexpected ERET");
                    exception = false;
                    return elr;
                });
            } else if (w === 0xd4000002) {
                return boundary(() => {
                    if (x[0] !== 0x84000008n) throw Error("Unknown PSCI call");
                    halted = true;
                    return p+4;
                });
            } else break;
        }
        if (p === start) throw Error("Unsupported instruction or address at 0x"+p.toString(16));
        return finish(i32(p));
    }
    function run(limit = 10000) {
        pc = 0;
        x.fill(0n);
        halted = exception = false;
        vbar = elr = esr = 0;
        uart = "";
        while (!halted) {
            if (--limit < 0) throw Error("Dispatch budget exhausted");
            if (!blocks.has(pc)) blocks.set(pc,translate(pc));
            pc = blocks.get(pc)(16384) >>> 0;
        }
        return {x,uart,blocks:blocks.size};
    }
    return run;
}
