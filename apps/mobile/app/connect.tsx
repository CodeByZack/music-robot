import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TextField } from '@/components/TextField';
import { Button } from '@/components/Button';
import { useSession } from '@/lib/session';
import { messageOf } from '@/lib/format';
import { DEFAULT_SERVER_URL } from '@/config';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function ConnectScreen() {
  const router = useRouter();
  const { login, token, serverUrl } = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [server, setServer] = useState(serverUrl ?? DEFAULT_SERVER_URL ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (token) return <Redirect href="/(app)/(tabs)" />;

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await login(server, username, password);
      router.replace('/(app)/(tabs)');
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Image source={require('../assets/icon.png')} style={styles.logo} />
          <Text style={styles.title}>music-robot</Text>
          <Text style={styles.sub}>连接你的音乐库</Text>

          <TextField
            label="服务器地址"
            value={server}
            onChangeText={setServer}
            placeholder="192.168.1.10:8080"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="next"
          />
          <TextField
            label="用户名"
            value={username}
            onChangeText={setUsername}
            placeholder="admin"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            returnKeyType="next"
          />
          <TextField
            label="密码"
            value={password}
            onChangeText={setPassword}
            placeholder="••••••••"
            secureTextEntry
            textContentType="password"
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Button label="登录" onPress={submit} disabled={busy} style={styles.login} />
          {busy ? <ActivityIndicator color={colors.muted} style={styles.spinner} /> : null}

          <Text style={styles.hint}>首次使用？请先在电脑上创建管理员账号</Text>
          <Text style={[styles.hint, { marginTop: 2 }]}>音乐库由服务端管理，手机端只负责听</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    fill: { flex: 1 },
    content: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 24, paddingBottom: 64 },
    logo: { width: 92, height: 92, borderRadius: 24, marginBottom: 22 },
    title: { color: colors.fg, fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.6 },
    sub: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 5, marginBottom: 22 },
    error: { color: colors.danger, fontSize: 12, lineHeight: 17, marginTop: 12 },
    login: { marginTop: 26 },
    spinner: { marginTop: 12 },
    hint: { color: colors.lyric, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 18 },
  });
