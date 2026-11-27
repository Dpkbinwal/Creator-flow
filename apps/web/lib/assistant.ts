// Data layer for "Ask CreatorFlow" (Phase F5): the in-app assistant panel, its "Ask why" entry points and support requests.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssistantAction, AssistantContext, AssistantConversationView, AssistantReply, AssistantStatus, SupportTicketView } from '@cf/shared';
import { api } from './api';

export const ak = {
  status: ['assistant', 'status'] as const,
  tickets: ['assistant', 'tickets'] as const,
  conversation: (id: string) => ['assistant', 'conversation', id] as const,
};

/** Open the panel from anywhere, optionally about a specific problem and with a question ready to send. */
export interface OpenAssistant { context?: AssistantContext; question?: string }
export function openAssistant(detail: OpenAssistant = {}) {
  window.dispatchEvent(new CustomEvent<OpenAssistant>('cf:assistant', { detail }));
}

export const useAssistantStatus = (enabled: boolean) =>
  useQuery({ queryKey: ak.status, queryFn: async () => (await api<AssistantStatus>('/assistant/status')).data, enabled, staleTime: 30_000 });

export const useMyTickets = (enabled: boolean) =>
  useQuery({ queryKey: ak.tickets, queryFn: async () => (await api<SupportTicketView[]>('/assistant/tickets')).data, enabled });

export const fetchConversation = async (id: string) => (await api<AssistantConversationView>(`/assistant/conversations/${id}`)).data;

export function useAsk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { message: string; conversationId?: string; context?: AssistantContext }) => (await api<AssistantReply>('/assistant/ask', { method: 'POST', body })).data,
    onSettled: () => qc.invalidateQueries({ queryKey: ak.status }),
  });
}

export function useCreateTicket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { conversationId: string; subject: string; note?: string }) => (await api<SupportTicketView>('/assistant/tickets', { method: 'POST', body })).data,
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ak.tickets }); void qc.invalidateQueries({ queryKey: ak.status }); },
  });
}

/**
 * Runs a confirmed action through the normal API (the same endpoints and permission checks as the regular buttons).
 * Returns a short confirmation, or a URL to go to (payment page).
 */
export async function runAction(a: AssistantAction): Promise<{ done: string } | { goTo: string }> {
  switch (a.kind) {
    case 'retry_step':
      await api(`/runs/${a.runId}/steps/${a.node}/commands`, { method: 'POST', body: { command: 'retry', ...(a.sceneNo ? { sceneNo: a.sceneNo } : {}) } });
      return { done: a.sceneNo ? `Scene ${a.sceneNo} is retrying.` : 'The step is retrying.' };
    case 'resume_run':
      await api(`/runs/${a.runId}/commands`, { method: 'POST', body: { command: 'resume' } });
      return { done: 'The run is running again.' };
    case 'pay_invoice': {
      const r = await api<{ url: string }>('/billing/checkout', { method: 'POST', body: { mode: 'card' } });
      return { goTo: r.data.url };
    }
    case 'open':
      return { goTo: a.href };
    case 'support_ticket':
      throw new Error('Support tickets are sent from their own form.');
  }
}
