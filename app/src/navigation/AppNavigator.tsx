import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator, StyleSheet, Linking, Alert, AppState } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useAppStore } from '../store/useAppStore';
import { useConnectionStore } from '../store/useConnectionStore';
import { ConnectionManager } from '../services/ConnectionManager';
import { PermissionService } from '../services/PermissionService';
import { beginStartupAttempt, markStartupHealthy } from '../utils/startupRecovery';
import { CaregiverInvitationService, extractInviteTokenFromUrl } from '../services/CaregiverInvitationService';
import { supabase } from '../services/supabaseClient';
import { useDeviceStore } from '../store/useDeviceStore';
import { AnimatedBottomTabBar } from './AnimatedTabBar';
import { DashboardScreen } from '../screens/DashboardScreen';
import { DevicesScreen } from '../screens/DevicesScreen';
import { EventsScreen } from '../screens/EventsScreen';
import { ContactsScreen } from '../screens/ContactsScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { DemoScreen } from '../screens/DemoScreen';
import { DebugLogsScreen } from '../screens/DebugLogsScreen';
import { TroubleshootingScreen } from '../screens/TroubleshootingScreen';
import { AboutDeviceScreen } from '../screens/AboutDeviceScreen';
import { FirmwareUpdateScreen } from '../screens/FirmwareUpdateScreen';
import { SafetySetupScreen } from '../screens/SafetySetupScreen';
import { BathroomDesignerScreen } from '../screens/BathroomDesignerScreen';
import { SmartSenseWizardScreen } from '../screens/SmartSenseWizardScreen';
import { HardwareDiagnosticsScreen } from '../screens/HardwareDiagnosticsScreen';
import { EmergencyAlertSettingsScreen } from '../screens/EmergencyAlertSettingsScreen';
import { ReceivedInvitationsScreen } from '../screens/ReceivedInvitationsScreen';
import { useTrustedContactStore } from '../store/useTrustedContactStore';
import { colors } from '../utils/theme';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

const cleanHeaderOptions = {
  headerStyle: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerShadowVisible: false,
  headerTitleAlign: 'left' as const,
  headerTitleStyle: {
    color: colors.textPrimary,
    fontSize: 22,
    fontWeight: '700' as const,
    letterSpacing: -0.3,
  },
  headerTintColor: colors.primaryDark,
};

const MainTabs = () => {
  return (
    <Tab.Navigator
      tabBar={(props) => <AnimatedBottomTabBar {...props} />}
      screenOptions={cleanHeaderOptions}
    >
      <Tab.Screen
        name="Home"
        component={DashboardScreen}
        options={{
          headerShown: false,
          title: 'Home',
        }}
      />
      <Tab.Screen
        name="Devices"
        component={DevicesScreen}
        options={{
          title: 'Devices',
          headerTitle: 'Devices',
        }}
      />
      <Tab.Screen
        name="History"
        component={EventsScreen}
        options={{
          title: 'History',
          headerTitle: 'History',
        }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{
          title: 'Settings',
          headerTitle: 'Settings',
        }}
      />
    </Tab.Navigator>
  );
};

export const AppNavigator = () => {
  const {
    hasCompletedSafetyOnboarding,
    setHasCompletedSafetyOnboarding,
    initAppStore,
  } = useAppStore();

  const [isInitializing, setIsInitializing] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const checkInitialState = async () => {
      try {
        const recoveryDecision = await beginStartupAttempt();
        await ConnectionManager.init({ skipStartupAutoConnect: recoveryDecision.inRecoveryMode });
        await useConnectionStore.getState().initConnectionStore();
        const persistedCompleted = await initAppStore();
        const report = await PermissionService.checkAllPermissions();

        if (persistedCompleted || report.allEssentialGranted) {
          setHasCompletedSafetyOnboarding(true);
        }
        await markStartupHealthy();
      } catch (err) {
        console.warn('[AppNavigator] Error checking permissions/onboarding state:', err);
      } finally {
        if (isMounted) {
          setIsInitializing(false);
        }
      }
    };

    checkInitialState();

    return () => {
      isMounted = false;
    };
  }, [initAppStore, setHasCompletedSafetyOnboarding]);

  // Refresh shared-device authorization & received invitations whenever app resumes
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        useDeviceStore.getState().loadSharedDevices().catch(() => {});
        useTrustedContactStore.getState().loadReceivedInvitations().catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);

  // Handle single-use caregiver invitation deep links (wsg01://invite?token=... or verified https App Links)
  useEffect(() => {
    const handleInviteDeepLink = async (url: string | null) => {
      const token = url ? extractInviteTokenFromUrl(url) : null;
      if (!token) return;
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          await CaregiverInvitationService.storePendingInviteToken(token);
          Alert.alert(
            'Sign In to Accept Invitation',
            'Please sign in or create an account with the invited verified email address, then explicitly confirm acceptance.'
          );
          return;
        }
        Alert.alert(
          'Accept Caregiver Invitation?',
          `Confirm granting WSG-01 caregiver alert access to ${user.email || 'your signed-in account'}. If this is the wrong account, Decline and sign in with the invited email.`,
          [
            {
              text: 'Decline',
              style: 'cancel',
              onPress: () => {
                CaregiverInvitationService.clearPendingInviteToken().catch(() => {});
              },
            },
            {
              text: 'Accept Access',
              onPress: async () => {
                const res = await CaregiverInvitationService.acceptInvitationByToken(token);
                if (res.success) {
                  await useDeviceStore.getState().loadSharedDevices();
                  Alert.alert(
                    'Caregiver Access Activated',
                    `You now have access to alerts from ${res.deviceName || 'the shared WSG-01 device'}.`
                  );
                } else {
                  Alert.alert(
                    'Invitation Cannot Be Accepted',
                    res.error || 'This invitation link is invalid, revoked, or issued for another email.'
                  );
                }
              },
            },
          ]
        );
      } catch {}
    };

    Linking.getInitialURL().then(handleInviteDeepLink).catch(() => {});
    const sub = Linking.addEventListener('url', (ev) => {
      handleInviteDeepLink(ev.url);
    });
    return () => {
      sub.remove();
    };
  }, []);

  if (isInitializing) {
    return (
      <View style={styles.splashContainer}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={cleanHeaderOptions}>
        {!hasCompletedSafetyOnboarding ? (
          <Stack.Screen
            name="SafetySetup"
            options={{ headerShown: false }}
          >
            {() => (
              <SafetySetupScreen
                onComplete={() => setHasCompletedSafetyOnboarding(true)}
                onSkip={() => setHasCompletedSafetyOnboarding(true)}
              />
            )}
          </Stack.Screen>
        ) : (
          <>
            <Stack.Screen
              name="MainTabs"
              component={MainTabs}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Contacts"
              component={ContactsScreen}
              options={{
                headerShown: true,
                title: 'Emergency contacts',
                headerTitle: 'Emergency contacts',
              }}
            />
            <Stack.Screen
              name="Demo"
              component={DemoScreen}
              options={{
                headerShown: true,
                title: 'Demo & testing',
                headerTitle: 'Demo & testing',
              }}
            />
            <Stack.Screen
              name="DebugLogs"
              component={DebugLogsScreen}
              options={{
                headerShown: false,
                title: 'Debug Logs',
                headerTitle: 'Debug Logs',
              }}
            />
            <Stack.Screen
              name="Troubleshooting"
              component={TroubleshootingScreen}
              options={{
                headerShown: true,
                title: 'Troubleshooting Guide',
                headerTitle: 'Troubleshooting Guide',
              }}
            />
            <Stack.Screen
              name="AboutDevice"
              component={AboutDeviceScreen}
              options={{
                headerShown: true,
                title: 'About Device',
                headerTitle: 'About Device',
              }}
            />
            <Stack.Screen
              name="FirmwareUpdate"
              component={FirmwareUpdateScreen}
              options={{
                headerShown: false,
                title: 'Firmware Update',
                headerTitle: 'Firmware Update',
              }}
            />
            <Stack.Screen
              name="BathroomDesigner"
              component={BathroomDesignerScreen}
              options={{
                headerShown: false,
                title: '3D Bathroom Designer',
                headerTitle: '3D Bathroom Designer',
              }}
            />
            <Stack.Screen
              name="SmartSenseWizard"
              component={SmartSenseWizardScreen}
              options={{
                headerShown: false,
                title: 'SmartSense Calibration Wizard',
                headerTitle: 'SmartSense Calibration Wizard',
              }}
            />
            <Stack.Screen
              name="HardwareDiagnostics"
              component={HardwareDiagnosticsScreen}
              options={{
                headerShown: true,
                title: 'Hardware Diagnostics',
                headerTitle: 'Hardware Diagnostics',
              }}
            />
            <Stack.Screen
              name="EmergencyAlertSettings"
              component={EmergencyAlertSettingsScreen}
              options={{
                headerShown: true,
                title: 'Emergency Alert Settings',
                headerTitle: 'Emergency Alerts',
              }}
            />
            <Stack.Screen
              name="ReceivedInvitations"
              component={ReceivedInvitationsScreen}
              options={{
                headerShown: false,
                title: 'Received Invitations',
              }}
            />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  splashContainer: {
    flex: 1,
    backgroundColor: colors.background,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
