export function sortTemplates(items,category='全部'){
 return items.filter(t=>category==='全部'||t.category===category).slice().sort((a,b)=>Number(!!b.isTest)-Number(!!a.isTest)||b.likes-a.likes||String(a.id).localeCompare(String(b.id)));
}
export function clothingPolicy(scope){return {head:'采用照片中的面容与发型；上装、下装沿用原视频。',upper:'采用照片中的面容、发型和上装；未展示的下装沿用原视频。',full:'采用照片中可见的完整形象与穿搭；未展示的部分沿用原视频。'}[scope]||clothingPolicy('head')}
export function taskPhase(task,now=Date.now()){
 if(task.engine==='seedance')return task.paused?'paused':task.status;
 if(task.status==='cancelled'||task.status==='failed')return task.status;
 if(now>=task.readyAt)return 'succeeded';
 return now-task.createdAt<3500?'queued':'running';
}
export function fullCaption(c){return [c.title?.trim(),c.body?.trim(),c.tags?.trim()].filter(Boolean).join('\n\n')}
export function sampleCaption(template,tone='natural'){
 const variants={natural:{title:template.title+'，换我来演。',body:'不太会拍视频，也想认真记录自己。\n给平凡的一天，留一个主角时刻。'},fun:{title:'导演说，这次主角是我。',body:'不会运镜，不会剪辑，\n但今天的主角光环，先借我戴一下。'},short:{title:'这次，我来。',body:'把日常过成自己的主场。'}};
 return {...(variants[tone]||variants.natural),tags:'#我的主角时刻 #生活碎片 #RECAST'};
}
export function validatePhoto(file){
 if(!file)return '请选择一张照片。';
 if(!file.size)return '这个文件是空的，换一张试试。';
 if(file.size>40*1024*1024)return '照片超过 40MB，请换一张小一点的（手机直出一般 2–8MB）。';
 return '';
}
export function nextObstacleSpeed(score){return Math.min(400,230+score*2)}

export function canCreate(photo,template,checking=false,pending=false){return !!photo&&!!template?.available&&!checking&&!pending}
export function restoreTask(t){return t.engine==='seedance'&&t.status==='submitting'&&!t.providerTaskId?{...t,status:'failed',uncertain:false,error:'上次提交没有完成，点「重试」再来一次。'}:t}

export function taskTitle(task){
 const phase=taskPhase(task);

 if(phase==='succeeded')return task.engine==='seedance'?'你的视频，准备好了。':'交互演练完成。';
 return {cancelled:'输入已保留，随时回来。',failed:'这次生成没完成。',paused:'已暂停查看，输入还在。',submitting:'正在提交你的创作。'}[phase]||'下一幕，正在路上。';
}
