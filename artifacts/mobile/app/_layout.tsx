import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { StaffScreenGate } from "@/components/StaffScreenGate";
import { AgencyProvider } from "@/context/AgencyContext";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { CrimeReportProvider } from "@/context/CrimeReportContext";
import { IncidentProvider } from "@/context/IncidentContext";
import { InspectionProvider } from "@/context/InspectionContext";
import { PatrolProvider } from "@/context/PatrolContext";
import { ReferralProvider } from "@/context/ReferralContext";
import { ThemeProvider } from "@/context/ThemeContext";
import { TheftReportProvider } from "@/context/TheftReportContext";
import { addNotificationRouting } from "@/services/pushNotificationService";
import { initSentry } from "@/services/sentry";

// Error tracking — no-op without EXPO_PUBLIC_SENTRY_DSN or in Expo Go.
initSentry();

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

// The app is designed for a phone. In a desktop browser it stays a centred,
// phone-width column instead of stretching across the whole window.
const WEB_COLUMN = { flex: 1, width: "100%", maxWidth: 520, alignSelf: "center" } as const;

function RootLayoutNav() {
  const router = useRouter();
  const { user, isLoading, sessionEnded } = useAuth();

  // The server ended the session: say so, from whatever screen was open.
  useEffect(() => {
    if (sessionEnded && !user) router.replace("/logout");
  }, [sessionEnded, user, router]);

  // Route notification taps (foreground, background, and cold start) to the
  // screen carried in the push payload.
  useEffect(() => {
    return addNotificationRouting((route) => {
      try {
        router.push(route as Parameters<typeof router.push>[0]);
      } catch {
        router.push("/notifications");
      }
    });
  }, [router]);

  return (
    <Stack
      screenOptions={{ headerShown: false }}
      // One check for every staff screen below: is it this user's agency's?
      screenLayout={({ route, children }) => <StaffScreenGate screen={route.name}>{children}</StaffScreenGate>}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="login" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="(police)" options={{ headerShown: false }} />
      <Stack.Screen name="(vio)" options={{ headerShown: false }} />
      <Stack.Screen name="(civil-defence)" options={{ headerShown: false }} />
      <Stack.Screen name="(admin)" options={{ headerShown: false }} />
      <Stack.Screen name="agency-workspace" options={{ headerShown: false }} />
      <Stack.Screen name="agency-customize" options={{ headerShown: false }} />
      <Stack.Screen name="forgot-pin" options={{ headerShown: false }} />
      <Stack.Screen name="otp-verify" options={{ headerShown: false }} />
      <Stack.Screen name="reset-pin" options={{ headerShown: false }} />
      <Stack.Screen name="logout" options={{ headerShown: false }} />
      <Stack.Screen
        name="report-theft"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="report-incident"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen name="track-report" options={{ headerShown: false }} />
      <Stack.Screen name="notifications" options={{ headerShown: false }} />
      <Stack.Screen name="theft-alerts" options={{ headerShown: false }} />
      <Stack.Screen name="emergency" options={{ headerShown: false }} />
      <Stack.Screen name="unauthorized" options={{ headerShown: false }} />
      <Stack.Screen name="training/index" options={{ headerShown: false }} />
      <Stack.Screen name="training/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="certificate/[id]" options={{ headerShown: false }} />
      {/* Staff screens. A signed-out visitor who opens one of these addresses
          is sent to the home screen, so records kept on the device stay
          unseen. Open while the saved session is still being read, so a
          signed-in user who refreshes the page keeps their place; until
          then StaffScreenGate draws nothing, and afterwards it turns away
          staff of another agency. */}
      <Stack.Protected guard={isLoading || !!user}>
        <Stack.Screen
          name="report"
          options={{ headerShown: false, presentation: "modal" }}
        />
        <Stack.Screen name="case/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="analytics" options={{ headerShown: false }} />
        <Stack.Screen name="users" options={{ headerShown: false }} />
        <Stack.Screen name="user-form" options={{ headerShown: false }} />
        <Stack.Screen name="vehicle-lookup" options={{ headerShown: false }} />
        <Stack.Screen name="patrol-log" options={{ headerShown: false }} />
        <Stack.Screen name="change-pin" options={{ headerShown: false }} />
        <Stack.Screen name="crime/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="citizen-report/[reference]" options={{ headerShown: false }} />
        <Stack.Screen name="inspection/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="referrals" options={{ headerShown: false }} />
        <Stack.Screen name="analytics-police" options={{ headerShown: false }} />
        <Stack.Screen name="analytics-vio" options={{ headerShown: false }} />
        <Stack.Screen name="security" options={{ headerShown: false }} />
        <Stack.Screen name="training-records" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  // The space beside the column in a desktop browser.
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.style.backgroundColor = "#0A1628";
    // Pop-ups are drawn outside the column, so they get the same width limit.
    const style = document.createElement("style");
    style.textContent = '[aria-modal="true"]{max-width:520px;margin-left:auto;margin-right:auto}';
    document.head.appendChild(style);
  }, []);

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <AgencyProvider>
              <AuthProvider>
                <IncidentProvider>
                  <TheftReportProvider>
                    <CrimeReportProvider>
                      <InspectionProvider>
                        <PatrolProvider>
                          <ReferralProvider>
                            <GestureHandlerRootView style={WEB_COLUMN}>
                              <KeyboardProvider>
                                <RootLayoutNav />
                              </KeyboardProvider>
                            </GestureHandlerRootView>
                          </ReferralProvider>
                        </PatrolProvider>
                      </InspectionProvider>
                    </CrimeReportProvider>
                  </TheftReportProvider>
                </IncidentProvider>
              </AuthProvider>
            </AgencyProvider>
          </QueryClientProvider>
        </ErrorBoundary>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
