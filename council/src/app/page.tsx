import { App } from '@/components/App';
import { isNotice } from '@/lib/social';
import { headers } from 'next/headers';
import { summaries } from '@/server/bots';
import { codeSummaries } from '@/server/code';
import { codeBlocked } from '@/server/code-access';
import { getUser, listChats } from '@/server/db';
import { currentUserId } from '@/server/http';
import { enabledSocials } from '@/server/oauth';

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, unknown>> }) {
  const { accesso } = await searchParams;
  const id = await currentUserId();
  const user = id ? getUser(id) : null;
  const blocked = id && user ? codeBlocked(id, await headers()) : null;
  return (
    <App
      initialUser={user}
      initialChats={id && user ? listChats(id) : []}
      initialBots={id && user ? summaries(id) : []}
      initialCode={id && user && !blocked ? codeSummaries(id) : []}
      codeBlocked={blocked}
      socials={enabledSocials()}
      notice={isNotice(accesso) ? accesso : null}
    />
  );
}
