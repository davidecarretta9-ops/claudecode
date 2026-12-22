import { assertCode } from '@/server/code-access';
import { getUser } from '@/server/db';
import { isRepo, listBranches, listRepos } from '@/server/github';
import { authed, HttpError } from '@/server/http';
import { loadKey } from '@/server/keys';

/** I repository dell'utente, oppure i rami di quello indicato in `rami`. */
export const GET = authed(async (req, userId) => {
  assertCode(req, userId);
  const repo = new URL(req.url).searchParams.get('rami');
  const token = loadKey(userId, 'github');
  if (!token) {
    // In demo si prova anche senza collegare nulla.
    if (!getUser(userId)?.demo) throw new HttpError(409, 'Collega GitHub dalle impostazioni.');
    return Response.json(repo ? { branches: ['main'] } : { repos: [{ name: 'esempio/sito-demo', base: 'main' }] });
  }
  if (!repo) return Response.json({ repos: await listRepos(token) });
  if (!isRepo(repo)) throw new HttpError(400, 'Repository non valido.');
  return Response.json({ branches: await listBranches(token, repo) });
});
