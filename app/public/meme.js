// 热梗动图工坊：模板片段 3 秒 + 热榜文案 + 文字动效 → 直接出 GIF（纯前端，不调模型）
import {gifEncode,gifPalette,gifIndexFrame,GIF_LIMITS} from './gif.js?v=meme4';

const MEME_WORDS=['我裂开了','笑不活了','绷不住了','已老实','演我本人','先笑为敬','求你别说了','这不就是我','笑死我了','真的会谢'];

const STYLE={pos:'bottom',anim:'type',tone:'normal',text:'我裂开了'};

export function memePage(){
 return `<div class="shell meme-page">
  <header class="page-heading meme-head"><div><span class="eyebrow">HOT MEME GIF</span><h1 class="display-title">热梗，<em>动起来。</em></h1><p>挑 3 秒片段，配一句热榜文案，直接出 GIF。不消耗生成额度。</p></div><a class="wy-button" href="#/">回到首页 <span class="btn-icon"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg></span></a></header>
  <div class="meme-grid">
   <div class="meme-stage"><canvas id="meme-canvas" width="${GIF_LIMITS.maxW_meme}" height="746" aria-label="动图预览"></canvas><div class="meme-stage-bar"><span id="meme-status">改文案、换样式都会实时预览</span><button class="wy-button" id="meme-gen">生成动图</button></div></div>
   <div class="meme-controls">
    <div class="meme-block"><span class="meme-label">文案 <small>最多 18 字</small></span><input id="meme-text" class="meme-input" maxlength="18" value="我裂开了" placeholder="写一句你想配的字"><div class="meme-chips" id="meme-hots"></div></div>
    <div class="meme-block"><span class="meme-label">文字位置</span><div class="seg" id="seg-pos"><button data-v="top">顶部</button><button data-v="mid">中间</button><button data-v="bottom" class="on">底部</button></div></div>
    <div class="meme-block"><span class="meme-label">出现方式</span><div class="seg" id="seg-anim"><button data-v="type" class="on">逐字打出</button><button data-v="pop">整句弹出</button><button data-v="shake">抖动入画</button></div></div>
    <div class="meme-block"><span class="meme-label">画面</span><div class="seg" id="seg-tone"><button data-v="normal" class="on">原色</button><button data-v="bw">黑白</button><button data-v="retro">复古</button></div></div>
    <div class="meme-block"><span class="meme-label">选一个片段</span><div class="meme-tpls" id="meme-tpls"></div></div>
    <div class="meme-block"><span class="meme-label">从第几秒开始 <b id="meme-at">0.0s</b></span><input type="range" id="meme-seek" min="0" max="6" step="0.2" value="0"></div>
    <p class="meme-tip">GIF 规格：480 宽 · 6 帧/秒 · 约 2.1 秒循环 · 自动压到 640KB 以内</p>
   </div>
  </div>
 </div>`;
}

export function mountMeme(root,{templates=[],toast=()=>{}}={}){
 const canvas=root.querySelector('#meme-canvas');
 if(!canvas)return;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 const W=canvas.width,H=canvas.height;
 let tpl=templates.find(t=>t.available)||templates[0];
 let startAt=0;
 const video=document.createElement('video');
 video.muted=true;video.playsInline=true;video.preload='auto';video.crossOrigin='anonymous';
 const state={...STYLE};

 // 热梗词条
 const hots=root.querySelector('#meme-hots');
 fetch('hot-topics.json').then(r=>r.json()).catch(()=>[]).then(list=>{
  const hot=(Array.isArray(list)?list:[]).map(i=>String(i.word||'').trim()).filter(w=>w&&w.length<=10).slice(0,6);
  const pool=[...MEME_WORDS,...hot];
  hots.innerHTML=pool.map(w=>`<button class="meme-chip" data-w="${w.replace(/"/g,'&quot;')}">${w}</button>`).join('');
 });

 // 片段选择
 const tpls=root.querySelector('#meme-tpls');
 tpls.innerHTML=templates.map((t,i)=>`<button class="meme-tpl ${i===0?'on':''}" data-id="${t.id}" title="${t.title}"><img src="${t.cover}" alt=""></button>`).join('');

 function loadVideo(){
  if(!tpl)return;
  video.src=tpl.video;
  video.addEventListener('loadedmetadata',()=>{
   const maxAt=Math.max(0,Math.min(6,(video.duration||3)-3));
   const seek=root.querySelector('#meme-seek');
   seek.max=String(maxAt);
   if(startAt>maxAt){startAt=maxAt;seek.value=String(maxAt)}
   seekTo(startAt).then(()=>paint(1)).catch(()=>{});
  },{once:true});
  video.addEventListener('loadeddata',()=>{if(!video.currentTime)paint(1)},{once:true});
  video.load();
 }

 function seekTo(t){
  return new Promise(ok=>{
   const done=()=>{video.removeEventListener('seeked',done);ok()};
   video.addEventListener('seeked',done);
   video.currentTime=Math.max(0,Math.min((video.duration||3)-0.05,t));
  });
 }

 function toneFilter(){
  return state.tone==='bw'?'grayscale(1) contrast(1.1)':state.tone==='retro'?'sepia(.55) contrast(1.05) saturate(1.2)':'none';
 }

 function drawFrameText(progress){
  const text=state.text.trim();
  if(!text)return;
  const size=Math.round(W*(state.pos==='mid'?0.13:0.105));
  ctx.save();
  ctx.font=`700 ${size}px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif`;
  ctx.textAlign='center';ctx.textBaseline='middle';
  let shown=text;
  let scale=1,dy=0;
  if(state.anim==='type')shown=text.slice(0,Math.max(1,Math.ceil(text.length*Math.min(1,progress*1.6))));
  if(state.anim==='pop'){const p=Math.min(1,progress*2.2);scale=1+Math.sin(p*Math.PI)*0.18}
  if(state.anim==='shake'){const s=Math.sin(progress*Math.PI*6);dy=s*size*0.06;scale=1}
  const x=W/2, y=state.pos==='top'?H*0.16:state.pos==='mid'?H*0.5:H*0.84;
  ctx.translate(x,y+dy);ctx.scale(scale,scale);
  ctx.lineJoin='round';ctx.miterLimit=2;
  ctx.shadowColor='rgba(0,0,0,.45)';ctx.shadowBlur=size*0.28;
  ctx.lineWidth=size*0.24;ctx.strokeStyle='rgba(12,8,20,.92)';
  ctx.strokeText(shown,0,0);
  ctx.shadowBlur=0;
  ctx.fillStyle='#fff';ctx.fillText(shown,0,0);
  ctx.restore();
 }

 function paint(progress=1,alpha=1){
  if(!tpl)return;
  const vw=video.videoWidth||1080, vh=video.videoHeight||1920;
  const scale=Math.max(W/vw,H/vh);
  const dw=vw*scale, dh=vh*scale;
  ctx.save();
  ctx.filter=toneFilter();
  ctx.drawImage(video,(W-dw)/2,(H-dh)/2,dw,dh);
  ctx.restore();
  drawFrameText(progress);
  if(alpha<1){ctx.globalAlpha=alpha;ctx.globalAlpha=1}
 }

 // ---- 交互 ----
 root.querySelector('#meme-text').addEventListener('input',e=>{state.text=e.target.value;paint(1)});
 hots.addEventListener('click',e=>{
  const b=e.target.closest('.meme-chip');if(!b)return;
  state.text=b.dataset.w;root.querySelector('#meme-text').value=state.text;paint(1);
 });
 root.querySelectorAll('.seg').forEach(seg=>{
  const key=seg.id.replace('seg-','');
  seg.addEventListener('click',e=>{
   const b=e.target.closest('button');if(!b)return;
   seg.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b));
   state[key]=b.dataset.v;paint(1);
  });
 });
 tpls.addEventListener('click',e=>{
  const b=e.target.closest('.meme-tpl');if(!b)return;
  tpls.querySelectorAll('.meme-tpl').forEach(x=>x.classList.toggle('on',x===b));
  tpl=templates.find(t=>t.id===b.dataset.id);startAt=0;loadVideo();
 });
 root.querySelector('#meme-seek').addEventListener('input',async e=>{
  startAt=Number(e.target.value);
  root.querySelector('#meme-at').textContent=startAt.toFixed(1)+'s';
  await seekTo(startAt);paint(1);
 });
 root.querySelector('#meme-seek').addEventListener('change',async e=>{await seekTo(startAt);paint(1)});

 const status=root.querySelector('#meme-status');
 const btn=root.querySelector('#meme-gen');

 btn.addEventListener('click',async()=>{
  if(!tpl||btn.disabled)return;
  btn.disabled=true;
  const say=s=>{status.textContent=s};
  const text=(root.querySelector('#meme-text').value||'').trim();
  try{
   // 先走服务端：ffmpeg + libass 烧字 + gifsicle 收体积，成片更清晰也更小
   try{
    say('服务端转码中…（第一次要 2–4 秒）');
    const r=await fetch('/api/gif',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({src:tpl.video,start:Number(startAt.toFixed(2)),duration:2.1,text,pos:state.pos==='mid'?'middle':state.pos,mode:state.anim,tone:state.tone==='normal'?'original':state.tone})});
    if(!r.ok)throw Error('SERVER_GIF_'+r.status);
    const blob=await r.blob();
    if(blob.size<3000)throw Error('SERVER_GIF_EMPTY');
    const dims=r.headers.get('x-gif-dims')||'';
    download(blob,`已生成 ${dims||''} · ${(blob.size/1024).toFixed(0)} KB，下载已开始`);
    toast('动图生成好了，可以直接发。');
    return;
   }catch(err){
    say('服务端没转成，改用浏览器编码…');
   }
   // 兜底：浏览器端编码，不依赖服务端
   const frames=GIF_LIMITS.frames_meme;
   const palette=gifPalette();
   const idxFrames=[];
   for(let i=0;i<frames;i++){
    const at=startAt+ (i/frames)*3;
    await seekTo(at);
    paint((i+1)/frames);
    idxFrames.push(gifIndexFrame(ctx.getImageData(0,0,W,H).data,palette,W));
    say(`合成第 ${i+1}/${frames} 帧…`);
   }
   say('正在编码 GIF…');
   const blob=gifEncode(idxFrames,W,H,GIF_LIMITS.delay_meme);
   download(blob,`已生成 ${W}×${H} · ${(blob.size/1024).toFixed(0)} KB，下载已开始`);
   toast('动图生成好了，可以直接发。');
  }catch(err){
   say('这次没生成成功，换个片段或文案再试。');
   toast('动图生成失败，再点一次试试。');
  }finally{
   btn.disabled=false;  // 任何分支都要放开，否则按钮会一直点不动
  }
 });

 function download(blob,msg){
  const name='RECAST-meme-'+Date.now().toString(36)+'.gif';
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),20000);
  status.textContent=msg;
 }
 loadVideo();
 return {ready:true};
}
