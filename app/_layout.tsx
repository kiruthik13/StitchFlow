import '../src/i18n';
import React, { useEffect, useRef } from 'react';
import { useFactoryUpdates } from '../src/services/api/useFactoryUpdates';
import { useNotificationUpdates } from '../src/services/api/useNotificationUpdates';
import { ForegroundNotificationBanner } from '../src/design-system/components/notifications/ForegroundNotificationBanner';
import { ActionFeedbackHost } from '../src/design-system/components/ActionFeedbackHost';
import { AppState, Platform } from 'react-native';
import * as Linking from 'expo-linking';
import { Stack, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useThemeStore } from '../src/store/themeStore';
import {
  setPendingAuthDeepLinkRoute,
  setPendingRecoveryDeepLink,
  useAuthStore,
} from '../src/store/authStore';
import { getAuthRouteForDeepLink, parseAuthDeepLink } from '../src/services/auth/deepLinkHandler';
import { useLanguageStore } from '../src/store/languageStore';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { focusManager, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';

// Prevent native splash screen from auto-hiding until AnimatedBrandSplash takes over
SplashScreen.preventAutoHideAsync().catch(() => {});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 5,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
  },
});

function FactoryUpdates() {
  const userId = useAuthStore((s) => s.user?.id);
  const client = useQueryClient();
  const prevUserId = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (prevUserId.current && prevUserId.current !== userId) {
      client.clear();
    }
    prevUserId.current = userId;
  }, [userId, client]);

  useFactoryUpdates();
  useNotificationUpdates();
  return null;
}

export default function RootLayout() {
  const initializeTheme = useThemeStore((s) => s.initialize);
  const mode = useThemeStore((s) => s.mode);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const initializeLang = useLanguageStore((s) => s.initialize);
  const router = useRouter();

  useEffect(() => {
    let active = true;
    const hideNativeSplash = () => {
      if (!active) return;
      SplashScreen.hideAsync().catch(() => {});
    };
    const captureColdStartLink = async () => {
      try {
        const initialUrl = await Linking.getInitialURL();
        if (!initialUrl) return;
        const parsed = parseAuthDeepLink(initialUrl);
        const targetRoute = getAuthRouteForDeepLink(parsed);
        if (targetRoute) {
          if (parsed.kind === 'password_setup' || (parsed.kind === 'token_hash' && (parsed.otpType === 'invite' || parsed.otpType === 'recovery'))) {
            setPendingRecoveryDeepLink(initialUrl);
          }
          setPendingAuthDeepLinkRoute(targetRoute);
        }
      } catch {
        // Ignore malformed initial URL
      }
    };
    // Safety fallback so deep links bypassing app/index.tsx never remain stuck on the native splash logo
    const fallbackTimer = setTimeout(hideNativeSplash, 2500);
    void Promise.all([initializeTheme(), initializeAuth(), initializeLang(), captureColdStartLink()]).finally(() => {
      clearTimeout(fallbackTimer);
      hideNativeSplash();
    });
    return () => {
      active = false;
      clearTimeout(fallbackTimer);
    };
  }, [initializeTheme, initializeAuth, initializeLang]);

  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => {
      const parsed = parseAuthDeepLink(url);
      const targetRoute = getAuthRouteForDeepLink(parsed);
      if (!targetRoute) return;
      if (parsed.kind === 'password_setup' || (parsed.kind === 'token_hash' && (parsed.otpType === 'invite' || parsed.otpType === 'recovery'))) {
        setPendingRecoveryDeepLink(url);
      }
      router.replace(targetRoute as never);
    });
    return () => sub.remove();
  }, [router]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    focusManager.setFocused(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (state) => {
      focusManager.setFocused(state === 'active');
    });
    return () => {
      subscription.remove();
      focusManager.setFocused(undefined);
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <FactoryUpdates />
          <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="(app)" />
          </Stack>
          <ForegroundNotificationBanner />
          <ActionFeedbackHost />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
