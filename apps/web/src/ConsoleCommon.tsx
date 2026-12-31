import { useCallback, useEffect, useState, type ReactNode } from 'react';

export function getPath(obj: any, path: string): any {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function patchFromPath(path: string, value: any): any {
  const parts = path.split('.');
  const root: any = {};
  let cur = root;
  parts.forEach((p, i) => {
    if (i === parts.length - 1) cur[p] = value;
    else {
      cur[p] = {};
      cur = cur[p];
    }
  });
  return root;
}

export function isOverridden(deviations: string[], path: string): boolean {
  return deviations.some((p) => p === path || p.startsWith(`${path}.`) || path.startsWith(`${p}.`));
}

export function sourceFor(sources: Record<string, string>, path: string): string {
  if (sources[path]) return sources[path] as string;
  const keys = Object.keys(sources).filter((k) => path.startsWith(k) || k.startsWith(path));
  if (keys.length > 0) {
    const k = keys[0]!;
    return sources[k] as string;
  }
  return '来自：系统默认';
}

export function useFetch<T>(url: string | null): {
  data: T | null;
  reload: () => Promise<void>;
  error: string;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    if (!url) return;
    try {
      const res = await fetch(url);
      const body = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `${res.status}`);
      setData(body);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [url]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, reload, error };
}

export function CommitInput({
  value,
  onCommit,
  type = 'text',
  placeholder,
  multiline = false,
}: {
  value: any;
  onCommit: (v: any) => void;
  type?: string;
  placeholder?: string;
  multiline?: boolean;
}) {
  const [v, setV] = useState(String(value ?? ''));
  useEffect(() => setV(String(value ?? '')), [value]);
  const commit = () => {
    if (String(value ?? '') === v) return;
    if (type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return;
      onCommit(n);
    } else onCommit(v);
  };
  if (multiline) {
    return (
      <textarea
        className="cfg-input"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        placeholder={placeholder}
      />
    );
  }
  return (
    <input
      className="cfg-input"
      type={type}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
      placeholder={placeholder}
    />
  );
}

export function Slider({
  value,
  onCommit,
  min = 0,
  max = 1,
  step = 0.05,
}: {
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v !== value) onCommit(v);
  };
  return (
    <div className="slider-row">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={v}
        onChange={(e) => setV(Number(e.target.value))}
        onMouseUp={commit}
        onTouchEnd={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="slider-val">{v.toFixed(2)}</span>
    </div>
  );
}

export function FieldRow({
  label,
  path,
  deviations,
  sources,
  children,
}: {
  label: string;
  path: string;
  deviations: string[];
  sources: Record<string, string>;
  children: ReactNode;
}) {
  const src = sourceFor(sources, path);
  return (
    <div className="field-row">
      <div className="field-head">
        <span>
          {label}
          {isOverridden(deviations, path) && <span className="dev-dot" title="已手动覆盖" />}
        </span>
        <span className="source-help" title={src}>
          ?
        </span>
      </div>
      {children}
      <div className="source-line">{src}</div>
    </div>
  );
}

export function Sel({
  value,
  options,
  onCommit,
}: {
  value: any;
  options: { value: string; label: string }[];
  onCommit: (v: string) => void;
}) {
  return (
    <select className="cfg-input" value={String(value ?? '')} onChange={(e) => onCommit(e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function ConfigField({
  label,
  path,
  cfg,
  deviations,
  sources,
  patch,
  type = 'text',
  options,
  multiline,
}: {
  label: string;
  path: string;
  cfg: any;
  deviations: string[];
  sources: Record<string, string>;
  patch: (obj: any, summary?: string) => Promise<void>;
  type?: 'text' | 'number' | 'json';
  options?: { value: string; label: string }[];
  multiline?: boolean;
}) {
  const value = getPath(cfg, path);
  const commit = (v: any) => {
    if (type === 'json') {
      try {
        const parsed = JSON.parse(v);
        void patch(patchFromPath(path, parsed));
      } catch {
        // 无效 JSON 不提交
      }
    } else {
      void patch(patchFromPath(path, v));
    }
  };
  let control: ReactNode;
  if (options) control = <Sel value={value} options={options} onCommit={commit} />;
  else if (type === 'json')
    control = <CommitInput value={JSON.stringify(value ?? null)} onCommit={commit} multiline />;
  else
    control = (
      <CommitInput
        value={value}
        onCommit={commit}
        type={type === 'number' ? 'number' : 'text'}
        multiline={multiline}
      />
    );
  return (
    <FieldRow label={label} path={path} deviations={deviations} sources={sources}>
      {control}
    </FieldRow>
  );
}
