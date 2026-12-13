import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TextField } from '@/components/TextField';
import { Button } from '@/components/Button';
import { useSession } from '@/lib/session';
import { messageOf } from '@/lib/format';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';

type Scheme = 'http' | 'https';

function cleanHost(value: string): string {
  return value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export default function ConnectScreen() {
  const router = useRouter();
  const { login, token } = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [scheme, setScheme] = useState<Scheme>('http');
  const [server, setServer] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleServerChange(value: string) {
    const schemeMatch = value.match(/^(https?):\/\//i);
    if (schemeMatch) setScheme(schemeMatch[1].toLowerCase() as Scheme);
    setServer(cleanHost(value));
  }

  if (token) return <Redirect href="/(app)/(tabs)" />;

  async function submit() {
    if (busy) return;
    const host = cleanHost(server);
    if (!host) {
      setError('填一下服务器地址');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(scheme + '://' + host, username, password);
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

          <View style={styles.fieldHeader}>
            <Text style={styles.fieldLabel}>服务器地址</Text>
            <View style={styles.schemeTags}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: scheme === 'http' }}
                onPress={() => setScheme('http')}
                style={[styles.schemeTag, scheme === 'http' && styles.schemeTagOn]}
              >
                <Text style={[styles.schemeTagText, scheme === 'http' && styles.schemeTagTextOn]}>
                  http://
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: scheme === 'https' }}
                onPress={() => setScheme('https')}
                style={[styles.schemeTag, scheme === 'https' && styles.schemeTagOn]}
              >
                <Text style={[styles.schemeTagText, scheme === 'https' && styles.schemeTagTextOn]}>
                  https://
                </Text>
              </Pressable>
            </View>
          </View>
          <TextInput
            value={server}
            onChangeText={handleServerChange}
            placeholder="服务器地址:端口"
            placeholderTextColor={colors.muted}
            selectionColor={colors.primary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="next"
            style={styles.serverInput}
          />

          <TextField
            label="用户名"
            value={username}
            onChangeText={setUsername}
            placeholder="请输入用户名"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="username"
            returnKeyType="next"
          />
          <TextField
            label="密码"
            value={password}
            onChangeText={setPassword}
            placeholder="请输入密码"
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
    fieldHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
    },
    fieldLabel: { color: colors.muted, fontSize: 12, lineHeight: 16 },
    schemeTags: {
      flexDirection: 'row',
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: 'hidden',
      backgroundColor: colors.card,
    },
    schemeTag: {
      height: 26,
      paddingHorizontal: 11,
      alignItems: 'center',
      justifyContent: 'center',
    },
    schemeTagOn: { backgroundColor: colors.secondary },
    schemeTagText: { color: colors.muted, fontSize: 12, fontWeight: '500' },
    schemeTagTextOn: { color: colors.fg, fontWeight: '600' },
    serverInput: {
      height: 48,
      borderRadius: radius.lg,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 14,
      color: colors.fg,
      fontSize: 16,
    },
    error: { color: colors.danger, fontSize: 12, lineHeight: 17, marginTop: 12 },
    login: { marginTop: 26 },
    spinner: { marginTop: 12 },
    hint: { color: colors.lyric, fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 18 },
  });
