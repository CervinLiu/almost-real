import { describe, expect, it } from 'vitest';
import { estimateTokens, extractJson } from '../src/llm/json';

describe('extractJson', () => {
  it('parses plain, fenced and surrounded objects', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"b":"值"}\n```')).toEqual({ b: '值' });
    expect(extractJson('好的，结果是：{"c":{"d":2}} 完毕')).toEqual({ c: { d: 2 } });
    expect(extractJson('{"text":"包含 } 和 { 的字符串"}')).toEqual({ text: '包含 } 和 { 的字符串' });
    expect(extractJson('前面 {"a":"\\"引号\\""} 后面')).toEqual({ a: '"引号"' });
  });

  it('returns null for invalid input', () => {
    expect(extractJson('')).toBeNull();
    expect(extractJson('没有 JSON')).toBeNull();
    expect(extractJson('{broken')).toBeNull();
    expect(extractJson('{ "a": }')).toBeNull();
    expect(extractJson('no braces {"x":1')).toBeNull();
  });

  it('estimates tokens', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('你好')).toBeGreaterThan(0);
    expect(estimateTokens('a'.repeat(160))).toBe(100);
  });
});
