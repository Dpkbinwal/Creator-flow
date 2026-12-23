'use client';
// Live status (docs/09 §3). Events are hints: on any event or reconnect we refetch the
// authoritative run from GET /runs/:id, so a missed event can never leave the UI wrong.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

let socket: Socket | null = null;

function getSocket() {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_WS_URL ?? `${window.location.protocol}//${window.location.hostname}:4000`;
    socket = io(url, { path: '/ws', transports: ['websocket'], withCredentials: true });
  }
  return socket;
}


/**
 * Every server event the app listens to. `approval.updated` reaches the workspace room (client decisions, comments, links);
 * `post.updated` { postId, status } and `account.updated` { accountId, status } do too (Phase 7 publishing), and
 * `analytics.updated` { day, posts } after each metrics pull (Phase 8 analytics), and `alert.raised`
 * { alertId, kind, severity, title } when an operational alert opens or repeats (Phase 9 ops), and `billing.updated`
 * after any subscription, plan, card or invoice change (Phase 9 billing), and `ai.changed` after an admin changes AI
 * keys, routes, presets or budgets (docs/35 G42).
 */
export const LIVE_EVENTS = ['run.status', 'step.status', 'task.status', 'step.event', 'approval.updated', 'post.updated', 'account.updated', 'analytics.updated', 'alert.raised', 'billing.updated', 'ai.changed'] as const;
export type LiveEvent = (typeof LIVE_EVENTS)[number];

/**
 * Subscribes to a room and invalidates the given query keys when anything arrives. Pass `only` to react to a
 * subset of events (the sidebar's approval count does not need to refetch on every step event).
 */
export function useLive(room: string | null, keys: unknown[][], only?: readonly LiveEvent[]) {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const keysJson = JSON.stringify(keys);
  const eventsJson = JSON.stringify(only ?? LIVE_EVENTS);

  useEffect(() => {
    if (!room) return;
    const s = getSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        for (const k of JSON.parse(keysJson) as unknown[][]) qc.invalidateQueries({ queryKey: k });
      }, 120); // batch bursts of events into one refetch
    };
    const onConnect = () => {
      setConnected(true);
      if (room.startsWith('run:')) s.emit('join', { room });
      refresh(); // reconnect → refetch authoritative state
    };
    const onDisconnect = () => setConnected(false);
    s.on('connect', onConnect);
    s.on('disconnect', onDisconnect);
    const events = JSON.parse(eventsJson) as string[];
    events.forEach((e) => s.on(e, refresh));
    if (s.connected) onConnect();
    return () => {
      if (room.startsWith('run:')) s.emit('leave', { room });
      s.off('connect', onConnect);
      s.off('disconnect', onDisconnect);
      events.forEach((e) => s.off(e, refresh));
      if (timer) clearTimeout(timer);
    };
  }, [room, keysJson, eventsJson, qc]);

  return connected;
}

/**
 * Calls `handler` with each payload of one event (for UI that reacts to the event itself, such as a toast). The handler
 * may change between renders without re-subscribing. Data must still come from a refetch: the payload is only a hint.
 */
export function useLiveEvent<T>(event: LiveEvent, handler: (payload: T) => void, enabled = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const s = getSocket();
    const fn = (payload: T) => ref.current(payload);
    s.on(event, fn);
    return () => { s.off(event, fn); };
  }, [event, enabled]);
}

/**
 * docs/35 G42: AI models (keys, routes, presets, budgets) changed in this workspace: refetch them, so a page that is
 * open (the AI page, a run waiting for a provider or a budget) shows the fix at once instead of on the next focus.
 */
export const useAiLive = () => useLive('workspace', [['ai-providers'], ['ai-routes'], ['budgets'], ['usage']], ['ai.changed']);
