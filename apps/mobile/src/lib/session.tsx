// Who is signed in: tokens in the device's secure store, the profile from the API, sign-in / sign-out.
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { createApi, type Api, type TokenStore, type Tokens } from './api';

const KEY = 'cf.tokens';
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';

/** GET /me, the parts the app uses. */
export interface Profile {
  id: string; email: string; name: string; role: 'owner' | 'admin' | 'editor' | null;
  workspace: { id: string; name: string; status: string } | null;
  workspaces: { id: string; name: string; role: string; plan: string | null }[];
}

const secureStore: TokenStore = {
  async get() {
    const v = await SecureStore.getItemAsync(KEY);
    try { return v ? (JSON.parse(v) as Tokens) : null; } catch { return null; }
  },
  async set(t) {
    if (t) await SecureStore.setItemAsync(KEY, JSON.stringify(t));
    else await SecureStore.deleteItemAsync(KEY);
  },
};

type State = { status: 'loading' } | { status: 'signedOut' } | { status: 'signedIn'; profile: Profile };
interface Session {
  state: State;
  api: Api;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}
const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const api = useMemo(() => createApi({ baseUrl: API_URL, store: secureStore, onSignedOut: () => setState({ status: 'signedOut' }) }), []);

  // On launch: tokens in the store → load the profile (a refresh happens on the way if the access token expired).
  useEffect(() => {
    let live = true;
    (async () => {
      if (!(await secureStore.get())) return live && setState({ status: 'signedOut' });
      try {
        const profile = await api.request<Profile>('/me');
        if (live) setState({ status: 'signedIn', profile });
      } catch {
        if (live) setState({ status: 'signedOut' });
      }
    })();
    return () => { live = false; };
  }, [api]);

  const signIn = useCallback(async (email: string, password: string) => {
    const v = await api.signIn<Profile>(email, password, `${Platform.OS === 'ios' ? 'iPhone' : 'Android'} app`);
    setState({ status: 'signedIn', profile: v.profile });
  }, [api]);
  const signOut = useCallback(async () => {
    await api.signOut();
    setState({ status: 'signedOut' });
  }, [api]);

  return <Ctx.Provider value={{ state, api, signIn, signOut }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}
