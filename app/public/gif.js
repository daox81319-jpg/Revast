// GIF89a 编码器（无依赖，浏览器端跑）：216 色固定调色板 + 标准 LZW。
// 供「存成动图」和「热梗动图工坊」共用。
export const GIF_LIMITS={maxW:380,frames:12,delay:20,maxW_meme:420,frames_meme:14,delay_meme:15};
export function gifPalette(){
 const p=[];
 for(let r=0;r<6;r++)for(let g=0;g<6;g++)for(let b=0;b<6;b++)p.push([Math.round(r*51),Math.round(g*51),Math.round(b*51)]);
 while(p.length<256)p.push([0,0,0]); // 补满 256 色，GIF 全局色表必须整块
 return p;
}
const BAYER=[[0,8,2,10],[12,4,14,6],[3,11,1,9],[15,7,13,5]];
export function gifIndexFrame(data,palette,width,dither=true){
 const h=data.length/4/(width||1);
 const idx=new Uint8Array(data.length/4),cache=new Map();
 for(let i=0,j=0;i<data.length;i+=4,j++){
  let r=data[i],g=data[i+1],b=data[i+2];
  if(dither&&width){
   const x=j%width,y=(j/width)|0;
   const plain=(r>236&&g>236&&b>236)||(r<18&&g<18&&b<18);
   if(!plain){
    const off=((BAYER[y&3][x&3]+0.5)/16-0.5)*34; // 有序抖动，抵消 6×6×6 调色板的色带；纯白/纯黑不抖，保证文字干净
    r=Math.max(0,Math.min(255,r+off));g=Math.max(0,Math.min(255,g+off));b=Math.max(0,Math.min(255,b+off));
   }
  }
  const key=(r>>3<<10)|(g>>3<<5)|(b>>3);
  let v=cache.get(key);
  if(v===undefined){
   let best=0,bd=Infinity;
   for(let k=0;k<216;k++){const c=palette[k];const d=(c[0]-r)**2+(c[1]-g)**2+(c[2]-b)**2;if(d<bd){bd=d;best=k}}
   v=best;cache.set(key,v);
  }
  idx[j]=v;
 }
 return idx;
}
// GIF LZW：标准变长编码，next 超过 2^codeSize 时加宽，满 4095 发 clear 重置
export function gifLzw(min,idx){
 const clear=1<<min,eoi=clear+1;
 const out=[];let cur=0,bits=0,codeSize=min+1,next=eoi+1,dict=new Map();
 const emit=c=>{cur|=c<<bits;bits+=codeSize;while(bits>=8){out.push(cur&255);cur>>>=8;bits-=8}};
 const reset=()=>{dict=new Map();next=eoi+1;codeSize=min+1};
 emit(clear);
 let prefix=idx[0];
 for(let i=1;i<idx.length;i++){
  const k=idx[i],key=prefix*256+k;
  if(dict.has(key)){prefix=dict.get(key);continue}
  emit(prefix);
  dict.set(key,next++);
  if(next>4095){emit(clear);reset()}
  else if(next>(1<<codeSize)&&codeSize<12)codeSize++;
  prefix=k;
 }
 emit(prefix);emit(eoi);
 if(bits>0)out.push(cur&255);
 return out;
}
export function gifEncode(frames,w,h,delay=20){
 const palette=gifPalette(),bytes=[];
 const push=(...a)=>{for(const v of a)bytes.push(v)};
 const str=s=>{for(const ch of s)bytes.push(ch.charCodeAt(0))};
 str('GIF89a');push(w&255,w>>8,h&255,h>>8,0xF7,0,0);
 for(const c of palette)push(c[0],c[1],c[2]);
 push(0x21,0xff,0x0b);str('NETSCAPE2.0');push(3,1,0,0,0);
 for(const idx of frames){
  push(0x21,0xf9,4,0x04,delay&255,delay>>8,0,0);
  push(0x2c,0,0,0,0,w&255,w>>8,h&255,h>>8,0);
  const min=8,data=gifLzw(min,idx);
  push(min);
  for(let i=0;i<data.length;i+=255){const n=Math.min(255,data.length-i);push(n);for(let k=0;k<n;k++)push(data[i+k])}
  push(0);
 }
 push(0x3b);
 return new Blob([new Uint8Array(bytes)],{type:'image/gif'});
}
