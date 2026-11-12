import {sortTemplates,clothingPolicy,taskPhase,fullCaption,sampleCaption,validatePhoto,nextObstacleSpeed,canCreate,restoreTask,taskTitle} from './core.js?v=up1';
import {icon} from './icons.js?v=refine1';
import {gifEncode,gifIndexFrame,gifPalette,GIF_LIMITS} from './gif.js?v=meme4';
import {memePage,mountMeme} from './meme.js?v=srv3';
import {mountWaitGame,waitGameStats} from './waitgame.js?v=fruit8';
const $=s=>document.querySelector(s);
const API_BASE=(()=>{try{return (window.RECAST_API_BASE||'').replace(/\/$/,'');}catch{return '';}})();
const apiUrl=p=>apiUrlJoin(API_BASE,p);
function apiUrlJoin(base,path){if(!base)return path;return base.replace(/\/$/,'')+'/'+path.replace(/^\//,'');}
const CSRF_TOKEN=(()=>{try{const p=window.__platform__||{};return typeof p==='object'?p.csrfToken||'':'';}catch{return '';}})();
const csrfHeaders=extra=>CSRF_TOKEN?{...extra,'x-suda-csrf-token':CSRF_TOKEN}:{...extra};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>n>=10000?(n/10000).toFixed(1)+'万':String(n);
let reco=null,templates=[],topics=[],collection={},platformSamples={},apiConfig={configured:false},tasks=[],category='全部',browseMode='demo',draftPhoto=null,photoURL='',photoName='',scope='full',actor='A',selectedTemplate='',uploadError='',isChecking=false,submitting=false,toastTimer,game=null,activePublish='',undoCaption=null;
const objectURLs=new Map();
const dbReady=new Promise((resolve,reject)=>{const request=indexedDB.open('main-character-demo-v1',2);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('tasks'))request.result.createObjectStore('tasks',{keyPath:'id'});if(!request.result.objectStoreNames.contains('draft'))request.result.createObjectStore('draft');};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
async function saveDraft(){try{const db=await dbReady;await new Promise((ok,fail)=>{const tx=db.transaction('draft','readwrite');tx.objectStore('draft').put({photo:draftPhoto,name:photoName,scope,template:selectedTemplate},'current');tx.oncomplete=ok;tx.onerror=()=>fail(tx.error);});}catch{toast('本次输入暂未保存，离开前请保留原照片。')}}
async function restoreDraft(){try{const db=await dbReady;const d=await new Promise((ok,fail)=>{const r=db.transaction('draft').objectStore('draft').get('current');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)});if(d){draftPhoto=d.photo;photoName=d.name||'';scope=d.scope||'full';selectedTemplate=d.template||'';if(draftPhoto)photoURL=URL.createObjectURL(draftPhoto);}}catch{}}

async function saveTask(task){try{const db=await dbReady;await new Promise((ok,fail)=>{const tx=db.transaction('tasks','readwrite');tx.objectStore('tasks').put(task);tx.oncomplete=ok;tx.onerror=()=>fail(tx.error)});}catch{toast('浏览器无法保存任务，请先下载喜欢的作品。')}}
async function readTasks(){try{const db=await dbReady;return await new Promise((ok,fail)=>{const req=db.transaction('tasks').objectStore('tasks').getAll();req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error)});}catch{return []}}
function getTemplate(id){return templates.find(t=>t.id===id)}
function getTask(id){return tasks.find(t=>t.id===id)}
function photoOf(task){if(!task.photo)return '';if(!objectURLs.has(task.id))objectURLs.set(task.id,URL.createObjectURL(task.photo));return objectURLs.get(task.id)}
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').classList.add('show');toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),3300)}
function route(){const parts=location.hash.replace(/^#\/?/,'').split('/');return {page:parts[0]||'home',id:parts[1]||''}}
function go(path){if(location.hash==='#/'+path)render();else location.hash='/'+path;}
function closeDialogs(){$('dialog[open]')?.close()}
function taskBadge(t){const phase=taskPhase(t);if(t.engine==='seedance')return {submitting:'正在提交真实任务',queued:'已提交，正在排队',running:'视频生成中',succeeded:'视频已生成',failed:'生成失败',paused:'已停止等待',cancelled:'已取消'}[phase]||phase;return {queued:'交互演练 · 等待中',running:'交互演练 · 进行中',succeeded:'交互演练已完成',cancelled:'已取消演示',failed:'演示任务失败'}[phase]}
function templateTileHTML(tm){
 return tm?`<img src="${esc(tm.cover)}" alt="已选择的模板"><span><strong>${esc(tm.title)}</strong><small>已选择 · 点击换一个</small></span><span class="tile-status">${icon('check')}</span>`:`<span class="template-stack" aria-hidden="true">${templates.slice(0,3).map(t=>`<img src="${esc(t.cover)}" alt="">`).join('')}</span><span><strong>选一个喜欢的片段</strong><small>从下面挑一个</small></span><span class="tile-plus">${icon('plus')}</span>`;
}
function selectTemplate(id,{scroll=false}={}){
 const tm=getTemplate(id);if(!tm)return;
 if(!tm.available){toast('这个示例暂不可用，请选其他模板。');return}
 selectedTemplate=id;actor='A';saveDraft();
 document.querySelectorAll('.template-card').forEach(c=>{
  const btn=c.querySelector('.cover-button');if(!btn||btn.dataset.action!=='select-template')return;
  const on=btn.dataset.id===id;c.classList.toggle('selected',on);btn.setAttribute('aria-pressed',String(on));
  const mark=btn.querySelector('.selected-mark');if(on&&!mark){const m=document.createElement('span');m.className='selected-mark';m.innerHTML=icon('check');btn.append(m)}else if(!on&&mark)mark.remove();
 });
 const tile=document.querySelector('.template-tile');if(tile){tile.innerHTML=templateTileHTML(tm);tile.classList.add('has-template')}
 if(!draftPhoto)toast('片段已选好，再放一张你的照片就可以出场。');
 if(scroll)nudgePhotoBox();
}
// 在下面挑完片段，把视线拉回上面的「你的照片」，不然用户不知道下一步在哪
function nudgePhotoBox(){
 const box=document.querySelector('.input-group');
 const panel=document.querySelector('.composer')||box;
 if(!box)return;
 const hdr=document.querySelector('.header');
 const hdrH=hdr&&['sticky','fixed'].includes(getComputedStyle(hdr).position)?hdr.offsetHeight:0;
 const top=panel.getBoundingClientRect().top+window.scrollY-hdrH-14;
 try{window.scrollTo({top:Math.max(0,top),behavior:'smooth'})}catch{window.scrollTo(0,Math.max(0,top))}
 box.classList.remove('is-hint');
 void box.offsetWidth;
 box.classList.add('is-hint');
 setTimeout(()=>box.classList.remove('is-hint'),1900);
}
function cardMeta(t,work){
 const parts=[`<span>${icon('clock')}${esc(String(t.duration))} 秒</span>`];
 if(!work)parts.push(`<span>${icon('heart')}${num(t.likes)}</span>`);
 return `<p class="card-meta">${parts.join('<span class="dot" aria-hidden="true"></span>')}</p>`;
}
function card(t,index,work){
 const chosen=!work&&selectedTemplate===t.id,title=work?.caption?.title||t.title;
 const kind=work?(work.engine==='seedance'?'真实生成':'交互演练'):t.isTest?'实测片段':t.isDemo?'示例':esc(t.platform||'模板');
 return `<article class="template-card ${work?'work-card':''} ${chosen?'selected':''}"><button class="cover-button" data-action="${work?'open-work':'select-template'}" data-id="${work?work.id:t.id}" aria-label="${esc(work?'查看作品：'+title:'选择模板：'+t.title)}" ${!work?`aria-pressed="${chosen}"`:''}><img src="${esc(t.cover)}" alt="${esc(t.title)}" loading="${index<6?'eager':'lazy'}" width="540" height="800" class="${work&&taskPhase(work)!=='succeeded'?'is-pending':''}"><span class="template-kind">${kind}</span>${chosen?`<span class="selected-mark">${icon('check')}</span>`:''}${!work?`<span class="cover-cta">${icon('wand')}去创作</span>`:''}</button><div class="card-body"><h3 title="${esc(title)}">${esc(title)}</h3>${cardMeta(t,work)}</div>${!work?recoTag(t.id):''}${work?`<span class="work-state" data-state="${taskPhase(work)}">${taskBadge(work)}</span>`:''}</article>`;
}
function orderedTemplates(cat){
 const base=sortTemplates(templates,cat);
 if(!reco||!reco.order)return base;
 const pos=new Map(reco.order.map((o,i)=>[o.id,i]));
 return base.slice().sort((a,b)=>(pos.get(a.id)??999)-(pos.get(b.id)??999));
}
function recoBanner(){
 if(!reco)return '';
 if(reco.analyzing)return '<div class="reco-note" role="status">正在看你的照片，为你挑选更合适的视频…</div>';
 if(!reco.note&&!reco.personalized)return '';
 return `<div class="reco-note" role="status">${esc(reco.note||'已根据你的照片，把更适合的视频排在前面。')}</div>`;
}
function recoTag(id){
 if(!reco||!reco.order)return '';
 const i=reco.order.findIndex(o=>o.id===id),o=reco.order[i];
 if(!o||!reco.personalized||!o.reason)return '';
 return `<span class="reco-reason">${i===0?'最适合你 · ':''}${esc(o.reason)}</span>`;
}
function home(){
 const list=orderedTemplates(category),chosen=getTemplate(selectedTemplate);
 return `<div class="home-workspace"><section class="creation-start"><div class="hero-intro">${mascotButton()} aria-label="${draftPhoto?'更换主角照片':'和 RECAST 一起选张照片'}"><svg aria-hidden="true" viewBox="0 0 200 146" fill="none"><defs><linearGradient id="friend" x1="60" y1="25" x2="140" y2="135" gradientUnits="userSpaceOnUse"><stop stop-color="var(--m1,#c4a4ff)"/><stop offset=".52" stop-color="var(--m2,#9255f4)"/><stop offset="1" stop-color="var(--m3,#6426cf)"/></linearGradient><radialGradient id="shine"><stop stop-color="white" stop-opacity=".65"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><ellipse cx="102" cy="132" rx="42" ry="5" fill="#7037b8" opacity=".1"/><g class="friend-body"><path d="M83 25C92 15 105 15 114 25L154 70C163 80 161 94 149 101L111 121C103 125 95 124 88 119L49 91C39 84 38 71 46 62Z" fill="url(#friend)"/><ellipse cx="80" cy="43" rx="31" ry="21" fill="url(#shine)" transform="rotate(-30 80 43)"/><ellipse cx="87" cy="72" rx="11" ry="15" fill="white"/><ellipse cx="115" cy="72" rx="11" ry="15" fill="white"/><g class="friend-eyes"><ellipse class="friend-pupil" cx="91" cy="74" rx="5" ry="8" fill="#292035"/><ellipse class="friend-pupil" cx="119" cy="74" rx="5" ry="8" fill="#292035"/></g><path d="M96 96Q102 100 108 94" stroke="#3d176c" stroke-width="3" stroke-linecap="round"/></g><path d="m158 32 3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="#c1ed65"/><circle cx="39" cy="107" r="5" fill="#c6b3ec"/><path d="m31 38 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#bb9ae7"/></svg><span class="friend-note ${draftPhoto?'is-ready':''}" aria-hidden="true">${draftPhoto?`主角就位 ${icon('check')}`:'到你出场啦！'}</span></button><button class="mascot-open" type="button" data-action="mascot-panel" aria-label="角色设置" title="角色设置">⚙</button><p class="hero-kicker">一张照片，换你出场</p></div><h1 aria-label="同一段戏，换你出场。"><span class="hero-first">同一段戏，</span><em>换你出场。</em></h1><p class="hero-subtitle">喜欢的片段，换你主演。<span>一张照片，剩下的交给 AI。</span></p>
 <section class="composer" aria-label="视频创作"><div class="input-pair">
 <div class="input-group"><span class="input-label"><b>01</b> 你的照片 ${draftPhoto?'<button class="remove-photo" data-action="remove-photo" aria-label="移除上传的照片">移除</button>':''}</span><button class="input-tile photo-tile ${draftPhoto?'has-photo':''}" data-action="upload" id="drop-zone">${draftPhoto?`<img src="${photoURL}" alt="已上传的照片"><span><strong>主角已就位</strong><small>点击更换照片</small></span><span class="tile-status">${icon('check')}</span>`:`<span class="tile-icon"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" stroke-width="1.4"/><circle cx="9" cy="9" r="2" stroke="currentColor" stroke-width="1.4"/><path d="m4 18 5-5 4 4 3-3 4 4" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg></span><span><strong>${isChecking?'正在检查照片…':'放上你的照片'}</strong><small>拖入也可以 · JPG / PNG / WebP / HEIC</small></span><span class="tile-plus">${icon('plus')}</span>`}</button></div>
 <div class="input-group"><span class="input-label"><b>02</b> 你的片段</span><button class="input-tile template-tile ${chosen?'has-template':''}" data-action="browse-templates">${templateTileHTML(chosen)}</button></div></div>
 <p class="inline-error" role="alert">${esc(uploadError)}</p><div class="composer-footer"><span><span class="tiny-spark">${icon('spark')}</span> ${draftPhoto&&chosen?'照片与片段已就位':'只换主角 · '+(apiConfig.resolution||'720p')}</span><button class="wy-button generate-button" data-action="generate" ${submitting?'disabled':''}>${submitting?'正在提交…':'让我出场'} <span class="btn-icon">${icon('arrowUpRight')}</span></button></div></section>
 <p class="preview-note">上传照片后点「让我出场」，直接生成视频。<button data-action="sample-identity">用原创形象试一次</button><button data-action="live-delivery">看真实成片</button></p>
 <a class="meme-entry" href="#/meme"><span class="meme-entry-icon">🔥</span><span><b>热梗动图工坊</b><small>挑 3 秒 + 一句热榜文案，直接出 GIF，不花额度</small></span><span class="btn-icon">▶</span></a></section>
 <section class="template-library" id="templates"><div class="library-heading"><h2>你的下一幕。<span>选一个片段，让灵感先动起来。</span></h2><div class="filters" role="group" aria-label="模板分类">${['全部','变装','舞蹈','剧情','生活'].map(c=>`<button class="filter ${category===c?'active':''}" data-action="filter" data-category="${c}" aria-pressed="${category===c}">${c}</button>`).join('')}</div></div>${recoBanner()}<div class="card-grid">${list.length?list.map((t,i)=>card(t,i)).join(''):'<p class="grid-empty">这个分类暂时没有片段，换个分类看看。</p>'}</div></section></div>`;
}
function detail(id){const t=getTemplate(id);if(!t)return missing();selectedTemplate=id;queueMicrotask(()=>go(''));return home();}
function progressPercent(t){
 const phase=taskPhase(t);
 if(phase==='succeeded')return 100;
 if(phase==='failed')return 100;
 if(phase==='cancelled'||phase==='paused')return null;
 if(t.engine!=='seedance')return Math.max(6,Math.min(94,Math.round((Date.now()-t.createdAt)/210)));
 if(phase==='submitting')return 6;
 if(phase==='queued')return 18;
 if(t.merging)return 88;
 if(t.segments>1)return Math.min(84,22+Math.round(62*((t.segmentsDone||0)/t.segments)));
 return 55;
}
function progressBlock(t){
 const p=progressPercent(t),phase=taskPhase(t);
 if(p===null)return '';
 const label=phase==='succeeded'?'已完成':phase==='failed'?'生成失败':(t.engine==='seedance'&&t.segments>1&&!t.merging)?`已完成 ${t.segmentsDone||0}/${t.segments} 段`:phase==='queued'?'排队中':'生成中';
 return `<div class="progress-row${phase==='failed'?' is-failed':''}"><div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}"><i style="width:${p}%"></i></div><span class="progress-label">${label} · ${p}%</span></div>`;
}
function steps(t){
 if(t.engine==='seedance'){const state=taskPhase(t);if(!t.providerTaskId)return `<li class="current"><i>1</i>正在提交照片与模板</li><li><i>2</i>等待模型接收</li>`;return `<li class="done"><i>✓</i>照片与模板已提交</li><li class="${state==='succeeded'?'done':'current'}"><i>${state==='succeeded'?'✓':'2'}</i>${state==='queued'?(t.segments>1?`模型排队中 · 共 ${t.segments} 段`:'模型排队中'):state==='running'?(t.merging?`${t.segments} 段已完成，正在拼接成片`:t.segments>1?`模型正在生成 · 已完成 ${t.segmentsDone||0}/${t.segments} 段`:'模型正在生成'):state==='failed'?'模型返回失败':state==='paused'?'已停止查询，模型可能继续运行':'编辑结果已返回'}</li>`}
 const phase=taskPhase(t);
 if(phase==='cancelled')return '<li class="done"><i>✓</i>照片与片段已保留</li><li><i>2</i>随时可以重新演练</li>';
 if(phase==='failed')return '<li class="done"><i>✓</i>照片与片段已提交</li><li class="current"><i>2</i>这次没跑完，可以重试</li>';
 if(phase==='paused')return '<li class="done"><i>✓</i>照片与片段已保留</li><li><i>2</i>先停一下，随时继续</li>';
 const elapsed=Date.now()-t.createdAt,current=phase==='succeeded'?3:elapsed<3500?0:elapsed<11000?1:2;
 return ['照片已就绪','模型正在生成','成片准备中'].map((s,i)=>`<li class="${i<current?'done':i===current?'current':''}"><i>${i<current?'✓':i+1}</i>${s}</li>`).join('');
}
function taskView(id){
 const t=getTask(id);if(!t)return missing();const template=getTemplate(t.templateId),phase=taskPhase(t);
 return `<div class="shell task-page"><div class="back-row"><a href="#/">← 继续创作</a><span>${t.engine==='seedance'?'真实生成':'交互演练'} · ${esc(id.slice(-6))}</span></div>
 <section class="task-shell"><div class="task-heading"><div><span class="eyebrow">正在为你准备</span><h1 class="display-title">镜头<em>之间。</em></h1><h2 class="task-title">${taskTitle(t)}</h2><p>${t.engine==='seedance'?'进度来自模型任务，离开页面也可以稍后回来查看。':'这是流程演练：使用示例视频，不调用模型、不替换人物。'}</p></div><span class="wy-status" id="task-badge" data-state="${phase}">${taskBadge(t)}</span></div>
 <div class="task-grid"><aside class="task-summary"><span class="eyebrow">THE INGREDIENTS</span><h3>这一次，换你出场。</h3><div class="task-thumbs"><div><img src="${photoOf(t)}" alt="本次上传照片"><small>你的照片</small></div><span aria-hidden="true">${icon('plus')}</span><div><img src="${esc(template.cover)}" alt="所选模板" loading="eager"><small>${esc(template.title)}</small></div></div><div class="task-progress" id="task-progress">${progressBlock(t)}</div><ol class="steps" id="task-steps">${steps(t)}</ol>
 ${t.error?`<p class="task-error" role="alert">${esc(t.error)}</p>`:''}<p id="poll-error" class="fine-print" role="status">${esc(t.pollError||'')}${t.pollError?` <button class="text-link" data-action="poll-now" data-id="${t.id}">重新查询</button>`:''}</p>
 ${phase==='failed'?`<button class="wy-button" data-action="change-photo" data-id="${id}">返回编辑 <span class="btn-icon">${icon('arrowUpRight')}</span></button>`:''}
 ${phase==='cancelled'?`<button class="small-button" data-action="redo" data-id="${id}">${t.engine==='seedance'?'恢复输入，再做一版':'重新体验'}</button>`:!['succeeded','failed','submitting'].includes(phase)?`<button class="small-button" data-action="cancel" data-id="${id}">${t.engine==='seedance'?(t.paused?'继续查看状态':'停止等待'):'取消这次演示'}</button>`:''}
 <details class="task-notes"><summary>本次设置与进度说明</summary><p>${esc(clothingPolicy(t.scope))}</p><p>${t.engine==='seedance'?'刷新后继续查询，不会重复创建。停止等待只暂停查询，模型任务可能继续运行。':'按演示计时推进，非模型推理进度。刷新后可以恢复演练。'}</p></details></aside>
 <section class="game-panel" id="game-panel">${['failed','cancelled','paused'].includes(phase)?`<div class="task-rest"><div class="rest-symbol" aria-hidden="true">${phase==='failed'?'↶':'Ⅱ'}</div><span class="eyebrow">TAKE YOUR TIME</span><h2>${phase==='failed'?'输入还在，重新来过。':'先停一下，也没关系。'}</h2><p>${phase==='failed'?'返回编辑，可以换张照片再试。':phase==='paused'?'你暂停了状态查询，可以随时继续查看。':'这次演练已取消，照片和片段都已保留。'}</p><a class="small-button" href="#/works">回到我的作品 <span class="btn-icon">${icon('arrowUpRight')}</span></a></div>`:gameWelcome(t)}</section></div>
 <div class="waiting-links"><a href="#/works">去我的作品查看进度 <span class="btn-icon">${icon('arrowUpRight')}</span></a><span>不必一直停留在这里</span></div></section></div>`;
}
function gameWelcome(t){
 const st=waitGameStats();
 return `<div class="game-welcome"><span class="eyebrow">A LITTLE BREAK, A LITTLE HARVEST</span><svg class="wg-art" viewBox="0 0 260 130" fill="none" aria-hidden="true"><rect x="18" y="96" width="224" height="10" rx="5" fill="#e8dcf8"/><text x="52" y="44" font-size="30" text-anchor="middle">🍎</text><text x="104" y="30" font-size="24" text-anchor="middle">🍊</text><text x="160" y="40" font-size="26" text-anchor="middle">🍇</text><text x="206" y="30" font-size="24" text-anchor="middle">🍉</text><text x="234" y="46" font-size="18" text-anchor="middle">✨</text><rect x="96" y="66" width="68" height="26" rx="13" fill="#7c3aed"/><text x="130" y="84" font-size="12" font-weight="700" fill="#fff" text-anchor="middle" font-family="system-ui">接住</text></svg><h2>边等边摘果，<em>越接越甜。</em></h2><p>接住掉下来的水果攒果币，金果五倍、连击翻倍、炸弹掉命，三种水果连成串会一起落下。${st.best?`你的纪录 <b>${st.best}</b> 分，图鉴已收 ${st.dex.length} 种水果。`:'第一次玩？先接十个试试手感。'}</p><button class="wy-button" data-action="game-start" data-id="${t.id}">开始摘果 <span class="btn-icon">${icon('arrowUpRight')}</span></button><p class="fine-print">点一下开始 · 拖动篮子接果 · 随时可跳过</p></div>`;
}
function completion(t){return `<div class="game-done" role="status"><span><i aria-hidden="true">${icon('check')}</i>${t.engine==='seedance'?'视频已生成':'示例演练已完成'}</span><a class="wy-button" href="#/work/${t.id}">查看作品 <span class="btn-icon">${icon('arrowUpRight')}</span></a></div>`}
function resultView(id){
 const t=getTask(id);if(!t)return missing();if(taskPhase(t)!=='succeeded'){queueMicrotask(()=>go('task/'+id));return ''}const tm=getTemplate(t.templateId);
 return `<div class="shell result-page"><div class="back-row"><a href="#/works">← 我的作品</a><span>${t.engine==='seedance'?'模型真实输出':'交互演练'} · 720p · v${t.version}</span></div>
 <header class="page-heading"><div><h1 class="display-title">给你的信息流，<em>做一条。</em></h1><p>看一遍视频，配上文案。下一步，就准备发布。</p></div><span class="wy-status" data-state="succeeded">${t.engine==='seedance'?'视频已生成':'示例演练已完成'}</span></header>
 <div class="result-grid"><section class="cut-panel"><div class="result-top"><span class="section-label">01 / 视频</span>${t.engine==='seedance'?`<div class="version-toggle" role="group" aria-label="视频版本"><button class="active" data-action="version" data-version="result" data-id="${id}" aria-pressed="true">生成结果</button><button data-action="version" data-version="original" data-id="${id}" aria-pressed="false">原始片段</button></div>`:''}</div>
 <div class="video-shell"><video id="artifact-video" controls playsinline preload="metadata" poster="${esc(tm.cover)}" src="${esc(t.engine==='seedance'?t.videoUrl:tm.video)}"></video><span class="video-badge" id="artifact-label">${t.engine==='seedance'?'模型真实输出 · 请检查效果':'示例视频 · 未替换人物'}</span></div>
 <div class="result-actions"><button class="small-button" data-action="change-photo" data-id="${id}">换张照片</button><button class="small-button" data-action="redo" data-id="${id}">再做一版</button><button class="small-button icon-action" data-action="download" data-id="${id}">${icon('download')}下载视频</button><button class="small-button icon-action" data-action="gif" data-id="${id}">${icon('film')}存成动图</button></div>
  <p class="result-hint" id="gif-hint" role="status"></p>${wechatNote(t)}
 <details class="output-notes"><summary>效果与素材说明</summary><p>${t.engine==='seedance'?'请检查形象、动作和背景；当前版本不保留原音轨。':'原片与成片使用同一预置剪辑，仅用于体验交付流程，未实际替换人物。'}</p><p>${esc(clothingPolicy(t.scope))}</p></details></section>
 <section class="caption-panel"><span class="section-label">02 / 文案</span><h2>视频是你的，<em>表达也是。</em></h2><p>这份文案可以直接用，也可以改成自己的语气。</p>
 <label for="caption-title">标题</label><input id="caption-title" data-field="title" value="${esc(t.caption.title)}" maxlength="80"><label for="caption-body">说点什么</label><textarea id="caption-body" data-field="body" maxlength="1000">${esc(t.caption.body)}</textarea><label for="caption-tags">带上话题</label><input id="caption-tags" data-field="tags" value="${esc(t.caption.tags)}" maxlength="200">
 <div class="caption-refine" role="group" aria-label="改写示例文案语气"><button data-action="refine" data-tone="natural" data-id="${id}">自然一点</button><button data-action="refine" data-tone="fun" data-id="${id}">更有梗</button><button data-action="refine" data-tone="short" data-id="${id}">短一点</button><button class="refine-undo" data-action="undo-caption" data-id="${id}" ${!undoCaption||undoCaption.id!==id?'disabled':''}>${icon('undo')}撤销改写</button></div><div class="caption-footer"><button class="icon-action" data-action="copy" data-id="${id}">${icon('copy')}复制文案</button></div>
 <div class="publish-next"><span class="section-label">03 / 发布准备</span><button class="wy-button publish-main" data-action="publish" data-id="${id}">下一步，准备发布 <span class="btn-icon">${icon('arrowUpRight')}</span></button><p class="publish-note">确认视频与文案后，前往抖音手动发布。</p><p class="fine-print" id="publish-state">${t.handoffAt?'已打开过抖音，发布结果待你确认。':'尚未上传或发布。'}</p></div></section></div></div>`;
}
function worksView(){
 const sorted=tasks.slice().sort((a,b)=>b.createdAt-a.createdAt);
 return `<div class="shell works-page"><header class="page-heading works-heading"><div><h1 class="display-title">你的<em>工作室</em></h1><p class="works-meta"><span class="collection-count">${sorted.length?sorted.length+' 次创作与演练':'还没有作品'}</span><button class="meta-help" data-action="storage-help" aria-label="作品保存在哪里" title="作品保存在当前浏览器，换设备或清缓存后看不到">${icon('info')}</button></p></div><a class="wy-button" href="#/"><span class="btn-icon">${icon('plus')}</span>开始新创作</a></header>
 ${sorted.length?`<div class="card-grid works-grid">${sorted.map((t,i)=>card(getTemplate(t.templateId),i,t)).join('')}</div>`:`<div class="empty-state studio-empty"><div class="empty-film" aria-hidden="true"><i>${icon('spark')}</i><i>${icon('film')}</i><i>${icon('arrowUpRight')}</i></div><h2>第一条作品，<em>就从你开始。</em></h2><p>放上一张照片，挑个喜欢的片段。<br>不需要会拍，也不需要会剪。</p><a class="wy-button" href="#/">去挑个片段 <span class="btn-icon">${icon('arrowRight')}</span></a><small>作品会保存在当前浏览器中</small></div>`}</div>`;
}
function missing(){return `<div class="shell"><div class="empty-state studio-empty"><div class="rest-symbol" aria-hidden="true">${icon('undo')}</div><span class="eyebrow">LET’S FIND YOUR SCENE</span><h1>这一幕，暂时没找到。</h1><p>先回到工作室，其他作品还在。</p><a href="#/works" class="wy-button">回到我的作品 <span class="btn-icon">${icon('arrowUpRight')}</span></a></div></div>`}
function render(){stopGame();const r=route();$('#app').innerHTML=r.page==='home'?home():r.page==='template'?detail(r.id):r.page==='task'?taskView(r.id):r.page==='work'?resultView(r.id):r.page==='meme'?memePage():r.page==='works'?worksView():missing();document.querySelectorAll('[data-nav]').forEach(n=>n.classList.toggle('active',r.page==='works'||r.page==='work'?n.dataset.nav==='works':n.dataset.nav==='home'));$('#work-count').textContent=tasks.length;$('#app').setAttribute('data-page',r.page);bindDrop();renderFloating();initMascot();if(r.page==='meme')mountMeme($('#app'),{templates,toast});if(document.documentElement.dataset.mascotState!=='happy')setMascotState(isChecking||submitting?'busy':'idle');}
// 悬浮吉祥物：视线跟随 + 悬停倾斜 + 按住拖拽转头（对应「自己去元素里调」的动效诉求）
const MASCOT_KEY='recast.mascot.v1';
const MASCOT_PRESET={
 violet:{m1:'#c4a4ff',m2:'#9255f4',m3:'#6426cf'},
 sunset:{m1:'#ffd2a1',m2:'#ff9a6b',m3:'#e0561f'},
 mint:{m1:'#c8f5d8',m2:'#66d7a4',m3:'#1c9e6d'},
 ink:{m1:'#cfd3dc',m2:'#8891a3',m3:'#3a4050'}
};
function mascotSettings(){
 try{const d=JSON.parse(localStorage.getItem(MASCOT_KEY)||'{}');return {color:d.color||'violet',mood:d.mood||'curious',speed:d.speed||'steady'}}catch{return{color:'violet',mood:'curious',speed:'steady'}}
}
function mascotButton(){
 return `<button class="scene-friend ${draftPhoto?'has-identity':''}" data-action="upload"`;
}
function setMascotState(state,holdMs){
 const root=document.documentElement;
 root.dataset.mascotState=state;
 if(holdMs)setTimeout(()=>{if(root.dataset.mascotState===state)root.dataset.mascotState='idle'},holdMs);
}
function applyMascot(){
 const st=mascotSettings(),pal=MASCOT_PRESET[st.color]||MASCOT_PRESET.violet;
 document.documentElement.style.setProperty('--m1',pal.m1);
 document.documentElement.style.setProperty('--m2',pal.m2);
 document.documentElement.style.setProperty('--m3',pal.m3);
 const root=document.documentElement;
 root.dataset.mascotMood=st.mood;root.dataset.mascotSpeed=st.speed;
 document.querySelectorAll('.mascot-panel [data-action="mascot-set"]').forEach(b=>{
  const on=(b.dataset.k==='color'&&b.dataset.v===st.color)||(b.dataset.k==='mood'&&b.dataset.v===st.mood)||(b.dataset.k==='speed'&&b.dataset.v===st.speed);
  b.classList.toggle('on',on);
 });
}
function mascotPanelHTML(){
 const st=mascotSettings();
 const opt=(k,v,label)=>`<button class="mp-opt ${st[k]===v?'on':''}" data-action="mascot-set" data-k="${k}" data-v="${v}">${label}</button>`;
 return `<p class="mp-note">这只角色是本项目自己画的 SVG，动作与配色都可改。外部素材站 metalforge.xyz 的导出是付费组件（€29），没有素材文件可下载。</p>
 <div class="mp-row"><span>配色</span><div class="mp-opts">${opt('color','violet','紫')}${opt('color','sunset','橙')}${opt('color','mint','绿')}${opt('color','ink','灰')}</div></div>
 <div class="mp-row"><span>表情</span><div class="mp-opts">${opt('mood','curious','好奇')}${opt('mood','cool','酷')}</div></div>
 <div class="mp-row"><span>动作快慢</span><div class="mp-opts">${opt('speed','slow','慢')}${opt('speed','steady','常规')}${opt('speed','lively','活泼')}</div></div>
 <p class="mp-note">现在的动效：呼吸浮动、随机眨眼、瞳孔跟随鼠标、按住角色拖动可左右歪头。</p>`;
}
function bindMascotPanel(){}
function initMascot(){
 applyMascot();
 const friend=document.querySelector('.scene-friend');if(!friend)return;
 const svg=friend.querySelector('svg'),pupils=[...friend.querySelectorAll('.friend-pupil')];
 if(!svg)return;
 let drag=false,lastX=0,turn=0;
 const paint=(dx,dy)=>{svg.style.setProperty('--mx',(dx*4).toFixed(2)+'px');svg.style.setProperty('--my',(dy*4).toFixed(2)+'px')};
 const tilt=()=>{svg.style.transform='rotate('+turn.toFixed(1)+'deg) translateY(-2px)'};
 document.addEventListener('pointermove',e=>{
  const r=friend.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height*.52;
  if(drag){turn=Math.max(-18,Math.min(18,turn+(e.clientX-lastX)*.7));lastX=e.clientX;tilt();return}
  const dx=Math.max(-1,Math.min(1,(e.clientX-cx)/260)),dy=Math.max(-1,Math.min(1,(e.clientY-cy)/260));
  paint(dx,dy);
 },{passive:true});
 friend.addEventListener('pointerdown',e=>{drag=true;lastX=e.clientX;friend.setPointerCapture?.(e.pointerId)});
 addEventListener('pointerup',()=>{drag=false;turn=0;tilt()});
 friend.addEventListener('pointerleave',()=>{if(!drag)paint(0,0)});
}
function renderFloating(){document.querySelector('.floating-task')?.remove();if(route().page==='task')return;const t=tasks.find(t=>['queued','running'].includes(taskPhase(t)));if(t){const a=document.createElement('a');a.className='floating-task';a.href='#/task/'+t.id;a.innerHTML='<i></i> '+(t.engine==='seedance'?'有一个视频正在生成':'有一个作品正在演练中')+' <span class="pill-icon">'+icon('arrowUpRight')+'</span>';document.body.append(a)}}
async function analyzeDraft(file){
 reco={analyzing:true};render();
 try{
  const r=await fetch(apiUrl('api/analyze'),{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({photoDataUrl:await photoDataURL(file)})});
  const d=await r.json();
  if(!r.ok)throw Error(d.error);
  if(file!==draftPhoto)return;
  reco=d;scope=d.scope||'full';
  const top=reco.personalized&&reco.order[0];
  if(top&&(!selectedTemplate||!getTemplate(selectedTemplate)))selectedTemplate=top.id;
 }catch{reco=null;}
 render();
}
async function decodePhoto(file){
 // 1) 主流路径：createImageBitmap，支持 jpg/png/webp/gif/bmp/avif，且会按 EXIF 自动摆正
 try{const b=await createImageBitmap(file);if(b)b;return b}catch{}
 // 2) 兜底：<img> 能解的格式（个别浏览器 HEIC 只走这条路）
 const url=URL.createObjectURL(file);
 try{
  const img=new Image();img.decoding='sync';img.src=url;
  await (img.decode?img.decode():new Promise((ok,bad)=>{img.onload=ok;img.onerror=bad}));
  if(!img.naturalWidth)throw Error('EMPTY_IMAGE');
  // <img> 解出来的像素不带 EXIF 旋转，交给 createImageBitmap 再摆正
  try{const b=await createImageBitmap(img,{imageOrientation:'from-image'});if(b)return b}catch{}
  const c=document.createElement('canvas');
  c.width=img.naturalWidth;c.height=img.naturalHeight;
  const cx=c.getContext('2d');
  cx.fillStyle='#fff';cx.fillRect(0,0,c.width,c.height);
  cx.drawImage(img,0,0);
  return c;
 }catch{return null}
 finally{setTimeout(()=>URL.revokeObjectURL(url),3000)}
}
let heifLoader=null;
async function decodeHeif(file){
 // 浏览器原生解不了 HEIC 时，用本地托管的 libheif（wasm）兜底，只在这时才加载 1.2MB
 if(!heifLoader)heifLoader=new Promise((ok,bad)=>{
  const sc=document.createElement('script');
  sc.src='vendor/libheif-bundle.js?v=1';
  sc.onload=()=>ok(window.libheif);
  sc.onerror=()=>bad(Error('HEIF_LOAD_FAILED'));
  document.head.append(sc);
 });
 const factory=await heifLoader;
 const mod=typeof factory==='function'?await factory():factory;
 const buf=new Uint8Array(await file.arrayBuffer());
 const imgs=new mod.HeifDecoder().decode(buf);
 if(!imgs||!imgs.length)return null;
 const im=imgs[0];
 const w=im.get_width(),h=im.get_height();
 if(!w||!h)return null;
 const data=await new Promise((ok,bad)=>{
  const d=new Uint8ClampedArray(w*h*4);
  im.display({data:d,width:w,height:h},r=>r?ok(r.data):bad(Error('HEIF_DISPLAY_FAILED')));
 });
 const c=document.createElement('canvas');c.width=w;c.height=h;
 c.getContext('2d').putImageData(new ImageData(data,w,h),0,0);
 return c;
}
async function acceptPhoto(file){
 uploadError=validatePhoto(file);if(uploadError){render();return}
 isChecking=true;render();
 try{
  let src=await decodePhoto(file);
  if(!src){try{src=await decodeHeif(file)}catch{}}
  if(!src){
   // 最后兜底：本机解不了就交给服务器 ffmpeg 转 JPEG（TIFF、异常 HEIC 等）
   try{
    const r=await fetch('api/photo',{method:'POST',headers:{'content-type':file.type||'application/octet-stream'},body:file});
    if(r.ok)src=await createImageBitmap(await r.blob());
   }catch{}
  }
  if(!src)throw Error('DECODE_FAILED');
  const sw=src.width||src.naturalWidth,sh=src.height||src.naturalHeight;
  if(sw<160||sh<160){src.close&&src.close();throw Error('照片太小，至少需要 160 × 160 像素。')}
  // 统一转成 JPEG 并限制长边 1600px：iPhone 的 HEIC 能解就顺手转掉，20MB 的原图也不会撑爆提交
  const max=1600,scale=Math.min(1,max/Math.max(sw,sh));
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(sw*scale);canvas.height=Math.round(sh*scale);
  const cx=canvas.getContext('2d');
  // 透明 PNG 转 JPEG 会变黑底，先铺白
  cx.fillStyle='#fff';cx.fillRect(0,0,canvas.width,canvas.height);
  cx.drawImage(src,0,0,canvas.width,canvas.height);
  src.close&&src.close();
  let blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',0.92));
  // 太大就再压一档，保证能提交
  if(blob&&blob.size>1.6*1024*1024)blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',0.82));
  if(!blob)throw Error('PHOTO_CONVERT_FAILED');
  const jpg=new File([blob],String(file.name||'photo').replace(/\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'});
  if(photoURL)URL.revokeObjectURL(photoURL);
  draftPhoto=jpg;photoName=jpg.name;photoURL=URL.createObjectURL(jpg);uploadError='';scope='full';
  await saveDraft();analyzeDraft(jpg);setMascotState('happy',2400);
 }catch(e){
  const m=String(e&&e.message||'');
  if(/照片太小/.test(m))uploadError=m;
  else if(m==='PHOTO_CONVERT_FAILED')uploadError='照片处理失败，请换一张再试。';
  else if(file.type&&!/^image\//.test(file.type)&&!/\.(jpe?g|png|webp|hei[cf]|bmp|gif|tiff?|avif)$/i.test(file.name||''))uploadError='这不是图片文件，换一张照片试试。';
  else uploadError='这张照片打不开，可能是文件损坏或格式不常见。可以截个图再传，或先另存成 JPG。';
 }finally{isChecking=false;render();}
}
function bindDrop(){const zone=$('#drop-zone');if(!zone)return;zone.addEventListener('dragover',e=>{e.preventDefault();zone.classList.add('dragging')});zone.addEventListener('dragleave',()=>zone.classList.remove('dragging'));zone.addEventListener('drop',e=>{e.preventDefault();const f=e.dataTransfer.files;if(f.length!==1){uploadError='一次只需要一张个人照片。';render();return}acceptPhoto(f[0])})}
async function createTask(template,previous){if(submitting)return;const photo=previous?.photo||draftPhoto;if(!photo||!template.available){toast('先选一个可用模板，再放入照片。');return}submitting=true;render();const now=Date.now();const t={id:uid(),templateId:template.id,photo,photoName:previous?.photoName||photoName,scope:previous?.scope||scope,actor:previous?.actor||actor,createdAt:now,readyAt:now+20000,status:'queued',version:previous?previous.version+1:1,caption:sampleCaption(template),captionRevision:0};tasks.push(t);await saveTask(t);submitting=false;go('task/'+t.id);}
async function refreshCaption(t){
  if(t.captionFromAI)return;
  try{
    const r=await fetch(apiUrl('api/caption?templateId='+encodeURIComponent(t.templateId)),{headers:csrfHeaders({})});
    if(!r.ok)return;
    const c=await r.json();
    if(!c||!c.title)return;
    t.caption={title:c.title,body:c.body,tags:c.tags};
    t.captionFromAI=true;
    await saveTask(t);
  }catch{}
}
function captureCaption(t){for(const key of ['title','body','tags']){const input=$('[data-field="'+key+'"]');if(input)t.caption[key]=input.value}}
function copyTextSync(text){
  // 同步复制：HTTP 页面没有 navigator.clipboard，execCommand 是唯一可靠方案，
  // 而且必须在用户手势的同一个任务里执行，不能放在 await 之后。
  // 弹窗打开时 body 其余部分是 inert 的，选中会失效，所以 textarea 必须放进弹窗里。
  try{
    const host=document.querySelector('dialog[open]')||document.body;
    const ta=document.createElement('textarea');
    ta.value=text;ta.setAttribute('readonly','');
    ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';
    host.appendChild(ta);
    ta.focus();ta.select();ta.setSelectionRange(0,ta.value.length);
    const ok=document.execCommand('copy');ta.remove();return ok;
  }catch{return false}
}
async function copyText(text){
  if(copyTextSync(text))return true;
  try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true}}catch{}
  return false;
}
function copyFallback(text){
 closeDialogs();
 openInfo('手动复制这一步',`<p>当前浏览器挡住了自动复制（微信、部分手机浏览器都会这样）。文案已经选中，长按下面这段 → 全选 → 复制。</p><textarea class="copy-fallback" id="copy-fallback" readonly rows="6">${esc(text)}</textarea><p class="fine-print">复制好后回到抖音粘贴即可。</p>`);
 const box=$('#info-dialog')?.querySelector('#copy-fallback');
 if(box){box.focus();box.select();}
}
function inlineCopyFallback(text){
 // 自动复制被拦时，把全文留在当前弹窗里并全选，用户按 ⌘C 即可
 const dlg=document.querySelector('dialog[open]');
 if(!dlg)return false;
 const pre=dlg.querySelector('#publish-caption');   // 弹窗里本来就有全文，直接选中它
 if(pre){selectNode(pre);return true}
 let wrap=dlg.querySelector('#copy-inline');
 if(!wrap){
  wrap=document.createElement('div');
  wrap.id='copy-inline';wrap.className='copy-inline';
  wrap.innerHTML='<p class="copy-inline-tip">浏览器拦住了自动复制。文案已经全选，按 ⌘C / Ctrl+C；手机上长按文本框 → 全选 → 复制。</p><textarea class="copy-fallback" id="copy-inline-text" readonly rows="6"></textarea>';
  const body=dlg.querySelector('#publish-body')||dlg;
  const warn=body.querySelector('.publish-warning');
  if(warn)body.insertBefore(wrap,warn);else body.appendChild(wrap);
 }
 const ta=wrap.querySelector('#copy-inline-text');
 ta.value=text;
 wrap.scrollIntoView({block:'nearest'});
 ta.focus();ta.select();ta.setSelectionRange(0,text.length);
 return true;
}
async function copyCaption(t){
 captureCaption(t);
 const text=fullCaption(t.caption);
 if(copyTextSync(text)){toast('标题、正文、话题都复制好了，去抖音粘贴就行。');return}
 if(await copyText(text)){toast('标题、正文、话题都复制好了，去抖音粘贴就行。');return}
 if(inlineCopyFallback(text)){toast('自动复制被拦住了，文案已全选，按 ⌘C 或长按复制。');return}
 copyFallback(text);
}
const IN_WECHAT=/MicroMessenger/i.test(navigator.userAgent||'');
function wechatNote(t){return IN_WECHAT?`<div class="wechat-note" role="status"><span><b>微信里不能直接保存视频</b>点右上角 ··· → 在浏览器打开，再回来下载。</span>${t?`<button class="wechat-link" data-action="copy-link" data-id="${t.id}">${icon('link')}复制视频链接</button>`:''}</div>`:''}
function copyLink(t){
 const url=absVideoUrl(t);
 if(!url){toast('这条还没有可下载的文件。');return}
 if(copyTextSync(url)){toast('链接已复制，粘贴到浏览器打开就能保存。');return}
 if(inlineCopyFallback(url)){toast('自动复制被拦住了，链接已选中，按 ⌘C 复制。');return}
 copyFallback(url);
}
function absVideoUrl(t){try{const u=t.engine==='seedance'&&t.videoUrl?t.videoUrl:getTemplate(t.templateId)?.video;if(!u)return '';return new URL(u,location.href).href}catch{return ''}}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000)}
async function downloadVideo(t){
 const direct=absVideoUrl(t);
 if(IN_WECHAT&&direct){window.open(direct,'_blank','noopener');toast('视频已在新页面打开，长按画面即可保存。');return}
 if(!navigator.onLine){toast('现在没网，视频下载不了，联网后再试。');return}
 try{const r=await fetch(t.engine==='seedance'?(t.videoUrl||apiUrl('api/tasks/'+encodeURIComponent(t.providerTaskId)+'/video?token='+encodeURIComponent(t.token))):getTemplate(t.templateId).video,t.engine==='seedance'?{headers:{Authorization:'Bearer '+t.token}}:undefined);if(!r.ok)throw Error();const blob=await r.blob();if(blob.size<1000)throw Error();downloadBlob(blob,(t.engine==='seedance'?'RECAST-v':'RECAST-demo-v')+t.version+'.mp4');toast(t.engine==='seedance'?'已下载真实生成的视频。':'已下载生成的视频。');}catch{ if(direct){window.open(direct,'_blank','noopener');toast('已在新页面打开，长按画面或右键保存。');return} toast('视频下载失败，作品还在，可以再试。')}}
function openInfo(title,body){$('#info-title').textContent=title;$('#info-body').innerHTML=body;$('#info-dialog').showModal();}
async function photoDataURL(photo){return await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('照片读取失败'));r.readAsDataURL(photo);});}
async function submitLiveTask(t){
 const response=await fetch(apiUrl('api/tasks'),{method:'POST',headers:csrfHeaders({'Content-Type':'application/json'}),body:JSON.stringify({requestId:t.id,templateId:t.templateId,photoDataUrl:await photoDataURL(t.photo),scope:t.scope||'full'})});
 const result=await response.json();
 if(!response.ok){const e=Error(result.error||'提交失败，请重试。');e.code=result.code;throw e;}
 if(!/^cgt-[A-Za-z0-9_-]+$/.test(result.id||'')||!result.token)throw Error('提交失败，请重试。');
 t.providerTaskId=result.id;t.token=result.token;t.status=result.state||'queued';t.error='';t.uncertain=false;
}
async function createLiveTask(template){
 if(submitting||!canCreate(draftPhoto,template,isChecking,submitting))return;
  submitting=true;
 const t={id:uid(),engine:'seedance',templateId:template.id,photo:draftPhoto,photoName,scope:(reco&&reco.scope)||'full',actor:'A',createdAt:Date.now(),status:'submitting',version:1,caption:sampleCaption(template),captionRevision:0};
 tasks.push(t);await saveTask(t);go('task/'+t.id);
 try{await submitLiveTask(t);}catch(e){t.status='failed';t.uncertain=false;
  const raw=String(e.message||'');
  t.error=/Failed to fetch|NetworkError|load failed/i.test(raw)?'网络中断了，检查一下网络再点「重试」。':(raw||'提交失败，请重试。');}
 finally{submitting=false;await saveTask(t);render();}
}
const polling=new Set();
async function pollLiveTasks(){
 for(const t of tasks){
  if(t.engine!=='seedance'||t.paused||!t.providerTaskId||!['queued','running'].includes(t.status)||polling.has(t.id)||Date.now()-(t.lastPollAt||0)<10000)continue;
  polling.add(t.id);t.lastPollAt=Date.now();
  try{
   const response=await fetch(apiUrl('api/tasks/'+encodeURIComponent(t.providerTaskId)),{headers:csrfHeaders({Authorization:'Bearer '+t.token})});
   const result=await response.json();if(!response.ok)throw Error(result.error||'状态查询暂时不可用');
   if(result.state==='unknown')throw Error(result.error||'供应商状态暂不可识别');
   const previous=t.status;
   if(['queued','running','succeeded','failed'].includes(result.state))t.status=result.state;
   if(result.videoUrl)t.videoUrl=/^https?:/.test(result.videoUrl)?result.videoUrl:apiUrl(result.videoUrl);if(result.segments){t.segments=result.segments;t.segmentsDone=result.segmentsDone||0;t.merging=!!result.merging;}
   t.error=result.error||'';t.pollError='';if(t.status==='succeeded')await refreshCaption(t);await saveTask(t);
   if(previous!==t.status){if(route().page==='task'&&route().id===t.id){if(!game||t.status==='failed')render();}else if(route().page==='works')render();else renderFloating();}
  }catch(e){t.pollError='状态查询暂断，模型任务可能仍在继续。';const note=$('#poll-error');if(route().id===t.id&&note){note.innerHTML=`${esc(t.pollError)} <button class="text-link" data-action="poll-now" data-id="${t.id}">重新查询</button>`;}}
  finally{polling.delete(t.id);}
 }
}
function uid(){try{if(globalThis.crypto&&crypto.randomUUID)return crypto.randomUUID()}catch{}
 const b=new Uint8Array(16);try{if(globalThis.crypto&&crypto.getRandomValues)crypto.getRandomValues(b);else throw 0}catch{for(let i=0;i<16;i++)b[i]=Math.random()*256|0}
 b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
 const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20)}
function generationGate(){
 // 任何被挡住的情况都要给反馈，不然用户会觉得点了没反应
 if(!draftPhoto){toast('先放一张你的照片。');return}
 const tm=getTemplate(selectedTemplate);
 if(!tm){toast('先在下面挑一个片段，再点「让我出场」。');return}
 if(isChecking){toast('正在分析照片，稍等一两秒。');return}
 if(submitting)return;
 if(!tm.available){toast('这个片段暂时用不了，换一个试试。');return}if((tm.isTest||tm.available)&&apiConfig.configured){if(apiConfig.signInRequired){openInfo('登录后，开始你的这一幕。','<p>照片和模板已保存在当前浏览器。登录后回来继续，不会在登录时创建生成任务。</p><a class="wy-button" href="/signin-with-chatgpt?return_to=%2Fstudio.html" target="_top">用 ChatGPT 登录 ↗</a>');return}createLiveTask(tm);return}
 toast('生成服务还没准备好，请稍后重试。');
}
function downloadBrief(){const tm=getTemplate(selectedTemplate);if(!tm)return;const brief={product:'RECAST',templateId:tm.id,templateTitle:tm.title,templateSource:tm.isDemo?'demo':tm.platform,photoFileName:photoName,resolution:apiConfig.resolution||'720p',model:apiConfig.model||'wan3.0-video-HW',goal:'仅替换视频中的主角形象；保持配角、动作、镜头、场景与时序。照片不可见的衣物沿用原片。',status:'needs-source-and-authorized-portrait',containsPhoto:false};downloadBlob(new Blob([JSON.stringify(brief,null,2)],{type:'application/json'}),'recast-creation-brief.json');toast('需求已下载，不包含照片。');}
function capabilities(){openInfo('连接状态',`<div class="connection-list"><div><span>网页生成</span><b>${apiConfig.configured?'卡通编辑已接入':'尚未配置本地服务'}</b></div><div><span>视频模型</span><b class="connected">${(apiConfig.resolution||'720p')} 生成已接入</b></div><div><span>参考视频编辑</span><b class="connected">卡通主体替换已验证</b></div><div><span>真人照片替换</span><b>未验证</b></div><div><span>TikTok 原片下载</span><b class="connected">${platformSamples.downloaded||0} 条真实样本</b></div><div><span>近 7 天视频榜单</span><b>${platformSamples.recentQualified||0} / ${platformSamples.targetCount||50} 条</b></div><div><span>发布到抖音</span><b>需手动上传</b></div></div><p>所有模板均可真实生成，人物替换在 ${(apiConfig.resolution||'720p')} 下完成。</p><details><summary>查看模型编辑实测</summary><p>一次真实的原视频＋新形象编辑：4 秒、720×1280、任务 succeeded。紫色卡通主角替换为黄色，抽帧中背景与动作大体保留；不代表逐像素一致或真人可用。</p><div class="edit-comparison"><div><span>原视频</span><video controls playsinline preload="metadata" src="assets/recast-edit-source.mp4"></video></div><div><span>模型编辑结果</span><video controls playsinline preload="metadata" src="assets/recast-edit-result.mp4"></video></div></div><a class="info-link" href="recast-edit-receipt.json" download>下载本次编辑回执 ↗</a></details><details><summary>查看文生视频回执</summary><video class="connectivity-player" controls playsinline preload="metadata" src="assets/seedance-connectivity-720p.mp4"></video><p>这条卡通样片仅验证接口连通，不代表真人替换通过。</p><a class="info-link" href="seedance-live-result.json" download>下载成功回执 ↗</a></details><details><summary>查看真实下载样本</summary><p>以下是 TikTok 官方公开预览中的历史样本，仅验证下载链路，均不属于近 7 天热榜。</p><div class="source-samples">${(platformSamples.items||[]).map(x=>`<a href="${esc(x.sourceUrl)}" target="_blank" rel="noopener"><img src="${esc(x.cover)}" alt="${esc(x.author)}的视频封面"><span>${esc(x.author)}<small>${new Date(x.publishedAt*1000).toLocaleDateString('zh-CN')} · ${x.likes==null?'点赞未知':num(x.likes)+' 赞'}</small></span><span>↗</span></a>`).join('')}</div><a class="info-link" href="platform-samples.json" download>下载来源与原片校验记录 ↗</a></details><details><summary>数据采集与生成方案</summary><p>下载能力和热榜发现分别验证；技术记录会保留原始来源、时间范围和失败原因。</p><a class="info-link" href="collection-report.json" download>下载抖音采集记录 ↗</a><a class="info-link" href="generation-spec.json" download>下载完整生成 PE 与请求规格 ↗</a><a class="info-link" href="https://github.com/yt-dlp/yt-dlp" target="_blank" rel="noopener">yt-dlp 官方项目 ↗</a></details>`)}
function openPublish(t){
 captureCaption(t);saveTask(t);activePublish=t.id;const tm=getTemplate(t.templateId);
 $('#publish-body').innerHTML=`<p class="dialog-lead">视频、文案都确认好了吗？按这三步带走你的作品。</p><div class="publish-preview">${t.engine==='seedance'?`<video src="${esc(t.videoUrl)}" controls playsinline preload="metadata"></video>`:`<img src="${esc(tm.cover)}" alt="本次生成片段">`}<div><span class="section-label">${t.engine==='seedance'?'你的成片':'示例片段 · 未替换人物'}</span><h3>${esc(t.caption.title)}</h3><p>${esc(t.caption.body)}<br>${esc(t.caption.tags)}</p></div></div>
 <div class="handoff-steps"><div><span>1</span><div><strong>保存视频</strong><small>等会儿在抖音选择这个文件。</small></div><button class="small-button" data-action="download" data-id="${t.id}" aria-label="下载视频">${icon('download')}<span>下载视频</span></button></div><div><span>2</span><div><strong>带上文案</strong><small>标题、正文、话题一起复制，下面就是全文。</small><pre class="copy-preview" id="publish-caption" tabindex="0">${esc(fullCaption(t.caption))}</pre></div><button class="small-button" data-action="copy" data-id="${t.id}" aria-label="复制全部文案">${icon('copy')}<span>复制文案</span></button></div></div>
 ${wechatNote(t)}<div class="publish-warning">${t.engine==='seedance'?'请检查模型实际输出的形象、动作与背景。':''}抖音需要你手动上传视频、粘贴文案并确认发布。</div>
 <button class="wy-button handoff-main" data-action="confirm-handoff" data-id="${t.id}">确认并打开抖音 <span class="btn-icon">${icon('arrowUpRight')}</span></button><p class="handoff-note">打开平台不会自动上传或发布。还想改？关闭即可继续编辑。</p>`;
 $('#publish-dialog').showModal();
}
// GIF LZW：标准变长编码，next 超过 2^codeSize 时加宽，满 4095 发 clear 重置
async function makeGif(t){
 const hint=$('#gif-hint');
 const say=s=>{if(hint)hint.textContent=s};
 const src=t.engine==='seedance'&&t.videoUrl?t.videoUrl:getTemplate(t.templateId)?.video;
 if(!src){toast('这条还没有可转换的视频。');return}
 if(!/^https?:/i.test(src)){
  try{
   say('服务端转码中…（约 2–4 秒）');
   const r=await fetch('/api/gif',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({src,start:0.3,duration:3})});
   if(!r.ok)throw Error('SERVER_'+r.status);
   const blob=await r.blob();
   if(blob.size<3000)throw Error('EMPTY');
   downloadBlob(blob,'RECAST-'+String(t.id).slice(-6)+'.gif');
   const dims=r.headers.get('x-gif-dims')||'';
   say(`动图已生成（${dims}，${(blob.size/1024).toFixed(0)} KB），没下载成功可以再点一次。`);
   toast('动图已生成，可以直接发抖音。');
   return;
  }catch(e){say('服务端没转成，改用浏览器编码…')}
 }
 say('正在把成片转成 3 秒动图…');
 const video=document.createElement('video');
 video.crossOrigin='anonymous';video.muted=true;video.playsInline=true;video.preload='auto';video.src=src;
 await new Promise((ok,bad)=>{video.onloadedmetadata=ok;video.onerror=()=>bad(Error('视频读取失败'));});
 const dur=Math.min(3,Math.max(1,video.duration||3));
 const ratio=video.videoHeight/video.videoWidth||16/9;
 const w=GIF_LIMITS.maxW,h=Math.round(w*ratio/2)*2;
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 const frames=[];
 for(let i=0;i<GIF_LIMITS.frames;i++){
  const at=dur*(i/GIF_LIMITS.frames);
  await new Promise(ok=>{const done=()=>{video.removeEventListener('seeked',done);ok()};video.addEventListener('seeked',done);video.currentTime=at});
  ctx.drawImage(video,0,0,w,h);
  frames.push(gifIndexFrame(ctx.getImageData(0,0,w,h).data,gifPalette(),w));
  say(`正在把成片转成 3 秒动图… ${Math.round(((i+1)/GIF_LIMITS.frames)*100)}%`);
 }
 const blob=gifEncode(frames,w,h,GIF_LIMITS.delay);
 downloadBlob(blob,'RECAST-'+String(t.id).slice(-6)+'.gif');
 say(`动图已生成（${w}×${h}，${(blob.size/1024).toFixed(0)} KB），没下载成功可以再点一次。`);
 toast('动图已生成，可以直接发抖音。');
}
function hotWords(){
 const list=Array.isArray(topics)?topics:[];
 return list.map(t=>String(t&&t.word||'').trim()).filter(w=>w&&w.length<=12).slice(0,40);
}
function stopGame(){if(game){try{game.ctrl&&game.ctrl.stop&&game.ctrl.stop()}catch{}if(game.raf)cancelAnimationFrame(game.raf);game=null;}}
function startGame(t){
 stopGame();
 const panel=$('#game-panel');
 const box=document.createElement('div');box.id='game-complete';
 game={ctrl:mountWaitGame(panel,{taskId:t.id,words:hotWords(),onToast:toast}),raf:0,paused:false,complete:false};
 panel.append(box);
}
function drawGame(g){const {ctx:c}=g;c.clearRect(0,0,720,300);c.fillStyle='#e3d5ff';c.fillRect(0,0,720,300);c.strokeStyle='#2b1648';c.lineWidth=2;c.beginPath();c.moveTo(0,246);c.lineTo(720,246);c.stroke();c.fillStyle='#b8a2d6';for(let i=0;i<13;i++)c.fillRect(i*63,266,27,2);c.save();c.translate(126,240-g.y);c.strokeStyle='#2b1648';c.lineWidth=5;c.lineCap='round';c.beginPath();c.arc(0,-67,11,0,Math.PI*2);c.stroke();c.beginPath();c.moveTo(0,-55);c.lineTo(0,-25);c.moveTo(0,-48);c.lineTo(-17,-34);c.moveTo(0,-48);c.lineTo(19,-52);c.moveTo(0,-25);c.lineTo(-15,0);c.moveTo(0,-25);c.lineTo(18,-7);c.stroke();c.restore();c.fillStyle='#d9ff71';c.fillRect(g.x,201,25,44);c.strokeStyle='#2b1648';c.lineWidth=2;c.strokeRect(g.x,201,25,44);c.fillStyle='#8247eb';c.font='40px sans-serif';c.fillText('✳',580,75);if(g.over||g.paused){c.fillStyle='#2b1648c9';c.fillRect(210,90,310,70);c.fillStyle='white';c.font='22px sans-serif';c.textAlign='center';c.fillText(g.complete?'作品就绪，轮到你出场。':g.over?'小障碍，下次跳过去！':'先歇一下，随时继续。',365,133);c.textAlign='left'}}
function jump(){if(game&&!game.paused&&!game.over&&game.y===0)game.vy=-590}
async function action(e){const btn=e.target.closest('[data-action]');if(!btn||btn.disabled)return;const a=btn.dataset.action,id=btn.dataset.id,t=id?getTask(id):null;
 if(a==='live-delivery'){openInfo('Same scene. New character.',`<p>原视频＋新形象，经 Seedance 实际生成。720p · 4 秒 · 静音。</p><div class="edit-comparison"><div><span>原片 · 黄色主角</span><video controls playsinline preload="metadata" src="assets/recast-edit-result.mp4"></video></div><div><span>成片 · 紫色新形象</span><video controls playsinline preload="metadata" src="assets/recast-live-delivery.mp4"></video></div></div><a class="wy-button" href="assets/recast-live-delivery.mp4" download="RECAST-live-720p.mp4">下载真实成片 ↓</a><a class="info-link" href="recast-live-delivery.json" download>生成回执与完整 PE ↗</a><p class="fine-print">这是原创卡通实测。生成结果需检查动作、形象与背景；真人替换尚未开放。</p>`);return}
 if(a==='sample-identity'){if(submitting||isChecking)return;const r=await fetch('/assets/sample-original.jpg');if(!r.ok)throw Error('样例读取失败');await acceptPhoto(new File([await r.blob()],'RECAST-original.jpg',{type:'image/jpeg'}));if(uploadError)return;await saveDraft();render();toast(apiConfig.configured?'原创形象和片段已就位，点击「让我出场」开始真实生成。':'原创形象和片段已就位，可以体验创作流程。');return}
 if(a==='remove-photo'){if(photoURL)URL.revokeObjectURL(photoURL);draftPhoto=null;photoURL='';photoName='';uploadError='';await saveDraft();render();return}
 if(a==='mascot-panel'){openInfo('角色设置',mascotPanelHTML());bindMascotPanel();return}
 if(a==='mascot-set'){const k=btn.dataset.k,v=btn.dataset.v;const cur=mascotSettings();cur[k]=v;localStorage.setItem(MASCOT_KEY,JSON.stringify(cur));applyMascot();$('#info-body').innerHTML=mascotPanelHTML();bindMascotPanel();return}
 if(a==='select-template'){selectTemplate(id,{scroll:true});return}
 if(a==='preview'){const tm=getTemplate(id);openInfo(tm.title,`<video class="template-player" controls playsinline autoplay muted poster="${esc(tm.cover)}" src="${esc(tm.video)}"></video><p class="muted">${tm.isTest?'自有卡通素材，可用于验证真实编辑；不属于热门榜单。':tm.isDemo?'原创演示剪辑，不属于热门榜单。':esc(tm.author)}</p><button class="wy-button" data-action="use-preview" data-id="${id}">使用这个模板 <span class="btn-icon">${icon('arrowUpRight')}</span></button>`);return}
 if(a==='use-preview'){selectedTemplate=id;await saveDraft();closeDialogs();go('');render();$('#drop-zone')?.focus();return}
 if(a==='browse-templates'){$('#templates')?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});$('#templates .cover-button')?.focus({preventScroll:true});return}
 if(a==='template'){go('template/'+id);return}if(a==='filter'){category=btn.dataset.category;render();return}if(a==='mode'){browseMode=btn.dataset.mode;render();return}if(a==='upload'){if(isChecking)return;$('#photo-file').value='';$('#photo-file').click();return}if(a==='actor'){actor=btn.dataset.actor;render();return}if(a==='generate'){generationGate();return}
 if(a==='reconcile'&&t){if(submitting)return;submitting=true;btn.disabled=true;try{await submitLiveTask(t);}catch(e){t.error=e.message;}finally{submitting=false;await saveTask(t);render();}return}
 if(a==='demo-run'){closeDialogs();await createTask(getTemplate(selectedTemplate));return}
 if(a==='poll-now'&&t){t.lastPollAt=0;toast('正在重新查询进度…');await pollLiveTasks();render();return}if(a==='download-brief'){downloadBrief();return}if(a==='open-work'){go((taskPhase(t)==='succeeded'?'work/':'task/')+id);return}if(a==='cancel'&&t){if(t.engine==='seedance'){t.paused=!t.paused;t.lastPollAt=0;await saveTask(t);render();return}t.status='cancelled';await saveTask(t);render();return}if(a==='redo'&&t){if(t.engine==='seedance'){draftPhoto=t.photo;photoName=t.photoName;selectedTemplate=t.templateId;if(photoURL)URL.revokeObjectURL(photoURL);photoURL=URL.createObjectURL(t.photo);await saveDraft();go('');toast('已恢复输入，重新点击生成会创建新任务。');return}await createTask(getTemplate(t.templateId),t);return}if(a==='change-photo'&&t){draftPhoto=t.photo;photoName=t.photoName;if(photoURL)URL.revokeObjectURL(photoURL);photoURL=URL.createObjectURL(t.photo);scope=t.scope;selectedTemplate=t.templateId;actor=t.actor;await saveDraft();go('');toast('换一张照片，再点「让我出场」。');queueMicrotask(()=>nudgePhotoBox&&nudgePhotoBox());return}if(a==='game-start'&&t){startGame(t);return}if(a==='game-jump'){jump();return}if(a==='game-restart'&&t){startGame(t);return}if(a==='game-pause'&&game){game.paused=!game.paused;btn.textContent=game.paused?'继续':'暂停';return}if(a==='download'&&t){await downloadVideo(t);return}if(a==='gif'&&t){await makeGif(t);return}if(a==='copy-link'&&t){copyLink(t);return}if(a==='copy'&&t){await copyCaption(t);return}if(a==='publish'&&t){openPublish(t);return}if(a==='confirm-handoff'&&t&&activePublish===id){
  captureCaption(t);
  const text=fullCaption(t.caption);
  const copied=copyTextSync(text);          // 先同步复制，再跳转，保证粘贴板里有东西
  t.handoffAt=Date.now();
  saveTask(t).catch(()=>{});
  if(!copied){
    // 复制没成功就别跳走：到抖音那边没东西可粘，用户只会觉得按钮坏了
    inlineCopyFallback(text);
    toast('文案没复制成功，已经帮你全选，先按 ⌘C / 长按复制，再点「确认并打开抖音」。');
    return;
  }
  $('#publish-dialog').close();
  location.href='https://www.douyin.com/'; // 直接路由到抖音官方站，不用弹窗（会被拦）
  return}
if(a==='refine'&&t){captureCaption(t);undoCaption={id,caption:{...t.caption}};t.caption=sampleCaption(getTemplate(t.templateId),btn.dataset.tone);t.captionRevision++;await saveTask(t);render();toast('演示文案已调整，可以继续编辑。');return}if(a==='undo-caption'&&t&&undoCaption?.id===id){t.caption=undoCaption.caption;undoCaption=null;t.captionRevision++;await saveTask(t);render();toast('已撤销这次改写。');return}if(a==='version'&&t){document.querySelectorAll('[data-action="version"]').forEach(b=>{b.classList.toggle('active',b===btn);b.setAttribute('aria-pressed',String(b===btn))});$('#artifact-video').src=btn.dataset.version==='original'?getTemplate(t.templateId).video:(t.engine==='seedance'?t.videoUrl:getTemplate(t.templateId).video);$('#artifact-label').textContent=btn.dataset.version==='original'?'原始模板':t.engine==='seedance'?'模型真实输出':'预置示例 · 未进行人物替换';return}if(a==='storage-help'){openInfo('作品存在哪里','<p>作品和照片只存在这台设备的当前浏览器里，不会上传服务器，也不会同步到别的设备。</p><p>换设备、换浏览器、清缓存后这里会变空；想留着就先用「下载视频」存到本地。</p>');return}
 if(a==='capabilities'){capabilities();return}if(a==='close-info'){$('#info-dialog').close();return}if(a==='close-publish'){$('#publish-dialog').close();activePublish='';return}if(a==='credits'){openInfo('素材与创作来源。','<p>演示封面使用 Unsplash 人像，示例剪辑为本项目制作的轻运镜短片。人物不代表抖音作者，数字不是真实点赞。</p><a class="info-link" href="credits.json" target="_blank">查看图片来源</a><a class="info-link" href="https://unsplash.com/license" target="_blank" rel="noopener">Unsplash 许可</a>');}}
function selectNode(el){if(!el)return;const sel=getSelection();const range=document.createRange();range.selectNodeContents(el);sel.removeAllRanges();sel.addRange(range)}
const selectCaption=()=>selectNode($('#publish-caption'));
$('#publish-dialog').addEventListener('click',(e)=>{if(e.target.closest?.('#publish-caption'))selectCaption()});
$('#publish-dialog').addEventListener('focusin',(e)=>{if(e.target&&e.target.id==='publish-caption')selectCaption()});
$('#publish-dialog').addEventListener('close',()=>$('#publish-dialog').querySelectorAll('video').forEach(v=>v.pause()));
$('#info-dialog').addEventListener('close',()=>$('#info-dialog').querySelectorAll('video').forEach(v=>v.pause()));
document.querySelector('.skip-link').addEventListener('click',e=>{e.preventDefault();$('#app').focus();});
document.addEventListener('click',e=>action(e).catch(()=>{
 // 失败时把还停留在「进行中」的提示清掉，再按在线状态给准确的话
 const h=$('#gif-hint');
 if(h&&/(正在|服务端|编码)/.test(h.textContent))h.textContent='';
 toast(navigator.onLine?'这一步未完成，输入还在，请再试一次。':'现在没网，联网后再试这一步。');
}));
$('#photo-file').addEventListener('change',e=>{if(e.target.files[0])acceptPhoto(e.target.files[0])});
document.addEventListener('change',e=>{if(e.target.name==='scope'){scope=e.target.value;saveDraft();if($('#clothing-policy'))$('#clothing-policy').textContent=clothingPolicy(scope)}});
let saveTimer;document.addEventListener('input',e=>{if(!e.target.dataset.field)return;const t=getTask(route().id);if(!t)return;t.caption[e.target.dataset.field]=e.target.value;t.captionRevision++;clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveTask(t),200)});
window.addEventListener('hashchange',()=>{closeDialogs();activePublish='';render();window.scrollTo({top:0,behavior:'instant'})});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&game){game.paused=true;const btn=$('[data-action="game-pause"]');if(btn)btn.textContent='继续'}});
async function tick(){pollLiveTasks();let changed=false;for(const t of tasks){if(t.engine==='seedance')continue;const phase=taskPhase(t);if(phase!==t.status){t.status=phase;saveTask(t);changed=true}}const r=route(),t=getTask(r.id);if(r.page==='task'&&t&&t.status!=='cancelled'){const phase=taskPhase(t);if($('#task-badge')&&$('#task-badge').dataset.state!==phase){$('#task-badge').dataset.state=phase;$('#task-badge').textContent=taskBadge(t);$('#task-steps').innerHTML=steps(t);const pb=$('#task-progress');if(pb)pb.innerHTML=progressBlock(t)}
  else{ // 阶段没变，但百分比要跟着走，否则进度条看起来是卡死的
   const p=progressPercent(t),bar=$('#task-progress .progress-track');
   if(bar&&p!==null&&String(bar.getAttribute('aria-valuenow'))!==String(p)){
    bar.setAttribute('aria-valuenow',p);
    const fill=bar.querySelector('i');if(fill)fill.style.width=p+'%';
    const label=$('#task-progress .progress-label');
    if(label)label.textContent=label.textContent.replace(/\d+%$/,p+'%');
   }
  }if(phase==='succeeded'){const heading=$('.task-title');if(heading&&heading.textContent!==taskTitle(t))heading.textContent=taskTitle(t);if(game&&!game.complete){game.paused=true;game.complete=true;const hint=$('#game-hint');if(hint)hint.textContent='作品已就绪，直接查看下一幕。';document.querySelectorAll('.game-controls button,.game-topline button').forEach(b=>b.disabled=true);setMascotState('happy',2800);game?.ctrl?.complete?.();const target=$('#game-complete');if(target&&!target.innerHTML)target.innerHTML=completion(t);}else if(!game&&!$('.completed-rest'))$('#game-panel').innerHTML=gameWelcome(t);document.querySelector('[data-action="cancel"]')?.remove();}}if(changed){if(r.page==='works')render();else renderFloating()}}
async function init(){try{const responses=await Promise.all([fetch('demo-templates.json?v=recast2',{cache:'no-cache'}),fetch('hot-topics.json'),fetch('collection-report.json')]);for(const r of responses)if(!r.ok)throw Error();[templates,topics,collection]=await Promise.all(responses.map(r=>r.json()));platformSamples=await fetch('platform-samples.json').then(r=>r.json());try{const c=await fetch(apiUrl('api/config'),{cache:'no-store',headers:csrfHeaders({})});if(c.ok)apiConfig=await c.json();}catch{}templates=templates.map(t=>({...t,cover:t.cover.includes('?')||t.cover.startsWith('http')||t.cover.startsWith('/spark')?t.cover:t.cover+'?recast=1'}));await restoreDraft();tasks=(await readTasks()).filter(t=>getTemplate(t.templateId)).map(restoreTask);render();setInterval(tick,500);}catch{$('#app').innerHTML='<div class="shell"><div class="empty-state"><h2>素材暂时没加载出来。</h2><p>请检查连接后刷新，已有本地作品不会被清空。</p><button class="wy-button" onclick="location.reload()">重新加载</button></div></div>'}}
init();
