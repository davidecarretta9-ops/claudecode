'use client';

import { useState } from 'react';
import type { ChatSummary, User } from '@/lib/types';
import { AuthScreen } from './AuthScreen';
import { Onboarding } from './Onboarding';
import { Workspace } from './Workspace';

/** Decide quale schermata mostrare: accesso, primo collegamento oppure area di lavoro. */
export function App({ initialUser, initialChats }: { initialUser: User | null; initialChats: ChatSummary[] }) {
  const [user, setUser] = useState(initialUser);

  // Dopo l'accesso si ricarica la pagina: il server prepara già la cronologia dell'utente.
  if (!user) return <AuthScreen onDone={() => window.location.reload()} />;
  if (!user.onboarded) return <Onboarding user={user} onUser={setUser} />;
  return <Workspace user={user} onUser={setUser} initialChats={initialChats} />;
}
