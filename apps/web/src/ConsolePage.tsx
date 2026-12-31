import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPatch, apiPost } from './api';
import { BasicPersonality, PersonalityTab } from './ConsoleFormTabs';
import { DemandsTab, GoalsTab, MemoryTab, SensitiveTab } from './ConsoleDataTabs';
import { DebugTab, ModelTab, PackTab, PlatformsTab, PromptsTab } from './ConsoleSystemTabs';

const TABS = [
  '形象',
  '人格',
  '语气',
  '生活',
  '兴趣',
  '关系',
  '暗线目标',
  '要求',
  '敏感词',
  '记忆',
  '平台',
  '模型',
  '提示词',
  '调试',
  '版本与人格包',
] as const;
type Tab = (typeof TABS)[number];

const GATE_TEXT =
  '不建议你调。默认值是从你的聊天记录里长出来的，比任何滑杆都准。每改一项，她就少一点像你认识的那个人。真想改，改完记得点"让她自己长回去"。';

interface ConfigResponse {
  personaId: string;
  config: any;
  defaults: any;
  deviations: string[];
  deviationCount: number;
  sources: Record<string, string>;
  version: number;
  identities: { id: string; name: string; active: boolean; onboardingCompleted: boolean }[];
}

export default function ConsolePage() {
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem('console_unlocked') === '1');
  const [confirmed, setConfirmed] = useState(false);
  const [cfgData, setCfgData] = useState<ConfigResponse | null>(null);
  const [pid, setPid] = useState('');
  const [tab, setTab] = useState<Tab>('形象');
  const [mode, setMode] = useState<'basic' | 'advanced' | 'expert'>('advanced');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [jsonText, setJsonText] = useState('');

  const reloadConfig = useCallback(async (targetPid?: string) => {
    try {
      const url = targetPid ? `/api/console/config?personaId=${targetPid}` : '/api/console/config';
      const data = await apiGet<ConfigResponse>(url);
      setCfgData(data);
      setPid(data.personaId);
      setJsonText(JSON.stringify(data.config, null, 2));
      setError('');
    } catch (e) {
      setError(`加载配置失败：${(e as Error).message}`);
    }
  }, []);

  useEffect(() => {
    if (!unlocked) return;
    void reloadConfig();
  }, [unlocked, reloadConfig]);

  const patch = async (obj: any, summary?: string) => {
    if (!pid) return;
    try {
      await apiPatch('/api/console/config', { personaId: pid, patch: obj, summary });
      setMsg(summary ?? '已保存');
      await reloadConfig(pid);
    } catch (e) {
      setError(`保存失败：${(e as Error).message}`);
    }
  };

  if (!unlocked) {
    return (
      <div className="overlay gate-full">
        <div className="gate-modal">
          <h2>高级设置</h2>
          <p className="gate-warning">{GATE_TEXT}</p>
          <label className="check-line">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            我知道我在做什么
          </label>
          <div className="modal-actions">
            <button onClick={() => (window.location.href = '/')}>返回首页</button>
            <button
              className="primary"
              disabled={!confirmed}
              onClick={() => {
                sessionStorage.setItem('console_unlocked', '1');
                setUnlocked(true);
              }}
            >
              进入控制台
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (error && !cfgData) {
    return (
      <div className="console-page">
        <div className="error">{error}</div>
        <button onClick={() => void reloadConfig()}>重试</button>
      </div>
    );
  }
  if (!cfgData) return <div className="console-page">加载中…</div>;

  const deviations = cfgData.deviations;
  const commonProps = {
    cfg: cfgData.config,
    deviations,
    sources: cfgData.sources,
    patch,
    pid,
    mode,
    onReload: () => reloadConfig(pid),
  };

  const renderTab = () => {
    if (tab === '暗线目标') return <GoalsTab pid={pid} />;
    if (tab === '要求') return <DemandsTab pid={pid} />;
    if (tab === '敏感词') return <SensitiveTab pid={pid} />;
    if (tab === '记忆') return <MemoryTab pid={pid} />;
    if (tab === '平台') return <PlatformsTab pid={pid} />;
    if (tab === '模型')
      return (
        <ModelTab
          cfg={cfgData.config}
          deviations={deviations}
          sources={cfgData.sources}
          patch={patch}
          pid={pid}
        />
      );
    if (tab === '提示词') return <PromptsTab pid={pid} />;
    if (tab === '调试') return <DebugTab pid={pid} />;
    if (tab === '版本与人格包')
      return (
        <PackTab
          pid={pid}
          refresh={async () => {
            await reloadConfig(pid);
          }}
        />
      );
    return <PersonalityTab tab={tab} {...commonProps} />;
  };

  const reset = async () => {
    if (!window.confirm('所有字段恢复默认，N 归零。确定让她自己长回去？')) return;
    await apiPost('/api/console/reset', { personaId: pid });
    setMsg('已恢复默认');
    await reloadConfig(pid);
  };

  return (
    <div className="console-page">
      <header className="console-top">
        <div className="row wrap">
          <a href="/">← 首页</a>
          <a href="/chat">聊天</a>
          <h1>控制台</h1>
          <select
            value={pid}
            onChange={async (e) => {
              await apiPost(`/api/identities/${e.target.value}/activate`, {});
              await reloadConfig(e.target.value);
            }}
          >
            {cfgData.identities.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} {i.onboardingCompleted ? '' : '（未完成向导）'}
              </option>
            ))}
          </select>
        </div>
        <div className="devbar">
          <span>已偏离默认 {deviations.length} 项</span>
          <span>·</span>
          <button onClick={() => void reset()} disabled={deviations.length === 0}>
            让她自己长回去
          </button>
          <span className="muted small">v{cfgData.version}</span>
        </div>
        <div className="mode-row">
          <span className="muted small">暴露层：</span>
          {(['basic', 'advanced', 'expert'] as const).map((m) => (
            <button key={m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>
              {m === 'basic' ? '基础' : m === 'advanced' ? '高级' : '专家（JSON）'}
            </button>
          ))}
          {msg && <span className="muted small">{msg}</span>}
        </div>
      </header>

      {mode === 'basic' ? (
        <BasicPersonality {...commonProps} tab="人格" />
      ) : (
        <>
          <nav className="tabs">
            {TABS.map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </nav>
          {error && <div className="error">{error}</div>}
          {renderTab()}
          {mode === 'expert' && (
            <section className="panel json-editor">
              <h2>专家层：全部配置 JSON</h2>
              <p className="muted small">直接修改 JSON 并应用；按字段比较默认值，仍然逐项计入偏离度。</p>
              <textarea
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
                rows={18}
                spellCheck={false}
              />
              <button
                onClick={async () => {
                  try {
                    const parsed = JSON.parse(jsonText);
                    await patch(parsed, '专家 JSON 修改');
                    setMsg('已应用 JSON');
                  } catch (e) {
                    setError(`JSON 无效：${(e as Error).message}`);
                  }
                }}
              >
                应用 JSON
              </button>
            </section>
          )}
        </>
      )}
      <div className="muted small">
        提示：每个字段旁的 ?
        显示默认值来源；小圆点表示被手动覆盖。修改即时生效；模型/提示词类修改会刷新运行时。
      </div>
    </div>
  );
}
