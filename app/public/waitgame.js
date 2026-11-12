// 「水果大丰收」等待小游戏：接住掉下来的水果，金果五倍、连击翻倍、炸弹掉命。
// 机制依据（本地无法联网检索，用通用设计常识）：变比率奖励（金果随机）、
// 连击与损失厌恶（断了归零）、近失反馈（差一点擦到）、进度可见（等级/图鉴）、自我竞争（最高分）。
const KEY='recast.waitgame.v1';
const SOUND_KEY='recast.waitgame.sound';

const FRUITS=[
 {id:'apple', e:'🍎', c:'#e5484d', pts:1, size:42},
 {id:'orange',e:'🍊', c:'#f97316', pts:1, size:42},
 {id:'lemon', e:'🍋', c:'#eab308', pts:1, size:40},
 {id:'grape', e:'🍇', c:'#8b5cf6', pts:2, size:40},
 {id:'peach', e:'🍑', c:'#fb7185', pts:2, size:42},
 {id:'pear',  e:'🍐', c:'#84cc16', pts:2, size:42},
 {id:'straw', e:'🍓', c:'#ef4444', pts:2, size:38},
 {id:'melon', e:'🍉', c:'#22c55e', pts:3, size:50},
];
const GOLD_MULT=5;

function soundOn(){try{return localStorage.getItem(SOUND_KEY)!=='off'}catch{return true}}
let actx=null;
function audio(){
 if(!actx){const C=window.AudioContext||window.webkitAudioContext;if(!C)return null;actx=new C()}
 if(actx.state==='suspended')actx.resume().catch(()=>{});
 return actx;
}
function tone(freq,dur=.08,type='triangle',vol=.05,delay=0,slideTo){
 if(!soundOn())return;
 const a=audio();if(!a)return;
 const t0=a.currentTime+delay;
 const o=a.createOscillator(),g=a.createGain();
 o.type=type;o.frequency.setValueAtTime(freq,t0);
 if(slideTo)o.frequency.exponentialRampToValueAtTime(Math.max(40,slideTo),t0+dur);
 g.gain.setValueAtTime(0,t0);
 g.gain.linearRampToValueAtTime(vol,t0+0.012);
 g.gain.exponentialRampToValueAtTime(0.0001,t0+dur);
 o.connect(g);g.connect(a.destination);
 o.start(t0);o.stop(t0+dur+0.02);
}
function sfxCatch(combo,pts){tone(520+Math.min(combo,16)*38,.07,'triangle',.05);if(pts>=2)tone(880+Math.min(combo,10)*30,.06,'sine',.035,.04)}
function sfxGold(){[0,.07,.14].forEach((d,i)=>tone([784,1046,1319][i],.12,'sine',.055,d))}
function sfxBomb(){tone(190,.28,'sawtooth',.07,0,60);tone(90,.3,'square',.05,.02,50)}
function sfxMiss(){tone(240,.1,'sine',.03,0,150)}
function sfxLevel(){tone(660,.1,'sine',.05,0);tone(990,.12,'sine',.05,.1)}
function sfxOver(){[0,.13,.28].forEach((d,i)=>tone([523,392,262][i],.2,'triangle',.06,d))}

function load(){
 try{const d=JSON.parse(localStorage.getItem(KEY)||'{}');
  return {best:d.best||0,coins:d.coins||0,dex:Array.isArray(d.dex)?d.dex:[],plays:d.plays||0}}catch{return {best:0,coins:0,dex:[],plays:0}}
}
function save(d){try{localStorage.setItem(KEY,JSON.stringify(d))}catch{}}

export function waitGameStats(){return load()}

export function mountWaitGame(panel,{taskId,onToast=()=>{},onComplete=()=>{}}={}){
 const store=load();
 panel.innerHTML=`
  <div class="game-topline">
   <span class="wg-title">水果大丰收 <b id="wg-score">0</b><em id="wg-level">Lv.1</em></span>
   <span class="wg-hud">
    <span id="wg-combo" class="wg-combo">连击 ×1</span>
    <span id="wg-lives" class="wg-lives">❤❤❤</span>
    <span id="wg-coins" class="wg-coins">0 果币</span>
    <button class="wg-sound" id="wg-sound" type="button" aria-label="音效开关">🔊</button>
    <button class="wg-pause" id="wg-pause" type="button">暂停</button>
   </span>
  </div>
  <canvas class="game-canvas wg-canvas" id="wg-canvas" width="760" height="420" tabindex="0" aria-label="接住掉下来的水果，躲开炸弹"></canvas>
  <div class="game-controls">
   <span id="game-hint">拖动篮子接水果 · 金果五倍 · 炸弹掉命 · 不影响生成</span>
   <button class="small-button" id="wg-restart" type="button">重开</button>
  </div>
  <div class="wg-over" id="wg-over" hidden></div>`;

 const canvas=panel.querySelector('#wg-canvas');
 const narrow=panel.clientWidth>0&&panel.clientWidth<520;
 canvas.width=narrow?440:760;
 canvas.height=narrow?600:420;
 const ctx=canvas.getContext('2d');
 const W=canvas.width,H=canvas.height;
 audio();

 const scoreEl=panel.querySelector('#wg-score');
 const comboEl=panel.querySelector('#wg-combo');
 const coinsEl=panel.querySelector('#wg-coins');
 const livesEl=panel.querySelector('#wg-lives');
 const levelEl=panel.querySelector('#wg-level');
 const hintEl=panel.querySelector('#game-hint');
 const overEl=panel.querySelector('#wg-over');
 const pauseBtn=panel.querySelector('#wg-pause');
 const soundBtn=panel.querySelector('#wg-sound');
 if(!soundOn())soundBtn.textContent='🔇';

 const got=new Set(store.dex.filter(x=>FRUITS.some(f=>f.id===x)));
 if(typeof CanvasRenderingContext2D!=='undefined'&&!CanvasRenderingContext2D.prototype.roundRect){
  CanvasRenderingContext2D.prototype.roundRect=function(x,y,w,h,r){
   const rr=Math.min(typeof r==='number'?r:0,Math.abs(w)/2,Math.abs(h)/2);
   this.moveTo(x+rr,y);this.lineTo(x+w-rr,y);this.quadraticCurveTo(x+w,y,x+w,y+rr);
   this.lineTo(x+w,y+h-rr);this.quadraticCurveTo(x+w,y+h,x+w-rr,y+h);
   this.lineTo(x+rr,y+h);this.quadraticCurveTo(x,y+h,x,y+h-rr);
   this.lineTo(x,y+rr);this.quadraticCurveTo(x,y,x+rr,y);return this;
  };
 }

 const g={
  score:0,coins:0,combo:0,maxCombo:0,lives:3,level:1,
  items:[],bits:[],pops:[],
  basketX:W/2,basketTarget:W/2,basketW:128,basketH:46,
  spawnT:0.35,t:0,last:0,shake:0,flash:0,riseFx:0,
  running:true,paused:false,over:false,locked:false,raf:0
 };

 function rnd(a,b){return a+Math.random()*(b-a)}

 function newItem(){
  const roll=Math.random();
  const isBomb=roll<0.13;
  const isGold=!isBomb&&Math.random()<0.11;
  const f=isBomb?null:FRUITS[Math.floor(Math.random()*FRUITS.length)];
  // 一半的水果朝篮子附近落，手感更好；炸弹完全随机，不能靠猜
  const near=!isBomb&&Math.random()<.55;
  const x=near?Math.max(56,Math.min(W-56,g.basketX+rnd(-190,190))):rnd(56,W-56);
  const speed=H*(0.64+g.level*0.045)+rnd(0,H*0.12);
  return {bomb:isBomb,gold:isGold,f,x,y:-40,vy:speed,vr:rnd(-2.4,2.4),rot:rnd(-.5,.5),size:f?f.size:40,dead:false};
 }

 function catchRect(){
  return {top:H-g.basketH-8,bottom:H-8,left:g.basketX-g.basketW/2,right:g.basketX+g.basketW/2};
 }

 function burst(x,y,color,n=12){
  for(let i=0;i<n;i++){
   const a=rnd(-Math.PI,0),sp=rnd(60,240);
   g.bits.push({x,y,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-40,life:rnd(.35,.7),max:.7,c:color,r:rnd(2,4.6)});
  }
 }

 function addPop(x,y,text,color){
  g.pops.push({x,y,text,c:color,life:.85,max:.85});
 }

 function onCatch(it){
  if(it.bomb){
   g.lives--;g.combo=0;g.shake=14;g.flash=.7;
   burst(it.x,it.y,'#ef4444',18);addPop(it.x,it.y-10,'-1 ❤','#ef4444');
   sfxBomb();paintHud();
   if(g.lives<=0)gameOver();
   return;
  }
  const mult=1+Math.floor(g.combo/5);
  const gained=it.f.pts*(it.gold?GOLD_MULT:1)*mult;
  g.score+=gained;g.coins+=it.gold?3:1;g.combo++;g.maxCombo=Math.max(g.maxCombo,g.combo);
  got.add(it.f.id);
  burst(it.x,it.y-6,it.gold?'#f5c542':it.f.c,it.gold?18:11);
  addPop(it.x,it.y-14,`+${gained}${it.gold?' 金果!':''}`,it.gold?'#b45309':it.f.c);
  if(it.gold){sfxGold();g.riseFx=.8}else sfxCatch(g.combo,it.f.pts);
  const lv=1+Math.floor(g.score/25);
  if(lv>g.level){g.level=lv;sfxLevel();addPop(W/2,H/2,`Lv.${lv} 丰收加速`, '#7c3aed')}
  paintHud();
 }

 function onMiss(it){
  if(it.bomb)return;
  if(g.combo>=3)addPop(it.x,H-30,`断了 ${g.combo} 连`,'#94a3b8');
  g.combo=0;sfxMiss();paintHud();
 }

 function paintHud(){
  scoreEl.textContent=String(g.score);
  levelEl.textContent='Lv.'+g.level;
  comboEl.textContent='连击 ×'+Math.max(1,1+Math.floor(g.combo/5));
  comboEl.classList.toggle('hot',g.combo>=5);
  livesEl.textContent='❤'.repeat(Math.max(0,g.lives))+'♡'.repeat(Math.max(0,3-g.lives));
  coinsEl.textContent=g.coins+' 果币';
 }

 function drawBackground(){
  const sky=ctx.createLinearGradient(0,0,0,H);
  sky.addColorStop(0,'#f3ecff');sky.addColorStop(.55,'#f7f3ff');sky.addColorStop(1,'#efe7ff');
  ctx.fillStyle=sky;ctx.fillRect(0,0,W,H);
  // 太阳
  ctx.save();ctx.globalAlpha=.55;ctx.fillStyle='#ffe08a';
  ctx.beginPath();ctx.arc(W-92,74,34,0,7);ctx.fill();ctx.restore();
  // 远山
  ctx.fillStyle='#e3d5fb';
  ctx.beginPath();ctx.moveTo(0,H-96);ctx.quadraticCurveTo(150,H-160,300,H-96);ctx.quadraticCurveTo(430,H-40,560,H-104);ctx.quadraticCurveTo(660,H-150,760,H-96);ctx.lineTo(W,H);ctx.lineTo(0,H);ctx.closePath();ctx.fill();
  // 草地
  ctx.fillStyle='#dccbf8';
  ctx.beginPath();ctx.moveTo(0,H-46);ctx.quadraticCurveTo(W/2,H-76,W,H-46);ctx.lineTo(W,H);ctx.lineTo(0,H);ctx.closePath();ctx.fill();
  // 小树
  [[70,H-56,1],[300,H-52,.86],[660,H-58,.94]].forEach(([x,y,s])=>{
   ctx.fillStyle='#cbb6f0';
   ctx.fillRect(x-3*s,y-30*s,6*s,30*s);
   ctx.beginPath();ctx.arc(x,y-40*s,22*s,0,7);ctx.arc(x-16*s,y-30*s,15*s,0,7);ctx.arc(x+16*s,y-30*s,15*s,0,7);ctx.fill();
  });
 }

 function drawBasket(){
  const x=g.basketX,y=H-g.basketH-6,w=g.basketW,h=g.basketH;
  ctx.save();
  ctx.fillStyle='rgba(124,58,237,.16)';
  ctx.beginPath();ctx.ellipse(x,H-8,w*.52,7,0,0,7);ctx.fill();
  // 篮身
  const grd=ctx.createLinearGradient(0,y,0,y+h);
  grd.addColorStop(0,'#8b5cf6');grd.addColorStop(1,'#6d28d9');
  ctx.fillStyle=grd;
  const r=12;
  ctx.beginPath();
  ctx.moveTo(x-w/2+r,y);
  ctx.lineTo(x+w/2-r,y);ctx.quadraticCurveTo(x+w/2,y,x+w/2-3,y+r);
  ctx.lineTo(x+w/2-9,y+h-4);ctx.quadraticCurveTo(x+w/2-11,y+h,x+w/2-20,y+h);
  ctx.lineTo(x-w/2+20,y+h);ctx.quadraticCurveTo(x-w/2+11,y+h,x-w/2+9,y+h-4);
  ctx.lineTo(x-w/2+3,y+r);ctx.quadraticCurveTo(x-w/2,y,x-w/2+r,y);
  ctx.closePath();ctx.fill();
  // 编织纹
  ctx.strokeStyle='rgba(255,255,255,.28)';ctx.lineWidth=2;
  for(let i=1;i<4;i++){ctx.beginPath();ctx.moveTo(x-w/2+10+i*2,y+i*h/4);ctx.lineTo(x+w/2-10-i*2,y+i*h/4);ctx.stroke()}
  // 篮口
  ctx.fillStyle='#a78bfa';
  ctx.beginPath();ctx.roundRect(x-w/2-4,y-7,w+8,14,7);ctx.fill();
  ctx.fillStyle='rgba(255,255,255,.5)';
  ctx.beginPath();ctx.roundRect(x-w/2-1,y-5,w+2,5,4);ctx.fill();
  ctx.restore();
 }

 function drawItem(it){
  ctx.save();
  ctx.translate(it.x,it.y);ctx.rotate(it.rot);
  if(it.gold){
   const gl=ctx.createRadialGradient(0,0,4,0,0,it.size*1.5);
   gl.addColorStop(0,'rgba(245,197,66,.95)');gl.addColorStop(1,'rgba(245,197,66,0)');
   ctx.fillStyle=gl;ctx.beginPath();ctx.arc(0,0,it.size*1.5,0,7);ctx.fill();
  }
  if(it.bomb){
   ctx.font=`${it.size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.fillText('💣',0,0);
  }else{
   ctx.font=`${it.size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
   ctx.textAlign='center';ctx.textBaseline='middle';
   ctx.globalAlpha=it.gold?1:1;
   ctx.fillText(it.f.e,0,0);
   if(it.gold){
    ctx.strokeStyle='rgba(255,255,255,.9)';ctx.lineWidth=2.5;
    ctx.beginPath();ctx.arc(0,0,it.size*.62,0,7);ctx.stroke();
   }
  }
  ctx.restore();
 }

 function frame(ts){
  if(!g.running)return;
  if(!g.last)g.last=ts;
  let dt=(ts-g.last)/1000;g.last=ts;
  if(dt>.05)dt=.05;
  if(!g.paused&&!g.over)step(dt);
  render(dt);
  g.raf=requestAnimationFrame(frame);
 }

 function step(dt){
  g.t+=dt;
  // 篮子跟随（缓动）
  g.basketX+=(g.basketTarget-g.basketX)*Math.min(1,dt*16);
  // 生成
  g.spawnT-=dt;
  if(g.spawnT<=0){
   const base=Math.max(.28,.58-g.level*.04);
   g.spawnT=base*rnd(.75,1.25);
   const casc=Math.random()<.12;
   if(casc){
    const x=rnd(70,W-70),n=3;
    for(let i=0;i<n;i++){
     const it=newItem();it.x=x;it.y=-40-i*62;it.rot=rnd(-.3,.3);
     g.items.push(it);
    }
   }else g.items.push(newItem());
  }
  const cr=catchRect();
  for(const it of g.items){
   it.vy+=9*dt*10;
   it.y+=it.vy*dt;
   it.rot+=it.vr*dt;
   if(it.dead)continue;
   if(it.y+it.size*.42>=cr.top&&it.y-it.size*.2<=cr.bottom&&it.x>cr.left-8&&it.x<cr.right+8){
    it.dead=true;onCatch(it);
   }else if(it.y-it.size>H+20){
    it.dead=true;onMiss(it);
   }
  }
  g.items=g.items.filter(i=>!i.dead);
  // 粒子
  for(const b of g.bits){b.life-=dt;b.x+=b.vx*dt;b.y+=b.vy*dt;b.vy+=520*dt}
  g.bits=g.bits.filter(b=>b.life>0);
  for(const p of g.pops){p.life-=dt;p.y-=46*dt}
  g.pops=g.pops.filter(p=>p.life>0);
  if(g.shake>0)g.shake=Math.max(0,g.shake-dt*32);
  if(g.flash>0)g.flash=Math.max(0,g.flash-dt*1.6);
  if(g.riseFx>0)g.riseFx=Math.max(0,g.riseFx-dt);
 }

 function render(dt){
  ctx.save();
  if(g.shake>0){
   ctx.translate(rnd(-g.shake,g.shake)*.6,rnd(-g.shake,g.shake)*.4);
  }
  drawBackground();
  for(const it of g.items)drawItem(it);
  drawBasket();
  // 果汁粒子
  for(const b of g.bits){
   ctx.globalAlpha=Math.max(0,b.life/b.max);
   ctx.fillStyle=b.c;ctx.beginPath();ctx.arc(b.x,b.y,b.r,0,7);ctx.fill();
  }
  ctx.globalAlpha=1;
  // 飘字
  ctx.textAlign='center';
  for(const p of g.pops){
   ctx.globalAlpha=Math.max(0,p.life/p.max);
   ctx.font='700 20px "PingFang SC","Noto Sans SC",sans-serif';
   ctx.fillStyle=p.c;ctx.strokeStyle='rgba(255,255,255,.9)';ctx.lineWidth=4;
   ctx.strokeText(p.text,p.x,p.y);ctx.fillText(p.text,p.x,p.y);
  }
  ctx.globalAlpha=1;
  // 连击火焰
  if(g.combo>=5){
   ctx.save();
   ctx.globalAlpha=.9;
   ctx.font='700 15px "PingFang SC","Noto Sans SC",sans-serif';
   ctx.textAlign='left';
   ctx.fillStyle='#b45309';
   ctx.fillText(`🔥 ${g.combo} 连击 · 每果 ×${1+Math.floor(g.combo/5)}`,16,26);
   ctx.restore();
  }
  if(g.flash>0){ctx.fillStyle=`rgba(239,68,68,${g.flash*.28})`;ctx.fillRect(0,0,W,H)}
  ctx.restore();
 }

 function gameOver(){
  if(g.over)return;
  g.over=true;
  const isBest=g.score>store.best;
  if(isBest)store.best=g.score;
  store.coins+=g.coins;store.plays+=1;
  store.dex=[...new Set([...store.dex,...got])];
  save(store);
  sfxOver();
  overEl.hidden=false;
  overEl.innerHTML=`<div class="wg-result"><span class="eyebrow">${isBest?'NEW RECORD':'本局结束'}</span><h3>${g.score} 分${isBest?' · 破了你的纪录':''}</h3>
   <p>本局 ${g.coins} 果币 · 最高连击 ${g.maxCombo} · 累计 ${store.coins} 果币 · 图鉴 ${got.size}/${FRUITS.length}</p>
   <p class="wg-dex">${FRUITS.map(f=>`<span class="${got.has(f.id)?'on':''}" title="${got.has(f.id)?'已收':'未收'}">${f.e}</span>`).join('')}</p>
   <div class="wg-result-actions"><button class="wy-button" id="wg-again" type="button">再来一局</button><span class="fine-print">作品生成不受影响，随时回来看</span></div></div>`;
  overEl.querySelector('#wg-again').addEventListener('click',()=>{overEl.hidden=true;reset()});
  onToast(isBest?`新纪录 ${g.score} 分，攒了 ${g.coins} 果币。`:`这局 ${g.score} 分，再来一局？`);
 }

 function reset(){
  g.score=0;g.coins=0;g.combo=0;g.maxCombo=0;g.lives=3;g.level=1;
  g.items=[];g.bits=[];g.pops=[];
  g.spawnT=.35;g.t=0;g.last=0;g.shake=0;g.flash=0;g.riseFx=0;
  g.basketX=W/2;g.basketTarget=W/2;
  g.over=false;g.paused=false;g.locked=false;g.running=true;
  pauseBtn.disabled=false;pauseBtn.textContent='暂停';
  hintEl.textContent='拖动篮子接水果 · 金果五倍 · 炸弹掉命 · 不影响生成';
  paintHud();
  cancelAnimationFrame(g.raf);
  g.raf=requestAnimationFrame(frame);
 }

 // 输入：鼠标、触摸、键盘都走同一条通道
 function setTarget(clientX){
  const r=canvas.getBoundingClientRect();
  if(!r.width)return;
  const x=(clientX-r.left)*(W/r.width);
  g.basketTarget=Math.max(g.basketW/2,Math.min(W-g.basketW/2,x));
 }
 canvas.style.touchAction='none';
 canvas.addEventListener('pointerdown',e=>{audio();setTarget(e.clientX);canvas.focus({preventScroll:true});e.preventDefault()});
 canvas.addEventListener('pointermove',e=>{if(e.pointerType==='mouse'&&e.buttons===0)setTarget(e.clientX);else setTarget(e.clientX)});
 canvas.addEventListener('touchmove',e=>{if(e.touches[0]){setTarget(e.touches[0].clientX);e.preventDefault()}},{passive:false});
 canvas.addEventListener('keydown',e=>{
  if(e.key==='ArrowLeft'){g.basketTarget=Math.max(g.basketW/2,g.basketTarget-36);e.preventDefault()}
  if(e.key==='ArrowRight'){g.basketTarget=Math.min(W-g.basketW/2,g.basketTarget+36);e.preventDefault()}
 });
 soundBtn.addEventListener('click',()=>{const on=soundOn();try{localStorage.setItem(SOUND_KEY,on?'off':'on')}catch{}soundBtn.textContent=on?'🔇':'🔊';if(!on)tone(880,.08,'sine',.05)});
 pauseBtn.addEventListener('click',()=>{
  if(g.locked)return;
  g.paused=!g.paused;pauseBtn.textContent=g.paused?'继续':'暂停';
 });
 panel.querySelector('#wg-restart').addEventListener('click',()=>{overEl.hidden=true;reset()});

 reset();
 return {
  stop(){g.running=false;cancelAnimationFrame(g.raf)},
  complete(){
   g.paused=true;g.locked=true;
   pauseBtn.disabled=true;pauseBtn.textContent='已结束';
   hintEl.textContent='作品已经好了，先回去看成片吧。';
  },
  destroy(){this.stop()},
 };
}
