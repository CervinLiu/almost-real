import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, apiPost } from './api';
import LoginPage from './LoginPage';

interface IdentityCard {
  id: string;
  name: string;
  nickname: string;
  stage: number;
  stageName: string;
  avatarUrl: string | null;
  latestLine: string;
  deviationCount: number;
  incubation?: Job | null;
  active: boolean;
  v4?: any;
  onboardingCompleted: boolean;
}
interface Job {
  id: string;
  personaId: string;
  status: string;
  stage: number;
  stageName: string;
  progress: number;
  endsAt: number;
  startedAt: number;
  pausedAt: number | null;
  logs: string[];
  mode: string;
  firstMessage?: string | null;
  processedBytes?: number;
  totalBytes?: number;
  platformStatus?: string | null;
}
interface HomeData {
  identities: IdentityCard[];
  activeId: string;
  brand: string;
  tagline: string;
}
interface Options {
  complexities: { key: string; name: string; description: string; secretCount: number }[];
  stylePacks: { key: string; name: string; description: string }[];
  permissions: { key: string; label: string; note: string }[];
  relationTemplates: { key: string; name: string; text: string }[];
  platforms: string[];
}

const PLATFORM_NAMES: Record<string, string> = {
  telegram: 'Telegram',
  dingtalk: '钉钉',
  'wechat-ilink': '微信',
  qq: 'QQ',
  whatsapp: 'WhatsApp',
  line: 'Line',
};
const STAGE_NAMES = ['解析', '蒸馏', '建忆', '熟悉', '备话'];

async function uploadFileChunked(file: File): Promise<string> {
  const start = await apiPost<{ upload: { id: string } }>('/api/v4/uploads', { filename: file.name });
  const id = start.upload.id;
  const CHUNK = 4 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const blob = file.slice(offset, offset + CHUNK);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result ?? ''));
      r.onerror = () => reject(new Error('read_failed'));
      r.readAsDataURL(blob);
    });
    await apiPost(`/api/v4/uploads/${id}/chunk`, { dataBase64: dataUrl.split(',')[1] ?? '' });
  }
  await apiPost(`/api/v4/uploads/${id}/finish`, {});
  return id;
}

export default function V4Home() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [home, setHome] = useState<HomeData | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [wizard, setWizard] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [jobPersona, setJobPersona] = useState<string | null>(null);
  const [showJob, setShowJob] = useState(false);
  const pollRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const me = await apiGet<{ authenticated: boolean }>('/api/auth/me');
      if (!me.authenticated) {
        setAuthed(false);
        return;
      }
      setAuthed(true);
      const [h, o] = await Promise.all([
        apiGet<HomeData>('/api/v4/home'),
        apiGet<Options>('/api/v4/options'),
      ]);
      setHome(h);
      setOptions(o);
      setError('');
      // 如果当前有孵化中的身份，自动显示进度
      const running = h.identities.find((i) => i.incubation && i.incubation.status !== 'completed');
      if (running?.incubation) {
        setJob(running.incubation);
        setJobPersona(running.id);
        setShowJob(true);
      }
    } catch (e) {
      const msg = (e as Error).message;
      if (msg === '401') setAuthed(false);
      else setError(`加载失败：${msg}`);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!showJob || !job || job.status === 'completed' || job.status === 'cancelled') return;
    pollRef.current = window.setInterval(async () => {
      try {
        const next = await apiGet<Job & { selfModel?: any; identity?: IdentityCard }>(
          `/api/v4/incubation/${job.id}`,
        );
        setJob(next);
        if (next.status === 'completed') {
          await load();
        }
      } catch {
        // ignore poll errors
      }
    }, 2500);
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [showJob, job?.id, job?.status, load]);

  if (authed === false) return <LoginPage />;
  if (!home || !options) return <div className="console-page">{error || '加载中…'}</div>;

  const activate = async (id: string) => {
    await apiPost(`/api/identities/${id}/activate`, {});
    await load();
  };

  return (
    <div className="ar-home">
      <header className="ar-head">
        <div>
          <h1 className="serif">Almost Real</h1>
          <div className="ar-sub">a most real</div>
        </div>
        <a href="/social" className="ar-adjust">
          社
        </a>
        <a href="/console" className="ar-adjust">
          调
        </a>
      </header>
      <div className="ar-actions">
        <button className="build-btn" onClick={() => setWizard(true)}>
          build friend
        </button>
        <span className="ar-line">她有自己的生活。她不是人，别把她当成真实的人。</span>
      </div>

      {showJob && job && (
        <section className="panel incubation-panel">
          <div className="row spread">
            <h2>
              孵化中 ·{' '}
              {job.mode === 'auto' ? '自动化模式' : job.mode === 'persona' ? '人格模式' : 'know everything'}
            </h2>
            <span
              className={`tag ${job.status === 'completed' ? 'ok' : job.status === 'cancelled' ? 'warn' : ''}`}
            >
              {job.status}
            </span>
          </div>
          <div className="progress">
            <span style={{ width: `${Math.round(job.progress * 100)}%` }} />
          </div>
          <div className="row wrap">
            {STAGE_NAMES.map((s, i) => (
              <span key={s} className={`step ${i < job.stage ? 'done' : i === job.stage ? 'current' : ''}`}>
                {s}
              </span>
            ))}
          </div>
          <div className="muted small">
            进度 {Math.round(job.progress * 100)}%（由后台实际解析/蒸馏工作量驱动）{' '}
            {job.totalBytes
              ? `· 已处理 ${Math.round(((job.processedBytes ?? 0) / job.totalBytes) * 100)}% 字节`
              : ''}{' '}
            · 不可跳过
            {job.platformStatus !== 'connected' ? ' · 首条消息仅网页可收到（平台未连接）' : ''}
          </div>
          <div className="incubation-log">
            {job.logs.slice(-8).map((l, i) => (
              <div key={i} className="small muted">
                {l}
              </div>
            ))}
          </div>
          {job.status === 'running' && (
            <div className="row wrap">
              <button
                onClick={async () => {
                  const r = await apiPost<any>(`/api/v4/incubation/${job.id}/pause`, {});
                  if (r.job) setJob(r.job);
                }}
              >
                暂停
              </button>
              <button
                onClick={async () => {
                  const r = await apiPost<any>(`/api/v4/incubation/${job.id}/cancel`, {});
                  if (r.job) setJob(r.job);
                  await load();
                }}
              >
                取消
              </button>
            </div>
          )}
          {job.status === 'paused' && (
            <div className="row wrap">
              <button
                onClick={async () => {
                  const r = await apiPost<any>(`/api/v4/incubation/${job.id}/resume`, {});
                  if (r.job) setJob(r.job);
                }}
              >
                继续
              </button>
              <button
                onClick={async () => {
                  const r = await apiPost<any>(`/api/v4/incubation/${job.id}/cancel`, {});
                  if (r.job) setJob(r.job);
                  await load();
                }}
              >
                取消
              </button>
            </div>
          )}
          {job.status === 'completed' && (
            <div className="row wrap">
              {job.firstMessage && (
                <span className="latest-line">她的第一条：{JSON.parse(job.firstMessage).join(' ')}</span>
              )}
              <button
                className="primary"
                onClick={async () => {
                  await activate(job.personaId);
                  window.location.href = `/chat`;
                }}
              >
                进入聊天
              </button>
              <button
                onClick={() => {
                  setShowJob(false);
                  setJob(null);
                  void load();
                }}
              >
                关闭
              </button>
            </div>
          )}
          {job.status === 'cancelled' && (
            <div className="warn-text small">已取消；此身份聊天入口保持关闭。可以重新 build friend。</div>
          )}
        </section>
      )}

      {home.identities.length > 0 && (
        <section className="identity-list">
          {home.identities.map((i) => (
            <div key={i.id} className={`identity-card ${i.active ? 'active' : ''}`}>
              <div className="avatar big">
                {i.avatarUrl ? <img src={i.avatarUrl} alt="" /> : i.name.slice(0, 1)}
              </div>
              <div className="identity-main">
                <div className="row spread">
                  <strong>{i.name}</strong>
                  <span className="tag">{i.stageName}</span>
                </div>
                <div className="muted small">{i.latestLine || '她还没说话。'}</div>
                <div className="muted small">
                  偏离默认 {i.deviationCount} 项 · {i.incubation?.status ?? '无孵化任务'}
                </div>
                {i.incubation && i.incubation.status !== 'completed' && (
                  <div className="muted small">孵化中 {Math.round(i.incubation.progress * 100)}%</div>
                )}
                <div className="row wrap">
                  {i.incubation?.status === 'completed' && (
                    <button
                      className="primary"
                      onClick={async () => {
                        await activate(i.id);
                        window.location.href = '/chat';
                      }}
                    >
                      进入聊天
                    </button>
                  )}
                  <a className="button-link" href={`/mind/${i.id}`}>
                    心智
                  </a>
                  <button
                    onClick={() => {
                      if (i.incubation) {
                        setJob(i.incubation);
                        setJobPersona(i.id);
                        setShowJob(true);
                      }
                    }}
                  >
                    孵化
                  </button>
                </div>
              </div>
            </div>
          ))}
        </section>
      )}

      {wizard && options && (
        <CreationWizard
          options={options}
          onClose={() => setWizard(false)}
          onCreated={(createdJob, pid) => {
            setWizard(false);
            setJob(createdJob);
            setJobPersona(pid);
            setShowJob(true);
            void load();
          }}
        />
      )}
      {jobPersona && (
        <div className="muted small">
          当前身份：{home.identities.find((i) => i.id === jobPersona)?.name ?? jobPersona}
        </div>
      )}
      <footer className="ar-footer">
        Almost Real · source-available · 她不是人，别把她当成真实的人。 · <a href="/about">关于</a>
      </footer>
    </div>
  );
}

function CreationWizard({
  options,
  onClose,
  onCreated,
}: {
  options: Options;
  onClose: () => void;
  onCreated: (job: Job, pid: string) => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [age, setAge] = useState(26);
  const [gender, setGender] = useState<'female' | 'male' | 'other' | 'unspecified'>('female');
  const [complexity, setComplexity] = useState('medium');
  const [frontProvider, setFrontProvider] = useState<'mock' | 'openai-compat'>('mock');
  const [frontModel, setFrontModel] = useState('mock-frontstage');
  const [frontBaseUrl, setFrontBaseUrl] = useState('https://api.deepseek.com');
  const [frontKey, setFrontKey] = useState('');
  const [backEnabled, setBackEnabled] = useState(false);
  const [backProvider, setBackProvider] = useState<'mock' | 'openai-compat'>('mock');
  const [backModel, setBackModel] = useState('mock-backstage');
  const [backBaseUrl, setBackBaseUrl] = useState('https://api.deepseek.com');
  const [backKey, setBackKey] = useState('');
  const [initial, setInitial] = useState<'stranger' | 'friend' | 'lover'>('stranger');
  const [originText, setOriginText] = useState('');
  const [template, setTemplate] = useState('custom');
  const [platform, setPlatform] = useState(options.platforms[0] ?? 'telegram');
  const [mode, setMode] = useState<'official' | 'unofficial'>('official');
  const [acks, setAcks] = useState<Record<string, boolean>>({
    own_account: false,
    accept_risk: false,
    read_warmup: false,
  });
  const [sourceMode, setSourceMode] = useState<'auto' | 'persona' | 'know_everything'>('auto');
  const [stylePack, setStylePack] = useState('gentle');
  const [files, setFiles] = useState<File[]>([]);
  const [permissions, setPermissions] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const forcedKnow = initial !== 'stranger';
  const effectiveSource = forcedKnow ? 'know_everything' : sourceMode;
  const allAcks = acks.own_account && acks.accept_risk && acks.read_warmup;

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    setFiles([...files, ...Array.from(list).slice(0, 8)]);
  };

  const validate = (): string[] => {
    const missing: string[] = [];
    if (!name.trim() || !age || age < 1) missing.push('姓名/年龄');
    if (!frontProvider || (frontProvider === 'openai-compat' && (!frontModel || !frontBaseUrl || !frontKey)))
      missing.push('主模型');
    if (backEnabled && backProvider === 'openai-compat' && (!backModel || !backBaseUrl || !backKey))
      missing.push('副模型');
    if (!originText.trim()) missing.push('怎么认识');
    if (mode === 'unofficial' && !allAcks) missing.push('非官方三项确认');
    if (forcedKnow && !options.permissions.some((p) => permissions[p.key]))
      missing.push('know everything 授权（朋友/恋人强制）');
    if (effectiveSource === 'persona' && files.length === 0) missing.push('人格文件');
    if (effectiveSource === 'know_everything' && !options.permissions.some((p) => permissions[p.key]))
      missing.push('know everything 授权');
    return missing;
  };
  const missing = validate();

  const submit = async () => {
    if (missing.length > 0) {
      setError(`还缺：${missing.join('、')}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const uploadIds: string[] = [];
      if (effectiveSource !== 'auto') {
        for (const file of files) uploadIds.push(await uploadFileChunked(file));
      }
      const payload = {
        basic: { name: name.trim(), age: Number(age), gender },
        complexity,
        models: {
          frontstage: {
            provider: frontProvider,
            baseUrl: frontBaseUrl,
            model: frontModel,
            apiKey: frontKey || undefined,
          },
          backstage: backEnabled
            ? {
                provider: backProvider,
                baseUrl: backBaseUrl,
                model: backModel,
                apiKey: backKey || undefined,
              }
            : null,
        },
        relation: { initial, originText: originText.trim(), template },
        platform: {
          platform,
          mode,
          acknowledgements: mode === 'unofficial' ? acks : {},
        },
        source: {
          mode: effectiveSource,
          stylePack,
          uploadIds: effectiveSource === 'auto' ? undefined : uploadIds,
          permissions: effectiveSource === 'know_everything' ? permissions : undefined,
          rawDeleteAfterParse: true,
        },
      };
      const res = await apiPost<any>('/api/v4/identities', payload);
      onCreated(res.job, res.identity.id);
    } catch (e) {
      setError(`创建失败：${(e as Error).message}`);
      setBusy(false);
    }
  };

  const titles = ['基础信息', '人格复杂度', 'API 配置', '初始关系', '平台配置', '人格来源'];
  return (
    <div className="overlay">
      <div className="creation-modal">
        <div className="row spread">
          <h2>{titles[step]}</h2>
          <span className="muted small">第 {step + 1} / 6 步</span>
        </div>
        {step === 0 && (
          <div className="wizard-card">
            <label>姓名</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="她的名字" />
            <div className="two-col">
              <div>
                <label>年龄</label>
                <input type="number" value={age} onChange={(e) => setAge(Number(e.target.value))} />
              </div>
              <div>
                <label>性别</label>
                <select value={gender} onChange={(e) => setGender(e.target.value as any)}>
                  <option value="female">女</option>
                  <option value="male">男</option>
                  <option value="other">其他</option>
                  <option value="unspecified">不指定</option>
                </select>
              </div>
            </div>
          </div>
        )}
        {step === 1 && (
          <div className="complexity-grid">
            {options.complexities.map((c) => (
              <div
                key={c.key}
                className={`complexity-card ${complexity === c.key ? 'selected' : ''}`}
                onClick={() => setComplexity(c.key)}
              >
                <strong>{c.name}</strong>
                <div className="muted small">{c.description}</div>
                <div className="small">秘密 {c.secretCount}</div>
              </div>
            ))}
          </div>
        )}
        {step === 2 && (
          <div className="wizard-card">
            <label>主模型（台前，必填）</label>
            <div className="row wrap">
              <select
                value={frontProvider}
                onChange={(e) => {
                  setFrontProvider(e.target.value as any);
                  setFrontModel(e.target.value === 'mock' ? 'mock-frontstage' : 'deepseek-flash');
                }}
              >
                <option value="mock">mock（本地）</option>
                <option value="openai-compat">OpenAI 兼容</option>
              </select>
              <input
                value={frontModel}
                onChange={(e) => setFrontModel(e.target.value)}
                placeholder="模型名"
              />
              {frontProvider === 'openai-compat' && (
                <input
                  value={frontBaseUrl}
                  onChange={(e) => setFrontBaseUrl(e.target.value)}
                  placeholder="Base URL"
                />
              )}
            </div>
            {frontProvider === 'openai-compat' && (
              <div className="two-col">
                <div>
                  <label>API Key（保存在本机数据库，容器重建后仍在）</label>
                  <input type="password" value={frontKey} onChange={(e) => setFrontKey(e.target.value)} />
                </div>
              </div>
            )}
            <label className="check-line">
              <input
                type="checkbox"
                checked={backEnabled}
                onChange={(e) => setBackEnabled(e.target.checked)}
              />{' '}
              配置副模型（幕后整理，可选）
            </label>
            {backEnabled && (
              <>
                <div className="row wrap">
                  <select
                    value={backProvider}
                    onChange={(e) => {
                      setBackProvider(e.target.value as any);
                      setBackModel(e.target.value === 'mock' ? 'mock-backstage' : 'deepseek-flash');
                    }}
                  >
                    <option value="mock">mock（本地）</option>
                    <option value="openai-compat">OpenAI 兼容</option>
                  </select>
                  <input value={backModel} onChange={(e) => setBackModel(e.target.value)} />
                  {backProvider === 'openai-compat' && (
                    <input value={backBaseUrl} onChange={(e) => setBackBaseUrl(e.target.value)} />
                  )}
                </div>
                {backProvider === 'openai-compat' && (
                  <div className="two-col">
                    <div>
                      <label>副模型 Key（保存在本机数据库）</label>
                      <input type="password" value={backKey} onChange={(e) => setBackKey(e.target.value)} />
                    </div>
                  </div>
                )}
                <div className="ok-text small">
                  副模型目前仅用于每周自我模型整理；其余后台任务尚未迁移（70/30 占比未达成）。
                </div>
              </>
            )}
          </div>
        )}
        {step === 3 && (
          <div className="wizard-card">
            <label>从哪开始</label>
            <div className="row wrap">
              {[
                { key: 'stranger', name: '陌生人' },
                { key: 'friend', name: '朋友' },
                { key: 'lover', name: '恋人' },
              ].map((r) => (
                <label key={r.key} className="check-line">
                  <input
                    type="radio"
                    checked={initial === r.key}
                    onChange={() => {
                      setInitial(r.key as any);
                      if (r.key !== 'stranger') setSourceMode('know_everything');
                    }}
                  />{' '}
                  {r.name}
                </label>
              ))}
            </div>
            {forcedKnow && (
              <div className="warn-text small">
                朋友 / 恋人开局强制 know everything：不然她对你一无所知，一开口就穿帮。
              </div>
            )}
            <label>怎么认识（会进入她的记忆）</label>
            <div className="preset-row">
              {options.relationTemplates.map((t) => (
                <button
                  key={t.key}
                  onClick={() => {
                    setTemplate(t.key);
                    setOriginText(t.text);
                  }}
                >
                  {t.name}
                </button>
              ))}
            </div>
            <textarea
              value={originText}
              onChange={(e) => setOriginText(e.target.value)}
              rows={3}
              placeholder="自由写：你们是怎么认识的…"
            />
          </div>
        )}
        {step === 4 && (
          <div className="wizard-card">
            <label>平台（六选一）</label>
            <div className="row wrap">
              <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
                {options.platforms.map((p) => (
                  <option key={p} value={p}>
                    {PLATFORM_NAMES[p] ?? p}
                  </option>
                ))}
              </select>
              <select value={mode} onChange={(e) => setMode(e.target.value as any)}>
                <option value="official">官方</option>
                <option value="unofficial">非官方</option>
              </select>
            </div>
            {mode === 'unofficial' && (
              <div className="ack-box">
                <div className="warn-text small">
                  非官方：暴露低、风险高；前 14 天按 20% 频率养号。三项都要确认：
                </div>
                {[
                  ['own_account', '这是我本人的账号，不是买来/借来的'],
                  ['accept_risk', '我知道可能被风控、被封号，风险自担'],
                  ['read_warmup', '我接受前 14 天按 20% 频率养号'],
                ].map(([k, label]) => (
                  <label key={k} className="check-line small">
                    <input
                      type="checkbox"
                      checked={acks[k] ?? false}
                      onChange={(e) => setAcks({ ...acks, [k]: e.target.checked })}
                    />{' '}
                    {label}
                  </label>
                ))}
              </div>
            )}
            <div className="muted small">平台连接由「调 → 平台」管理；未验证不会显示 connected。</div>
          </div>
        )}
        {step === 5 && (
          <div className="wizard-card">
            <label>来源模式</label>
            <div className="preset-row">
              {[
                { key: 'auto', name: '自动化' },
                { key: 'persona', name: '人格' },
                { key: 'know_everything', name: '进阶 know everything' },
              ].map((s) => (
                <label key={s.key} className="check-line">
                  <input
                    type="radio"
                    checked={effectiveSource === s.key}
                    disabled={forcedKnow && s.key !== 'know_everything'}
                    onChange={() => setSourceMode(s.key as any)}
                  />{' '}
                  {s.name}
                </label>
              ))}
            </div>
            {effectiveSource === 'auto' && (
              <>
                <label>内置语气包（十个）</label>
                <select value={stylePack} onChange={(e) => setStylePack(e.target.value)}>
                  {options.stylePacks.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name} · {p.description}
                    </option>
                  ))}
                </select>
                <div className="muted small">
                  后台实际执行解析/蒸馏/建忆/熟悉/备话；自动化无需文件，但仍需等后台完成。
                </div>
              </>
            )}
            {effectiveSource === 'persona' && (
              <>
                <label>聊天记录 / 文档 / 小说 / 问答</label>
                <input
                  type="file"
                  multiple
                  accept=".txt,.md,.docx,.jsonl"
                  onChange={(e) => void addFiles(e.target.files)}
                />
                <div className="muted small">
                  已选 {files.length} 个；分片上传后后台流式解析/蒸馏（进度由工作量驱动）；不做模型微调。
                </div>
              </>
            )}
            {effectiveSource === 'know_everything' && (
              <>
                <div className="muted small">逐项授权，随时可在控制台撤销；不做实时监控、不上传第三方。</div>
                <div className="cap-grid">
                  {options.permissions.map((p) => {
                    const unsupported = p.key === 'photos' || p.key === 'audio';
                    return (
                      <label key={p.key} className="check-line small" title={p.note}>
                        <input
                          type="checkbox"
                          disabled={unsupported}
                          checked={permissions[p.key] ?? false}
                          onChange={(e) => setPermissions({ ...permissions, [p.key]: e.target.checked })}
                        />{' '}
                        {p.label}
                        {unsupported ? '（暂不支持 OCR/ASR）' : ''}
                      </label>
                    );
                  })}
                </div>
                <label>可解析的文件（文档/聊天文本）</label>
                <input
                  type="file"
                  multiple
                  accept=".txt,.md,.docx,.jsonl"
                  onChange={(e) => void addFiles(e.target.files)}
                />
                <div className="muted small">
                  图片/录音暂不支持（已禁用）；解析不全时会标注“她知道的不多”。文件分片上传，孵化在后台流式处理。
                </div>
              </>
            )}
          </div>
        )}
        {error && <div className="error">{error}</div>}
        {missing.length > 0 && <div className="muted small">还缺：{missing.join('、')}</div>}
        <div className="modal-actions">
          <button onClick={() => (step === 0 ? onClose() : setStep(step - 1))}>
            {step === 0 ? '取消' : '上一步'}
          </button>
          {step < 5 ? (
            <button className="primary" onClick={() => setStep(step + 1)}>
              下一步
            </button>
          ) : (
            <button className="primary" disabled={busy || missing.length > 0} onClick={() => void submit()}>
              {busy ? '正在开始…' : '开始孵化'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
