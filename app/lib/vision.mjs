// 视觉模型调用：照片分诊、模板打标共用。走 OpenAI 兼容的对话网关，输出强制 JSON。
const BASE = () => (process.env.CHAT_API_BASE || 'https://www.autodl.art/api/v1').replace(/\/+$/, '');
const KEY = () => process.env.CHAT_API_KEY || '';
const MODEL = () => process.env.VISION_MODEL || 'qwen3-vl-plus';

export const PHOTO_PROMPT = `你是照片质检员。只输出一个 JSON，不要解释。字段：
subject: person|multi_person|pet|landscape|object|other
face_visible: true/false（正脸或微侧脸是否清晰可辨）
sharpness: 1-5（5最清晰，3为一般，2以下明显模糊）
framing: closeup|half_body|full_body|none
gender: male|female|unknown
face_ratio: 人脸占画面高度百分比，整数`;

export const TEMPLATE_PROMPT = `你是短视频选片编辑。下面是同一条竖屏视频的 3 帧。只输出一个 JSON，不要解释。字段：
persons: 画面中主要人物数量（整数）
imitable: 是否是普通人可以模仿的动作视频（舞蹈、手势舞、卡点、变装、摆拍都算 true；纯口播、纯风景、影视剧片段、特效滤镜 false）
safe: 内容是否适合公司内部展示（不含明显擦边、暴露、低俗、政治敏感，true/false）
gender: male|female|unknown
framing: closeup|half_body|full_body
motion: low|mid|high（手势舞/摆拍 low，上半身舞 mid，全身大幅动作 high）
category: 舞蹈|变装|剧情|生活
title: 不超过 6 个字的中文标题
target: 用于视频编辑提示词，形如「画面中穿X色Y、Z发型的男生/女生」，只描述主角外观，不超过 30 字`;

export async function askVision(dataUrls, prompt) {
  if (!KEY()) throw new Error('CHAT_API_KEY 未配置');
  const content = [...dataUrls.map((u) => ({ type: 'image_url', image_url: { url: u } })), { type: 'text', text: prompt }];
  const res = await fetch(`${BASE()}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL(), messages: [{ role: 'user', content }], max_tokens: 500, temperature: 0 }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await res.json().catch(() => null);
  const text = data?.choices?.[0]?.message?.content || '';
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) throw new Error('视觉模型未返回 JSON: ' + text.slice(0, 120));
  return JSON.parse(m[0]);
}
