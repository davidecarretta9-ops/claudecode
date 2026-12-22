'use client';

import { useEffect, useState } from 'react';
import { api, errorText, type Repo } from '@/lib/api';
import { missingLinks } from '@/lib/cloud';
import type { CodeConfig } from '@/lib/code';
import type { Provider, User } from '@/lib/types';
import { useCloudLinks } from './CloudLinks';
import { Group } from './form';
import { Button, ErrorText } from './ui';

/** Su quale progetto GitHub si lavora, e da quale ramo si parte. */
export function CloudPlace({
  value: c,
  onChange,
  team,
  user,
  envs,
  onSettings,
}: {
  value: CodeConfig;
  onChange: (patch: Partial<CodeConfig>) => void;
  team: Provider[];
  user: User;
  /** Ambienti di Codex già usati, per repository. */
  envs: Record<string, string>;
  onSettings: () => void;
}) {
  const { links, error: linkError } = useCloudLinks();
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [branches, setBranches] = useState<{ repo: string; names: string[] } | null>(null);
  const [error, setError] = useState('');
  const missing = links && !user.demo ? missingLinks(links, team) : [];
  const github = links?.github?.updatedAt;
  const ready = !!github || user.demo;

  useEffect(() => {
    if (!ready) return;
    setError('');
    api.repos().then(
      (r) => setRepos(r.repos),
      (e) => setError(errorText(e)),
    );
  }, [ready, github]);

  const repo = c.folder;
  useEffect(() => {
    if (!ready || !repo) return;
    let current = true;
    api.branches(repo).then(
      (r) => current && setBranches({ repo, names: r.branches }),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [ready, repo, github]);

  const cloud = c.cloud!;
  const setCloud = (patch: Partial<typeof cloud>) => onChange({ cloud: { ...cloud, ...patch } });
  const list = repos && repo && !repos.some((r) => r.name === repo) ? [{ name: repo, base: cloud.base }, ...repos] : (repos ?? []);
  const names = new Set([cloud.base, ...(branches?.repo === repo ? branches.names : [])].filter(Boolean));

  return (
    <Group title="Progetto su GitHub">
      {missing.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-2xl bg-fill-strong py-3 pr-3 pl-4 text-[15px]">
          <span className="min-w-48 flex-1">Per lavorare nel cloud collega {missing.join(' e ')}.</span>
          <Button onClick={onSettings}>Apri impostazioni</Button>
        </div>
      )}
      {ready && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5">
            <span className="block text-sm text-muted">Repository</span>
            <select
              value={repo}
              disabled={!repos}
              onChange={(e) => {
                const next = list.find((r) => r.name === e.target.value);
                if (next) onChange({ folder: next.name, cloud: { base: next.base, env: envs[next.name] } });
              }}
              className="field"
            >
              <option value="" disabled>
                {repos ? (list.length ? 'Scegli un repository' : 'Nessun repository') : 'Caricamento…'}
              </option>
              {list.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 space-y-1.5">
            <span className="block text-sm text-muted">Ramo da cui partire</span>
            <select value={cloud.base} disabled={!repo} onChange={(e) => setCloud({ base: e.target.value })} className="field">
              {!repo && <option value="">Prima il repository</option>}
              {[...names].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {team.includes('openai') && (
            <label className="block space-y-1.5 sm:col-span-2">
              <span className="block text-sm text-muted">Codice dell’ambiente di Codex (facoltativo)</span>
              <input
                value={cloud.env ?? ''}
                onChange={(e) => setCloud({ env: e.target.value || undefined })}
                autoComplete="off"
                spellCheck={false}
                className="field font-mono text-[15px]"
              />
              <span className="block text-sm text-muted">
                Indica l’ambiente che hai creato su chatgpt.com/codex per questo repository. Se lo lasci vuoto, sceglie Codex.
              </span>
            </label>
          )}
        </div>
      )}
      <ErrorText>{error || linkError?.message}</ErrorText>
    </Group>
  );
}
