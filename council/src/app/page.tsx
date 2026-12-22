import { App } from '@/components/App';
import { isNotice } from '@/lib/social';
import { summaries } from '@/server/bots';
import { getUser, listChats } from '@/server/db';
import { currentUserId } from '@/server/http';
import { enabledSocials } from '@/server/oauth';

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, unknown>> }) {
  const { accesso } = await searchParams;
  const id = await currentUserId();
  const user = id ? getUser(id) : null;
  return (
    <App
      initialUser={user}
      initialChats={id && user ? listChats(id) : []}
      initialBots={id && user ? summaries(id) : []}
      socials={enabledSocials()}
      notice={isNotice(accesso) ? accesso : null}
    />
  );
}
