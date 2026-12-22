'use client';

import { useEffect, useState } from 'react';
import type { NoticeCode, Social } from '@/lib/social';
import type { BotSummary } from '@/lib/bots';
import type { CodeSessionSummary } from '@/lib/code';
import type { ChatSummary, User } from '@/lib/types';
import { AuthScreen } from './AuthScreen';
import { Onboarding } from './Onboarding';
import { Workspace } from './Workspace';

/** Decide quale schermata mostrare: accesso, primo collegamento oppure area di lavoro. */
export function App({
  initialUser,
  initialChats,
  initialBots,
  initialCode,
  codeBlocked,
  socials,
  notice,
}: {
  initialUser: User | null;
  initialChats: ChatSummary[];
  initialBots: BotSummary[];
  initialCode: CodeSessionSummary[];
  /** Perché la modalità Codice non è disponibile, oppure null. */
  codeBlocked: string | null;
  /** Accessi esterni configurati sul server. */
  socials: Record<Social, boolean>;
  /** Esito dell'ultimo accesso con Google o GitHub. */
  notice: NoticeCode | null;
}) {
  const [user, setUser] = useState(initialUser);

  useEffect(() => {
    // Il messaggio si mostra una volta: ricaricando la pagina non deve ricomparire.
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  // Dopo l'accesso si ricarica la pagina: il server prepara già la cronologia dell'utente.
  if (!user) return <AuthScreen socials={socials} notice={notice} onDone={() => window.location.reload()} />;
  if (!user.onboarded) return <Onboarding user={user} onUser={setUser} />;
  return (
    <Workspace
      user={user}
      onUser={setUser}
      initialChats={initialChats}
      initialBots={initialBots}
      initialCode={initialCode}
      codeBlocked={codeBlocked}
      socials={socials}
      notice={notice}
    />
  );
}
