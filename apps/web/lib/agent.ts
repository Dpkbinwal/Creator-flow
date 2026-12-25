// Data layer for Create chat (docs/38 §3.1): prompt → plan → Make it → live progress → edit by chat → versions.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentConversationSummary, AgentConversationView } from '@cf/shared';
import { api } from './api';

export const agentKeys = {
  list: ['agent', 'conversations'] as const,
  one: (id: string) => ['agent', 'conversation', id] as const,
};

export const useAgentConversations = () =>
  useQuery({ queryKey: agentKeys.list, queryFn: async () => (await api<{ items: AgentConversationSummary[] }>('/agent/conversations')).data.items });

/**
 * One conversation. Background work (plan, reply, change) is polled until it finishes; the run's progress also
 * refreshes from its live events (see the page), with a slow poll as a safety net.
 */
export function useAgentConversation(id: string) {
  return useQuery({
    queryKey: agentKeys.one(id),
    queryFn: async () => (await api<AgentConversationView>(`/agent/conversations/${id}`)).data,
    refetchInterval: (q) => {
      const c = q.state.data;
      if (!c) return false;
      if (c.pending || c.phase === 'planning') return 1200;
      if (c.phase === 'making') return 4000;
      return false;
    },
  });
}

function useConversationMutation<A>(fn: (a: A) => Promise<AgentConversationView>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (c) => {
      qc.setQueryData(agentKeys.one(c.id), c);
      void qc.invalidateQueries({ queryKey: agentKeys.list });
    },
  });
}

export const useStartConversation = () =>
  useConversationMutation(async (body: { prompt: string; projectId?: string }) => (await api<AgentConversationView>('/agent/conversations', { method: 'POST', body })).data);

export const useMakeIt = (id: string) =>
  useConversationMutation(async () => (await api<AgentConversationView>(`/agent/conversations/${id}/make`, { method: 'POST' })).data);

export const useSendMessage = (id: string) =>
  useConversationMutation(async (text: string) => (await api<AgentConversationView>(`/agent/conversations/${id}/messages`, { method: 'POST', body: { text } })).data);

export const useConfirmChange = (id: string) =>
  useConversationMutation(async (messageId: string) => (await api<AgentConversationView>(`/agent/conversations/${id}/messages/${messageId}/confirm`, { method: 'POST' })).data);

export const useCancelChange = (id: string) =>
  useConversationMutation(async (messageId: string) => (await api<AgentConversationView>(`/agent/conversations/${id}/messages/${messageId}/cancel`, { method: 'POST' })).data);

/** Example prompts for an empty chat. */
export const EXAMPLE_PROMPTS = [
  'A 30-second reel on 3 AI tools every café should use. Claymation look, friendly English voice, for Instagram.',
  'A 20-second YouTube Short: why cold brew tastes smoother, photo-real look, British male voice.',
  'A 45-second explainer of our new loyalty card, flat illustration, upbeat female voice, for Instagram and Facebook.',
];

/** Suggested edits once a cut is ready (the chips under the chat). */
export const EDIT_CHIPS = ['Make the intro shorter', 'Make scene 3 brighter', 'Switch to a Hindi voice', 'Put our logo on the end card'];

export const credits = (n: number) => `${n} credit${n === 1 ? '' : 's'}`;
export const fmtSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
