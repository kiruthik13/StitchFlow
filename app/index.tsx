import React, { useState, useEffect, useRef } from 'react';
import { Redirect } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { consumePendingAuthDeepLinkRoute, useAuthStore } from '../src/store/authStore';
import { AnimatedBrandSplash } from '../src/design-system/components/splash/AnimatedBrandSplash';

export default function RootIndex() {
  const { isAuthenticated, isLoading } = useAuthStore();
  const [splashFinished, setSplashFinished] = useState(false);
  const [pendingDeepLinkRoute, setPendingDeepLinkRoute] = useState<string | null>(null);
  const hiddenNativeRef = useRef(false);

  useEffect(() => {
    // Hide the native splash screen as soon as AnimatedBrandSplash has mounted
    if (!hiddenNativeRef.current) {
      hiddenNativeRef.current = true;
      SplashScreen.hideAsync().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!isLoading) {
      const route = consumePendingAuthDeepLinkRoute();
      if (route) setPendingDeepLinkRoute(route);
    }
  }, [isLoading]);

  if (!splashFinished) {
    return (
      <AnimatedBrandSplash
        isReady={!isLoading}
        onAnimationComplete={() => setSplashFinished(true)}
      />
    );
  }

  if (pendingDeepLinkRoute) {
    return <Redirect href={pendingDeepLinkRoute as never} />;
  }

  if (isAuthenticated) {
    return <Redirect href="/(app)/(tabs)" />;
  }

  return <Redirect href="/(auth)/language-selection" />;
}
