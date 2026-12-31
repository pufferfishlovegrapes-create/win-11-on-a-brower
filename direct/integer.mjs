// A64 integer fallback for firmware. The hot Wasm path runs first.
const u=BigInt.asUintN, s=BigInt.asIntN;
const ones=n=>(1n<<BigInt(n))-1n;
const rotate=(v,r,n)=>u(n,(v>>BigInt(r))|(v<<BigInt(n-r)));
function bitmask(w,n) {
    const imms=w>>>10&63;
    const len=31-Math.clz32((w>>>16&64)|(~imms&63));
    const size=1<<len;
    const bits=(imms&(size-1))+1;
    if (size>n || size<2 || bits===size) throw Error("Reserved bitmask");
    let v=rotate(ones(bits),w>>>16&(size-1),size);
    for(let i=size;i<n;i*=2) v|=v<<BigInt(i);
    return v;
}
function cond(flags,c) {
    const {N,Z,C,V}=flags;
    const pass=[Z,C,N,V,C&&!Z,N===V,!Z&&N===V,true][c>>1];
    return c===15 || (c&1 ? !pass : pass);
}
export function integer(w,p,state) {
    const {x}=state;
    const n=w>>>31?64:32, d=w&31, a=w>>>5&31, b=w>>>16&31;
    const A=u(n,x[a]), B=u(n,x[b]);
    const is=(mask,bits)=>((w&mask)>>>0)===bits;
    const put=(v,sp=false)=>{
        if (d!==31) x[d]=u(n,v);
        else if(sp) state.sp=u(n,v);
    };
    const shift=(v,r,k)=>{
        if(r>=n) throw Error("Invalid shift");
        if(k===3) return rotate(v,r,n);
        const count=BigInt(r);
        return k===0 ? u(n,v<<count) : k===1 ? v>>count : s(n,v)>>count;
    };
    const flags=(v,C=false,V=false)=>{
        state.flags={N:s(n,v)<0n,Z:u(n,v)===0n,C,V};
    };
    if(is(0xfc000000,0x94000000)) {
        x[30]=BigInt(p+4);
        return p+(w<<6>>4);
    } else if(is(0xfffffc1f,0xd63f0000)) {
        const target=x[a];
        if (target>0xffffffffn || target%4n) throw Error("Unsupported BLR address");
        x[30]=BigInt(p+4);
        return Number(target);
    } else if(is(0x7e000000,0x36000000)) {
        const bit=(w>>>26&32)|(w>>>19&31);
        if (Boolean(x[d]&(1n<<BigInt(bit)))===!!(w&0x1000000)) return p+((w<<13>>18)*4);
    } else if(is(0xff000010,0x54000000)) {
        if(cond(state.flags,w&15)) return p+((w<<8>>13)*4);
    } else if(is(0x9f000000,0x90000000)) {
        const pages=(w<<8>>13)*4+(w>>>29&3);
        put(BigInt(p-p%4096+pages*4096));
    } else if(is(0x7f800000,0x12800000)) {
        put(~(BigInt(w>>>5&65535)<<BigInt((w>>>21&3)*16)));
    } else if(is(0x1f200000,0x0b200000)) {
        const opt=w>>>13&7, left=a===31?u(n,state.sp):A;
        const extended=(opt&4?s:u)(8<<(opt&3),B);
        const right=u(n,extended<<BigInt(w>>>10&7));
        const sub=!!(w&0x40000000), v=sub?left-right:left+right;
        const signed=s(n,left)+(sub?-s(n,right):s(n,right));
        if(w&0x20000000) flags(v,sub?left>=right:v>ones(n),signed!==s(n,v));
        put(v,!(w&0x20000000));
    } else if(is(0x7ffffc00,0x5ac00800)||is(0xfffffc00,0xdac00c00)) {
        const size=(w&1024)?64:32;
        let v=0n;
        for(let i=0;i<n;i+=8) v|=((A>>BigInt(i))&255n)<<BigInt(i^(size-8));
        put(v);
    } else if(is(0xff600000,0x9b200000)) {
        const widen=w&0x800000?u:s;
        const product=widen(32,A)*widen(32,B);
        put(x[w>>>10&31]+(w&32768?-product:product));
    } else if(is(0x7fe00000,0x1b000000)) {
        put(x[w>>>10&31]+(w&32768?-A*B:A*B));
    } else if(is(0x7fe0f800,0x1ac00800)) {
        put(!B?0n:w&1024?s(n,A)/s(n,B):A/B);
    } else if(is(0x1f800000,0x11000000)||is(0x1f200000,0x0b000000)) {
        const imm=!!(w&0x10000000), sub=!!(w&0x40000000), set=!!(w&0x20000000);
        const left=imm&&a===31 ? u(n,state.sp) : A;
        const right=imm ? BigInt((w>>>10&4095)<<(w&0x400000?12:0))
            : u(n,shift(B,w>>>10&63,w>>>22&3));
        const v=sub?left-right:left+right;
        const signed=s(n,left)+(sub?-s(n,right):s(n,right));
        if(set) flags(v,sub?left>=right:v>ones(n),signed!==s(n,v));
        put(v,imm&&!set);
    } else if(is(0x1f800000,0x12000000)||is(0x1f000000,0x0a000000)) {
        const imm=!!(w&0x10000000), op=w>>>29&3;
        let rhs=imm?bitmask(w,n):shift(B,w>>>10&63,w>>>22&3);
        if(!imm && w&0x200000) rhs=~rhs;
        const v=op===1?A|rhs:op===2?A^rhs:A&rhs;
        if(op===3) flags(v);
        put(v,imm&&op!==3);
    } else if(is(0x3fe00410,0x3a400000)) {
        if(cond(state.flags,w>>>12&15)) {
            const right=w&2048?BigInt(b):B, sub=!!(w&0x40000000);
            const v=sub?A-right:A+right;
            const signed=s(n,A)+(sub?-s(n,right):s(n,right));
            flags(v,sub?A>=right:v>ones(n),signed!==s(n,v));
        } else state.flags={N:!!(w&8),Z:!!(w&4),C:!!(w&2),V:!!(w&1)};
    } else if(is(0x3fe00800,0x1a800000)) {
        let v=w&0x40000000?~B:B;
        if(w&1024) v++;
        put(cond(state.flags,w>>>12&15)?A:v);
    } else if(is(0x1f800000,0x13000000)) {
        const r=w>>>16&63, top=w>>>10&63, op=w>>>29&3;
        if(r>=n || top>=n || op===3) throw Error("Invalid bit field");
        const width=top<r?top+1:top-r+1, offset=BigInt(top<r?n-r:0);
        const value=A>>BigInt(top<r?0:r);
        const field=(op===0?s(width,value):u(width,value))<<offset;
        put(op===1?(x[d]&~(ones(width)<<offset))|field:field);
    } else if(is(0x7fe0f000,0x1ac02000)) {
        put(shift(A,Number(B%BigInt(n)),w>>>10&3));
    } else return undefined;
    return p+4;
}
