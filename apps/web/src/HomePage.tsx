import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';

interface Habitat {
  platform: string;
  name: string;
  kind: string;
  exposure: number;
  risk: number;
  note: string;
  capabilities?: Record<string, boolean>;
}

interface Identity {
  id: string;
  name: string;
  nickname: string;
  onboardingCompleted: boolean;
  active: boolean;
  stage: number;
  stageName: string;
  avatarUrl: string | null;
  provider: string;
  model: string;
}

interface HomeInfo {
  persona: { id: string; name: string; city: string; district: string; job: string; relation: string };
  relation: { stage: number; stageName: string; xp: number };
  stage: number;
  stageName: string;
  avatarUrl: string | null;
  deviationCount: number;
  tooManyDeviations: boolean;
  onboardingCompleted: boolean;
  latestLine: string;
  todaySchedule: { start: string; end: string; type: string; label: string; location: string }[];
  identities: Identity[];
  activeId: string;
}

interface OnboardingInfo {
  onboarding: { completed: boolean } | null;
  model: { provider: string; baseUrl: string; apiKeyEnv: string; model: string } | null;
  platforms: Habitat[];
  bindings: { platform: string; status: string }[];
}

const GATE_TEXT =
  '不建议你调。默认值是从你的聊天记录里长出来的，比任何滑杆都准。每改一项，她就少一点像你认识的那个人。真想改，改完记得点"让她自己长回去"。';
const RANDOM_NAMES = [
  '林晚',
  '苏念',
  '陈予安',
  '周小满',
  '顾南',
  '江晚晴',
  '沈知意',
  '宋遥',
  '许青禾',
  '温以宁',
];

function readFileForFeed(
  file: File,
): Promise<{ name: string; content: string; encoding: 'text' | 'base64' }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const isDocx = file.name.toLowerCase().endsWith('.docx');
    if (isDocx) {
      reader.onload = () => {
        const dataUrl = String(reader.result ?? '');
        resolve({ name: file.name, content: dataUrl.split(',')[1] ?? '', encoding: 'base64' });
      };
    } else {
      reader.onload = () =>
        resolve({ name: file.name, content: String(reader.result ?? ''), encoding: 'text' });
    }
    reader.onerror = () => reject(new Error('读取文件失败'));
    if (isDocx) reader.readAsDataURL(file);
    else reader.readAsText(file);
  });
}

function capLabel(key: string): string {
  const map: Record<string, string> = {
    dm: '私聊',
    group: '群聊',
    media: '图片',
    voice: '语音',
    typing: '输入中',
    readReceipt: '已读回执',
    proactive: '主动推送',
    addContact: '加好友',
    moments: '朋友圈',
  };
  return map[key] ?? key;
}

export default function HomePage() {
  const [info, setInfo] = useState<OnboardingInfo | null>(null);
  const [home, setHome] = useState<HomeInfo | null>(null);
  const [catalog, setCatalog] = useState<Habitat[]>([]);
  const [gateOpen, setGateOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [o, h] = await Promise.all([
        apiGet<OnboardingInfo>('/api/onboarding'),
        apiGet<HomeInfo>('/api/console/home'),
      ]);
      setInfo(o);
      setHome(h);
      const p = await apiGet<{ catalog: Habitat[] }>('/api/console/platforms');
      setCatalog(p.catalog);
      setError('');
    } catch (e) {
      setError(`加载失败：${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div className="console-page">
        <div className="error">{error}</div>
        <button onClick={() => void load()}>重试</button>
      </div>
    );
  }
  if (!info || !home) return <div className="console-page">加载中…</div>;
  if (!info.onboarding?.completed) {
    return <Wizard info={info} catalog={catalog} onDone={() => void load()} />;
  }

  const switchIdentity = async (id: string) => {
    await apiPost(`/api/identities/${id}/activate`, {});
    await load();
  };

  return (
    <div className="home-page">
      <div className="home-card">
        <div className="home-top">
          <div className="avatar big">
            {home.avatarUrl ? <img src={home.avatarUrl} alt="" /> : home.persona.name.slice(0, 1)}
          </div>
          <div>
            <h1>{home.persona.name}</h1>
            <div className="muted">
              {home.stageName} · {home.persona.city}
              {home.persona.district ? ` ${home.persona.district}` : ''} · {home.persona.job}
            </div>
            <div className="relation-line">
              关系阶段：{home.stage} · 经验 {Math.round(home.relation.xp)}
            </div>
          </div>
        </div>
        <div className="today">
          <div className="section-label">今日日程</div>
          <div className="schedule-row">
            {home.todaySchedule
              .filter((b) => b.type !== 'sleep')
              .map((b, i) => (
                <span className="schedule-chip" key={i}>
                  {b.start} {b.label}
                </span>
              ))}
          </div>
        </div>
        <div className="latest">
          <div className="section-label">她最近说</div>
          <div>{home.latestLine || '她还没开口。'}</div>
        </div>
        <div className="devline">
          {home.deviationCount > 10 ? (
            <span className="warn-text">你调得有点多了，她可能会变得不像她。</span>
          ) : (
            <span className="muted">
              {home.deviationCount === 0 ? '她还在自己长' : `已偏离默认 ${home.deviationCount} 项`}
            </span>
          )}
        </div>
        <div className="home-actions">
          <button className="primary" onClick={() => (window.location.href = '/chat')}>
            进入聊天
          </button>
          <button
            onClick={() => {
              setConfirmed(false);
              setGateOpen(true);
            }}
          >
            调
          </button>
          <button onClick={() => (window.location.href = '/workshop')}>人格工坊</button>
        </div>
        {home.identities.length > 1 && (
          <div className="identity-switch">
            <span className="muted">身份</span>
            <select value={home.activeId} onChange={(e) => void switchIdentity(e.target.value)}>
              {home.identities.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} {i.active ? '· 当前' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {gateOpen && (
        <div className="overlay">
          <div className="gate-modal">
            <h2>高级设置</h2>
            <p className="gate-warning">{GATE_TEXT}</p>
            <label className="check-line">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              我知道我在做什么
            </label>
            <div className="modal-actions">
              <button onClick={() => setGateOpen(false)}>取消</button>
              <button
                className="primary"
                disabled={!confirmed}
                onClick={() => {
                  sessionStorage.setItem('console_unlocked', '1');
                  window.location.href = '/console';
                }}
              >
                进入控制台
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="muted small">
        当前模型 {home.identities.find((i) => i.active)?.provider} /{' '}
        {home.identities.find((i) => i.active)?.model} · <a href="/debug">调试</a>
      </div>
    </div>
  );
}

function Wizard({ info, catalog, onDone }: { info: OnboardingInfo; catalog: Habitat[]; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [provider, setProvider] = useState(
    info.model?.provider === 'openai-compat' ? 'openai-compat' : 'mock',
  );
  const [baseUrl, setBaseUrl] = useState(info.model?.baseUrl || 'https://api.deepseek.com');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState(info.model?.model || 'deepseek-flash');
  const [apiKeyEnv, setApiKeyEnv] = useState(info.model?.apiKeyEnv || 'LLM_API_KEY');
  const [tested, setTested] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [testMsg, setTestMsg] = useState('');
  const [name, setName] = useState('');
  const [skipFeed, setSkipFeed] = useState(false);
  const [files, setFiles] = useState<{ name: string; content: string; encoding: 'text' | 'base64' }[]>([]);
  const [platform, setPlatform] = useState('local');
  const [bindings, setBindings] = useState<Record<string, string>>(
    Object.fromEntries(info.bindings.map((b) => [b.platform, b.status])),
  );
  const [token, setToken] = useState('');
  const [platformMsg, setPlatformMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const testModel = async () => {
    setTested('testing');
    setTestMsg('');
    try {
      const res = await apiPost<{ ok: boolean; error?: string; latencyMs?: number }>(
        '/api/onboarding/test-model',
        {
          model: { provider, baseUrl, apiKey, model, apiKeyEnv },
        },
      );
      if (res.ok) {
        setTested('ok');
        setTestMsg(`连接成功（${res.latencyMs ?? 0}ms）`);
      } else {
        setTested('fail');
        setTestMsg(`连接失败：${res.error ?? '未知错误'}`);
      }
    } catch (e) {
      setTested('fail');
      setTestMsg(`连接失败：${(e as Error).message}`);
    }
  };

  const connect = async (p: string) => {
    setPlatformMsg('');
    try {
      await apiPost('/api/console/platforms', {
        platform: p,
        mode: 'official',
        config: p === 'telegram' && token ? { token } : undefined,
      });
      const res = await apiPost<{ ok: boolean; error?: string; binding?: { status: string }; note?: string }>(
        `/api/console/platforms/${p}/test`,
        { token: p === 'telegram' ? token : undefined },
      );
      setBindings((prev) => ({ ...prev, [p]: res.binding?.status ?? 'unverified' }));
      setPlatformMsg(res.ok ? '已连接' : `未连接：${res.error ?? res.note ?? '需要真实账号验证'}`);
    } catch (e) {
      setPlatformMsg(`未连接：${(e as Error).message}`);
    }
  };

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list).slice(0, 8)) {
      try {
        next.push(await readFileForFeed(f));
      } catch {
        // ignore file
      }
    }
    setFiles(next);
  };

  const finish = async () => {
    setBusy(true);
    setError('');
    try {
      await apiPost('/api/onboarding/complete', {
        name: name.trim(),
        model: { provider, baseUrl, apiKey, model, apiKeyEnv },
        skipFeed,
        feedFiles: files,
        habitatPlatform: platform,
        createNew: files.length > 0,
      });
      onDone();
      window.location.href = '/chat';
    } catch (e) {
      setError(`开始失败：${(e as Error).message}`);
      setBusy(false);
    }
  };

  const selectedConnected = platform === 'local' || platform === 'pwa' || bindings[platform] === 'connected';
  const steps = ['模型', '名字', '投喂', '栖息地'];

  return (
    <div className="wizard">
      <div className="wizard-head">
        <div className="step-dots">
          {steps.map((s, i) => (
            <span key={s} className={`step ${i === step ? 'current' : i < step ? 'done' : ''}`}>
              {i + 1}. {s}
            </span>
          ))}
        </div>
        <h1>养一个记得你生活的人</h1>
      </div>

      {step === 0 && (
        <section className="wizard-card">
          <h2>先选一个模型</h2>
          <label>提供方</label>
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value);
              setTested('idle');
            }}
          >
            <option value="mock">mock（本地替身，默认，不需要 key）</option>
            <option value="openai-compat">OpenAI 兼容接口（真实模型）</option>
          </select>
          {provider === 'openai-compat' && (
            <>
              <label>Base URL</label>
              <input
                value={baseUrl}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setTested('idle');
                }}
              />
              <label>API Key（只写入 `.env`，不存数据库）</label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setTested('idle');
                }}
                placeholder="sk-…"
              />
              <label>模型</label>
              <input
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  setTested('idle');
                }}
              />
              <label>key 环境变量名</label>
              <input value={apiKeyEnv} onChange={(e) => setApiKeyEnv(e.target.value)} />
            </>
          )}
          <div className="row">
            <button onClick={() => void testModel()} disabled={tested === 'testing'}>
              {tested === 'testing' ? '测试中…' : '测试连接'}
            </button>
            {testMsg && <span className={tested === 'ok' ? 'ok-text' : 'warn-text'}>{testMsg}</span>}
          </div>
          <div className="modal-actions">
            <button className="primary" disabled={tested !== 'ok'} onClick={() => setStep(1)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 1 && (
        <section className="wizard-card">
          <h2>她叫什么</h2>
          <label>名字</label>
          <div className="row">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="比如 林晚"
              maxLength={24}
            />
            <button onClick={() => setName(RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)]!)}>
              随机
            </button>
          </div>
          <div className="modal-actions">
            <button onClick={() => setStep(0)}>上一步</button>
            <button className="primary" disabled={!name.trim()} onClick={() => setStep(2)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="wizard-card">
          <h2>让她认识你</h2>
          <p className="muted">
            可以投喂聊天记录、背景文档、人物小传（txt / md / docx / jsonl）。这一步可以跳过。
          </p>
          <input
            type="file"
            multiple
            accept=".txt,.md,.docx,.jsonl"
            onChange={(e) => void addFiles(e.target.files)}
          />
          {files.length > 0 && (
            <ul className="file-list">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`}>
                  {f.name}
                  <button onClick={() => setFiles(files.filter((_, idx) => idx !== i))}>移除</button>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">跳过的话，她只能长成一个通用的人</p>
          <label className="check-line">
            <input
              type="checkbox"
              checked={skipFeed}
              onChange={(e) => {
                setSkipFeed(e.target.checked);
                if (e.target.checked) setFiles([]);
              }}
            />
            跳过投喂，用默认人格
          </label>
          <div className="modal-actions">
            <button onClick={() => setStep(1)}>上一步</button>
            <button className="primary" disabled={!skipFeed && files.length === 0} onClick={() => setStep(3)}>
              下一步
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="wizard-card">
          <h2>选一个栖息地</h2>
          <p className="muted">平台标识、暴露程度和风险都在这里，选一个你愿意承担的。未连接不能开始养她。</p>
          <div className="habitat-list">
            {catalog.map((c) => {
              const b = bindings[c.platform];
              const connected = c.platform === 'local' || c.platform === 'pwa' || b === 'connected';
              return (
                <div
                  key={c.platform}
                  className={`habitat-card ${platform === c.platform ? 'selected' : ''}`}
                  onClick={() => setPlatform(c.platform)}
                >
                  <div className="row spread">
                    <strong>{c.name}</strong>
                    <span className={`tag ${connected ? 'ok' : 'warn'}`}>
                      {connected ? 'connected' : (b ?? 'unverified')}
                    </span>
                  </div>
                  <div className="muted small">{c.note}</div>
                  <div className="matrix">
                    <span>暴露 {Math.round(c.exposure * 100)}%</span>
                    <span>风险 {Math.round(c.risk * 100)}%</span>
                    {c.capabilities &&
                      Object.entries(c.capabilities)
                        .filter(([, v]) => v)
                        .slice(0, 6)
                        .map(([k]) => (
                          <span key={k} className="cap">
                            {capLabel(k)}
                          </span>
                        ))}
                  </div>
                  {c.platform !== 'local' && c.platform !== 'pwa' && (
                    <div className="row">
                      {c.platform === 'telegram' && (
                        <input
                          placeholder="Bot token（可选，用于真实测试）"
                          value={token}
                          onChange={(e) => setToken(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                        />
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void connect(c.platform);
                        }}
                      >
                        连接 / 测试
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {platformMsg && <div className="muted small">{platformMsg}</div>}
          <label className="check-line">
            <input type="checkbox" checked={skipFeed} readOnly hidden />
          </label>
          {error && <div className="error">{error}</div>}
          <div className="modal-actions">
            <button onClick={() => setStep(2)}>上一步</button>
            <button className="primary" disabled={!selectedConnected || busy} onClick={() => void finish()}>
              {busy ? '正在开始…' : '开始养她'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
