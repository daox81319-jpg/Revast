// 照片分诊 + 模板排序。纯函数，无 IO，便于单测。
// 原则：能判断就推荐，判断不了就回退到热榜，永远不拦用户。

export function triage(a) {
  if (!a) return { verdict: 'unknown', note: '' };
  const ratio = Number(a.face_ratio) || 0;
  if (a.subject === 'landscape' || a.subject === 'object' || a.subject === 'other') {
    return { verdict: 'no_person', note: '没有识别到人物，已按热门榜单排序。换成一张有清晰人脸的自拍，替换效果会好很多。' };
  }
  if (a.subject === 'pet') return { verdict: 'pet', note: '识别到的是宠物，目前只能替换真人主角，已按热门榜单排序。' };
  if (!a.face_visible || ratio < 8 || a.sharpness <= 2) {
    return { verdict: 'blurry', note: '照片偏模糊或脸太小，已为你挑了更容易成功的短视频、小动作模板。建议换一张正面、光线均匀的照片。' };
  }
  if (a.subject === 'multi_person') return { verdict: 'multi', note: '照片里有多个人，系统会取最清晰的一张脸。' };
  if (ratio < 15) return { verdict: 'ok_soft', note: '照片里人脸偏小（全身或远景），脸部细节可能不够像，想要更像本人建议换一张近一点的照片。' };
  if (a.sharpness === 3) return { verdict: 'ok_soft', note: '照片清晰度一般，效果可能不稳定。' };
  return { verdict: 'ok', note: '' };
}

// 返回排好序的模板，每条带 score 和 reason（只有真正命中标签时才给理由）
export function rank(templates, analysis, now = Date.now()) {
  const t = triage(analysis);
  const hot = (x) => Math.log10(1 + (x.likes || 0)) / 6;
  const age = (x) => (x.addedAt ? Math.max(0, (now - x.addedAt) / 86400000) : 30);
  const fresh = (x) => Math.max(0, 1 - age(x) / 30) * 0.15;
  const base = (x) => hot(x) + fresh(x);
  const noPerson = ['no_person', 'pet', 'unknown'].includes(t.verdict);
  const rows = templates.map((x) => {
    let score = base(x), reasons = [];
    if (!noPerson) {
      const g = analysis.gender;
      if (g !== 'unknown' && x.gender && x.gender !== 'unknown') {
        if (g === x.gender) { score += 0.5; reasons.push('性别匹配'); } else score -= 0.6;
      }
      if (t.verdict === 'blurry' || t.verdict === 'ok_soft') {
        if (x.motion === 'low') { score += 0.5; reasons.push('动作幅度小，更稳'); } else if (x.motion === 'high') score -= 0.5;
        if ((x.duration || 0) <= 15) score += 0.2; else score -= 0.3;
        if (x.framing === 'closeup' || x.framing === 'half_body') score += 0.2;
      } else {
        if (analysis.framing === 'closeup' && x.framing === 'full_body') score -= 0.3;
        if (analysis.framing === 'full_body' && x.framing === 'full_body') { score += 0.3; reasons.push('全身照，适合全身舞'); }
        if (analysis.framing === 'half_body' && x.framing !== 'full_body') { score += 0.2; reasons.push('半身照，适合上半身动作'); }
        if (analysis.framing === 'closeup' && x.framing === 'closeup') { score += 0.3; reasons.push('特写，适合近景'); }
      }
    }
    return { id: x.id, score, reason: reasons.slice(0, 2).join('，') };
  });
  rows.sort((a, b) => b.score - a.score);
  // 只有在真的做过个性化（不是回退热榜）时，才标「最适合你」
  const personalized = !noPerson && rows[0] && rows[0].reason;
  return { verdict: t.verdict, note: t.note, personalized: Boolean(personalized), order: rows };
}

// 替换范围：由照片取景决定，用户不用选
export function scopeFor(analysis) {
  if (!analysis) return 'full';
  return { closeup: 'head', half_body: 'upper', full_body: 'full' }[analysis.framing] || 'full';
}
