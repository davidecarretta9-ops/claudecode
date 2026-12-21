import { App } from '@/components/App';
import { getUser, listChats } from '@/server/db';
import { currentUserId } from '@/server/http';

export default async function Page() {
  const id = await currentUserId();
  const user = id ? getUser(id) : null;
  return <App initialUser={user} initialChats={id && user ? listChats(id) : []} />;
}
