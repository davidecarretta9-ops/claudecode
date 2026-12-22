import type { CloudKey } from '@/lib/cloud';
import { cloudLinks, parseClaudeTask } from '@/server/cloud-agents';
import { assertCode } from '@/server/code-access';
import { deleteKeyRow } from '@/server/db';
import { checkToken, GithubError } from '@/server/github';
import { authed, body, HttpError } from '@/server/http';
import { storeKey } from '@/server/keys';

type Params = { what: string };

function which(p: Params): CloudKey {
  if (p.what !== 'github' && p.what !== 'claude-cloud') throw new HttpError(404, 'Collegamento sconosciuto.');
  return p.what;
}

/** Controlla e salva, cifrato, un collegamento. */
export const PUT = authed<Params>(async (req, userId, params) => {
  assertCode(req, userId);
  const what = which(params);
  const value = String((await body(req)).value ?? '').trim().slice(0, 5000);
  if (what === 'github') {
    if (!/^(github_pat_|gh[a-z]_)\w{16,}$/.test(value)) throw new HttpError(400, 'Un token di GitHub inizia con “github_pat_”. Controlla di averlo copiato tutto.');
    await checkToken(value).catch((e: unknown) => {
      throw e instanceof GithubError && e.github === 401 ? new HttpError(422, 'Token non valido: GitHub l’ha rifiutato.') : e;
    });
    storeKey(userId, what, value);
  } else {
    // Non si può provare senza avviare un lavoro: qui si controlla solo che ci sia tutto.
    const task = parseClaudeTask(value);
    storeKey(userId, what, `${task.id} ${task.token}`);
  }
  return Response.json({ links: await cloudLinks(userId) });
});

export const DELETE = authed<Params>(async (req, userId, params) => {
  assertCode(req, userId);
  deleteKeyRow(userId, which(params));
  return Response.json({ links: await cloudLinks(userId) });
});
