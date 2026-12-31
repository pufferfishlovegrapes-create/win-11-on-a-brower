// Dedicated worker. Read the selected local disk only on a guest request.
import {machine} from "./cpu.mjs";
import {Ram,BASE} from "./memory.mjs";
import {Block} from "./block.mjs";

self.onmessage=async ({data:{rom,dtb,iso,limit}})=>{
    const ram=new Ram();
    let reads=0, count=0, lastPC=0, line="";
    const disk=iso && {
        size:iso.size, readOnly:true,
        async read(offset,buffers) {
            reads++;
            for (const b of buffers) {
                b.set(new Uint8Array(await iso.slice(offset,offset+b.length).arrayBuffer()));
                offset+=b.length;
            }
        }
    };
    const device=disk?new Block(ram,disk):undefined;
    const status=()=>({dispatches:count,pc:"0x"+lastPC.toString(16),reads,pages:ram.pages.size});
    try {
        if (disk && (!disk.size || disk.size%512)) throw Error("Invalid image size");
        const tree=new Uint8Array(await dtb.arrayBuffer());
        const header=new DataView(tree.buffer);
        if(header.getUint32(0)!==0xd00dfeed || header.getUint32(4)>tree.length)
            throw Error("Invalid device tree");
        ram.transfer(BASE,tree.subarray(0,header.getUint32(4)),true);
        const run=machine(new Uint8Array(await rom.arrayBuffer()),{
            ram,device,
            onSerial(c) {
                if(c==="\n" || line.length>=512) { postMessage({uart:line}); line=""; }
                else line+=c;
            },
            trace(pc) {
                lastPC=pc;
                if(++count%10000000===0) postMessage(status());
            }
        });
        await run(limit);
        postMessage({...status(),done:true,shutdown:true,line});
    } catch(e) {
        postMessage({...status(),done:true,error:e.message,line,deviceError:device?.lastError?.message});
    }
};
