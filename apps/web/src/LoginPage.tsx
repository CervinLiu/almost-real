import { useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';

export default function LoginPage() {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void apiGet<{ authenticated: boolean }>('/api/auth/me')
      .then((r) => {
        if (r.authenticated) window.location.href = '/';
      })
      .catch(() => undefined);
  }, []);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await apiPost('/api/auth/login', { name, password, setupToken: setupToken || undefined });
      window.location.href = '/';
    } catch {
      setError('姓名或密码不对。');
      setBusy(false);
    }
  };
  return (
    <div className="login-page">
      <h1>Almost Real</h1>
      <p className="muted">a most real</p>
      <label>姓名</label>
      <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      <label>密码</label>
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      <label>首次初始化口令（仅远程首登需要，见服务器日志）</label>
      <input
        value={setupToken}
        onChange={(e) => setSetupToken(e.target.value)}
        placeholder="本机直连可留空"
      />
      <button className="primary" disabled={busy || !name.trim() || !password} onClick={() => void submit()}>
        {busy ? '…' : '进入'}
      </button>
      {error && <div className="error">{error}</div>}
      <p className="login-note">
        她不是人。别把她当成真实的人。 · <a href="/about">关于</a>
      </p>
    </div>
  );
}
