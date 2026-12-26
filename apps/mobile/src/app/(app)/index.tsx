// Home (docs/35 M0): who and where you are, your credits, and the videos that need you. M1 adds making a video.
import type { CreditWalletView, VideoAttentionView, VideoBrief } from '@cf/shared';
import { useQuery } from '@tanstack/react-query';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Badge, Button, Card } from '../../components/ui';
import { useSession } from '../../lib/session';
import { space, type, usePalette } from '../../lib/theme';

export default function Home() {
  const c = usePalette();
  const { state, api, signOut } = useSession();
  const wallet = useQuery({ queryKey: ['wallet'], queryFn: () => api.request<CreditWalletView>('/credits/wallet') });
  const attention = useQuery({ queryKey: ['attention'], queryFn: () => api.request<VideoAttentionView>('/videos/attention') });
  if (state.status !== 'signedIn') return null;
  const p = state.profile;
  const needs: { v: VideoBrief; why: string; tone: 'bad' | 'warn' }[] = [
    ...(attention.data?.late ?? []).map((v) => ({ v, why: 'Missed its slot', tone: 'bad' as const })),
    ...(attention.data?.atRisk ?? []).map((v) => ({ v, why: 'Due soon, not approved', tone: 'warn' as const })),
  ];
  const refreshing = wallet.isRefetching || attention.isRefetching;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={['top']}>
      <ScrollView
        contentContainerStyle={{ padding: space(5), gap: space(4) }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void wallet.refetch(); void attention.refetch(); }} />}
      >
        <View style={{ gap: space(1) }}>
          <Text style={{ color: c.fg3, fontSize: type.small }}>{p.workspace?.name ?? 'No workspace'}</Text>
          <Text accessibilityRole="header" style={{ color: c.fg, fontSize: type.title, fontWeight: '700', letterSpacing: -0.4 }}>Hi {p.name.split(' ')[0]}</Text>
        </View>

        <Card style={{ gap: space(1) }}>
          <Text style={{ color: c.fg2, fontSize: type.small, fontWeight: '500' }}>Credits available</Text>
          <Text style={{ color: c.fg, fontSize: 28, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
            {wallet.data ? wallet.data.available.toLocaleString() : wallet.isError ? '—' : '…'}
          </Text>
          {wallet.data && <Text style={{ color: c.fg3, fontSize: type.tiny }}>{wallet.data.planId} plan · {wallet.data.held.toLocaleString()} set aside for running videos · top up on the web</Text>}
        </Card>

        <Card style={{ gap: space(3) }}>
          <Text accessibilityRole="header" style={{ color: c.fg, fontSize: type.h2, fontWeight: '600' }}>Needs you</Text>
          {attention.isLoading ? <Text style={{ color: c.fg3 }}>Loading…</Text>
            : attention.isError ? <Text style={{ color: c.bad }}>Could not load. Pull to retry.</Text>
            : needs.length === 0 ? <Text style={{ color: c.fg2 }}>Nothing waiting. Nice.</Text>
            : needs.map(({ v, why, tone }) => (
              <View key={v.id} style={{ gap: space(1), paddingVertical: space(1) }}>
                <Text style={{ color: c.fg, fontSize: type.body, fontWeight: '500' }} numberOfLines={1}>{v.title}</Text>
                <Text style={{ color: c.fg3, fontSize: type.tiny }} numberOfLines={1}>{v.clientName} · {v.projectTitle}</Text>
                <Badge label={why} tone={tone} />
              </View>
            ))}
        </Card>

        <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
      </ScrollView>
    </SafeAreaView>
  );
}
