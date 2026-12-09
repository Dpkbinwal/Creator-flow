// Small building blocks in the web app's look (cards, buttons, text fields, badges).
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewProps } from 'react-native';
import { radius, space, type, usePalette } from '../lib/theme';

export function Card({ style, ...p }: ViewProps) {
  const c = usePalette();
  return <View {...p} style={[{ backgroundColor: c.surface, borderColor: c.line, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: space(4) }, style]} />;
}

export function Button({ label, onPress, busy, disabled, variant = 'primary' }: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; variant?: 'primary' | 'secondary' }) {
  const c = usePalette();
  const primary = variant === 'primary';
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ disabled: !!off, busy: !!busy }} disabled={off} onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 48, borderRadius: radius.ctl, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(4),
        backgroundColor: primary ? c.ink : c.surface, borderWidth: primary ? 0 : 1, borderColor: c.line2, opacity: off ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      {busy ? <ActivityIndicator color={primary ? c.inkFg : c.fg} /> : <Text style={{ color: primary ? c.inkFg : c.fg, fontSize: type.body, fontWeight: '600' }}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, error, ...p }: TextInputProps & { label: string; error?: string | null }) {
  const c = usePalette();
  return (
    <View style={{ gap: space(1.5) }}>
      <Text style={{ color: c.fg2, fontSize: type.small, fontWeight: '500' }}>{label}</Text>
      <TextInput
        placeholderTextColor={c.fg3} accessibilityLabel={label} {...p}
        style={{ minHeight: 48, borderRadius: radius.ctl, borderWidth: 1, borderColor: error ? c.bad : c.line2, backgroundColor: c.surface, color: c.fg, paddingHorizontal: space(3.5), fontSize: type.body }}
      />
    </View>
  );
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' }) {
  const c = usePalette();
  const map = { neutral: [c.surface2, c.fg2], ok: [c.okSoft, c.ok], warn: [c.warnSoft, c.warn], bad: [c.badSoft, c.bad], info: [c.infoSoft, c.info] } as const;
  const [bg, fg] = map[tone];
  return <Text style={{ alignSelf: 'flex-start', overflow: 'hidden', borderRadius: radius.pill, backgroundColor: bg, color: fg, fontSize: type.tiny, fontWeight: '600', paddingHorizontal: space(2), paddingVertical: 2 }}>{label}</Text>;
}
