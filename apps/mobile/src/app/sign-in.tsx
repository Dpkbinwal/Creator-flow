import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Field } from '../components/ui';
import { ApiError } from '../lib/api';
import { API_URL, useSession } from '../lib/session';
import { space, type, usePalette } from '../lib/theme';

export default function SignIn() {
  const c = usePalette();
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (!email.trim() || !password) return setError('Enter your email and password.');
    setBusy(true);
    try {
      await signIn(email.trim(), password);
    } catch (e) {
      setError(e instanceof ApiError ? (e.status === 401 ? 'That email and password do not match.' : e.message) : `Could not reach CreatorFlow at ${API_URL}.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: space(5), gap: space(6) }} keyboardShouldPersistTaps="handled">
          <View style={{ gap: space(2) }}>
            <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: c.ink, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: c.inkFg, fontSize: 22, fontWeight: '800' }}>C</Text>
            </View>
            <Text accessibilityRole="header" style={{ color: c.fg, fontSize: type.title, fontWeight: '700', letterSpacing: -0.4 }}>Sign in to CreatorFlow</Text>
            <Text style={{ color: c.fg2, fontSize: type.body }}>Make, review and post your videos from your phone.</Text>
          </View>
          <Card style={{ gap: space(4) }}>
            <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" returnKeyType="next" />
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={submit} error={error} />
            {error && <Text accessibilityRole="alert" style={{ color: c.bad, fontSize: type.small }}>{error}</Text>}
            <Button label="Sign in" onPress={submit} busy={busy} />
          </Card>
          <Text style={{ color: c.fg3, fontSize: type.tiny, textAlign: 'center' }}>New here? Create your workspace on the web first.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
