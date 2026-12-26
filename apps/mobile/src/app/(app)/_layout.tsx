import { Stack } from 'expo-router';
import { usePalette } from '../../lib/theme';

export default function AppLayout() {
  const c = usePalette();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg } }} />;
}
