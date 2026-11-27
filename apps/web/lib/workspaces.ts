'use client';
// Multi-workspace helpers (ADR-010): switch the session to another workspace or create a new one.
import { useMutation } from '@tanstack/react-query';
import { api, setCsrf, type Me } from './api';

/**
 * Every cached query, open socket room and remembered project belongs to the old workspace, so after the server has
 * re-pointed the session we reload the app on the dashboard: a clean slate, the same as signing in.
 */
function enterWorkspace(me: Me) {
  setCsrf(me.csrfToken);
  try { localStorage.removeItem('cf:lastProject'); } catch { /* private mode */ }
  window.location.assign('/');
}

export function useSwitchWorkspace() {
  return useMutation({
    mutationFn: async (workspaceId: string) => (await api<Me>('/auth/switch-workspace', { method: 'POST', body: { workspaceId } })).data,
    onSuccess: enterWorkspace,
  });
}

export function useCreateWorkspace() {
  return useMutation({
    mutationFn: async (name: string) => (await api<Me>('/workspaces', { method: 'POST', body: { name } })).data,
    onSuccess: enterWorkspace,
  });
}
