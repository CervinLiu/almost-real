/** 从模型输出中提取 JSON：容忍 ```json 围栏、前后说明文字 */
export function extractJson(text: string): unknown | null {
  if (!text) return null;
  const stripped = text
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();
  const direct = tryParse(stripped);
  if (direct !== undefined) return direct;
  const start = stripped.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = stripped.slice(start, i + 1);
        const parsed = tryParse(candidate);
        if (parsed !== undefined) return parsed;
        break;
      }
    }
  }
  // 再试一次数组/宽松情况
  const lastBrace = stripped.lastIndexOf('}');
  if (lastBrace > start) {
    const candidate = stripped.slice(start, lastBrace + 1);
    const parsed = tryParse(candidate);
    if (parsed !== undefined) return parsed;
  }
  return null;
}

function tryParse(text: string): unknown | undefined {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // 中文约 1.5 字/token，英文约 4 字符/token，粗略混合估算
  return Math.max(1, Math.ceil(text.length / 1.6));
}
