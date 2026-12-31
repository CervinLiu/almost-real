import { useState } from 'react';
import { apiGet, apiPost } from './api';

interface Preview {
  prompt: string;
  reply: string;
  score: number;
}
interface WorkshopResult {
  packId: string;
  name: string;
  styleBankSize: number;
  preview: Preview[];
  similarity: number;
  typical: string[];
  notes: string[];
  card: { name: string; age: number; city: string; job: string; taboos: string[] };
}

async function filePayload(
  file: File,
): Promise<{ name: string; content: string; encoding: 'text' | 'base64' }> {
  const isDocx = file.name.toLowerCase().endsWith('.docx');
  const content = isDocx
    ? ((
        await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result ?? ''));
          r.onerror = () => reject(new Error('read_failed'));
          r.readAsDataURL(file);
        })
      ).split(',')[1] ?? '')
    : await file.text();
  return { name: file.name, content, encoding: isDocx ? 'base64' : 'text' };
}

export default function WorkshopPage() {
  const [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [result, setResult] = useState<WorkshopResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [applyMsg, setApplyMsg] = useState('');
  const [mode, setMode] = useState<'new' | 'overwrite'>('new');
  const [identities, setIdentities] = useState<{ id: string; name: string; active: boolean }[]>([]);

  const run = async () => {
    setBusy(true);
    setError('');
    setApplyMsg('');
    try {
      const payload = await Promise.all(files.map(filePayload));
      const res = await apiPost<WorkshopResult & { ok: boolean }>('/api/workshop/run', {
        name,
        files: payload,
      });
      setResult(res);
      try {
        const id = await apiGet<{ items: { id: string; name: string; active: boolean }[] }>(
          '/api/identities',
        );
        setIdentities(id.items);
      } catch {
        // ignore
      }
    } catch (e) {
      setError(`失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const apply = async (targetMode: 'new' | 'overwrite') => {
    if (!result) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiPost<{ identity?: { id: string; name: string } }>(
        `/api/workshop/${result.packId}/apply`,
        {
          mode: targetMode,
          name: name || result.name,
        },
      );
      setApplyMsg(`已应用：${res.identity?.name ?? ''}`);
      window.setTimeout(() => (window.location.href = targetMode === 'new' ? '/' : '/chat'), 600);
    } catch (e) {
      setError(`应用失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="console-page">
      <header className="topbar">
        <a href="/">← 首页</a>
        <h1>人格工坊</h1>
        <a href="/chat">聊天</a>
      </header>
      <div className="workshop-grid">
        <section className="panel">
          <h2>投喂语料</h2>
          <p className="muted">
            导入聊天记录（jsonl）、背景文档、人物小传（txt/md/docx）、小说剧本片段。先做数据清洗与蒸馏，生成
            persona.yaml / 风格库 / few-shot；不训练模型。可选的 LoRA 微调需要独立 GPU
            环境，这里不做也不阻塞。
          </p>
          <label>新身份名字（可选）</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="不填则用文档里的名字或“新的人”"
          />
          <label>文件</label>
          <input
            type="file"
            multiple
            accept=".txt,.md,.docx,.jsonl"
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
          />
          {files.length > 0 && <div className="muted small">已选 {files.length} 个文件</div>}
          <div className="row">
            <button className="primary" disabled={busy || files.length === 0} onClick={() => void run()}>
              {busy ? '处理中…' : '生成人格包并预览'}
            </button>
            {result && (
              <button disabled={busy} onClick={() => void run()}>
                重新生成
              </button>
            )}
          </div>
          {error && <div className="error">{error}</div>}
          {result && (
            <div className="preview-summary">
              <h3>像不像评分：{Math.round(result.similarity * 100)}%</h3>
              <div className="muted">
                风格库 {result.styleBankSize} 条 · 抽取身份：{result.card.name}，{result.card.age} 岁，
                {result.card.city} · {result.card.job}
              </div>
              <div className="muted small">典型句：{result.typical.join(' / ')}</div>
              {result.notes.length > 0 && <div className="warn-text small">{result.notes.join('；')}</div>}
              <h3>应用</h3>
              <div className="row">
                <label className="check-line">
                  <input type="radio" checked={mode === 'new'} onChange={() => setMode('new')} /> 应用为新身份
                </label>
                <label className="check-line">
                  <input type="radio" checked={mode === 'overwrite'} onChange={() => setMode('overwrite')} />{' '}
                  覆盖当前身份
                </label>
              </div>
              {mode === 'overwrite' && (
                <div className="muted small">
                  覆盖前自动保留配置版本；关系、记忆不丢，可回滚。目标：当前活跃身份
                </div>
              )}
              <button className="primary" disabled={busy} onClick={() => void apply(mode)}>
                {mode === 'new' ? '应用为新身份' : '覆盖当前身份'}
              </button>
              {applyMsg && <div className="ok-text">{applyMsg}</div>}
            </div>
          )}
        </section>
        <section className="panel">
          <h2>20 条测试对话预览</h2>
          {!result && <div className="muted">运行后展示 20 条试跑、逐条评分与典型句。</div>}
          {result && (
            <>
              <div className="muted small">评分为字符长度/语料启发式，不是模型裁判；20 条仅供快速对照。</div>
              <div className="preview-list">
                {result.preview.map((p, i) => (
                  <div className="preview-item" key={i}>
                    <div className="muted">他：{p.prompt}</div>
                    <div>她：{p.reply}</div>
                    <div className="small">像不像：{Math.round(p.score * 100)}%</div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
      {identities.length > 0 && (
        <div className="muted small">
          现有身份：{identities.map((i) => `${i.name}${i.active ? '（当前）' : ''}`).join('、')}
        </div>
      )}
    </div>
  );
}
