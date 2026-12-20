import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {
  typography,
  spacing,
  borderRadius,
  shadows,
  toneColors,
  Tone,
} from '../utils/theme';
import { useWsgTheme } from '../utils/accessibility';
import {
  ShieldCheck,
  User,
  ShieldAlert,
  AlertTriangle,
  WifiOff,
  HelpCircle,
} from 'lucide-react-native';

export type SafetyStatusType =
  | 'SAFE'
  | 'LIMITED_PROTECTION'
  | 'SENSOR_FAULT'
  | 'DATA_STALE'
  | 'MONITORING'
  | 'CHECKING'
  | 'INACTIVE_DETECTED'
  | 'NO_RESPONSE'
  | 'ALARM'
  | 'EMERGENCY'
  | 'OFFLINE'
  | 'NOT_RESPONDING';

interface Props {
  status: SafetyStatusType;
  customExplanation?: string;
}

export const SafetyStatusCard: React.FC<Props> = ({ status, customExplanation }) => {
  const palette = useWsgTheme();
  let title = 'Monitoring Active — Area Clear';
  let subtitle = 'Washroom unoccupied. Sensors standing by (monitors activity, not medical vitals).';
  let readinessTag = 'MONITORING READY';
  let tone: Tone = 'safe';
  let isSolidEmergency = false;
  let IconComponent = ShieldCheck;

  switch (status) {
    case 'LIMITED_PROTECTION':
      title = 'Limited Monitoring';
      subtitle = customExplanation || 'Radar monitoring is active, while secondary sensors or remote notifications are degraded.';
      readinessTag = 'LIMITED';
      tone = 'warning';
      IconComponent = AlertTriangle;
      break;
    case 'SENSOR_FAULT':
      title = 'Sensor Fault Detected';
      subtitle = customExplanation || 'Radar sensor is reporting hardware fault. Presence monitoring is impaired.';
      readinessTag = 'FAULT';
      tone = 'warning';
      IconComponent = AlertTriangle;
      break;
    case 'DATA_STALE':
      title = 'Monitoring Telemetry Stale';
      subtitle = customExplanation || 'Sensor telemetry has not updated recently; showing cached state.';
      readinessTag = 'UNKNOWN / STALE';
      tone = 'warning';
      IconComponent = HelpCircle;
      break;
    case 'MONITORING':
      title = 'Occupant Detected';
      subtitle = 'Active washroom occupancy observed by radar. Monitoring normally.';
      readinessTag = 'ACTIVE OCCUPANCY';
      tone = 'info';
      IconComponent = User;
      break;
    case 'CHECKING':
    case 'INACTIVE_DETECTED':
      title = 'Inactivity Check Active';
      subtitle = 'Extended stillness detected. Gentle voice check-in initiated.';
      readinessTag = 'ATTENTION';
      tone = 'warning';
      IconComponent = AlertTriangle;
      break;
    case 'NO_RESPONSE':
      title = 'No Response to Check-In';
      subtitle = 'Follow-up prompt sounding. Awaiting movement or response.';
      readinessTag = 'WARNING';
      tone = 'warning';
      IconComponent = ShieldAlert;
      break;
    case 'ALARM':
    case 'EMERGENCY':
      title = 'EMERGENCY ACTIVE';
      subtitle = 'Urgent safety alarm active. Escalation and notifications are underway.';
      readinessTag = 'CRITICAL EMERGENCY';
      tone = 'emergency';
      isSolidEmergency = true;
      IconComponent = ShieldAlert;
      break;
    case 'NOT_RESPONDING':
      title = 'Gadget Not Responding';
      subtitle = 'Missed remote heartbeats. Local hardware alarm still operates on-site.';
      readinessTag = 'OFFLINE';
      tone = 'offline';
      IconComponent = WifiOff;
      break;
    case 'OFFLINE':
      title = 'Monitoring Link Offline';
      subtitle = 'Local on-device siren continues autonomously if WSG-01 is powered.';
      readinessTag = 'OFFLINE';
      tone = 'offline';
      IconComponent = WifiOff;
      break;
    case 'SAFE':
    default:
      title = 'Monitoring Active — Area Clear';
      subtitle = 'Washroom unoccupied. Sensors standing by (monitors activity, not medical vitals).';
      readinessTag = 'OPERATIONAL';
      tone = 'safe';
      IconComponent = ShieldCheck;
      break;
  }

  const toneStyle = toneColors(tone, palette.mode);

  return (
    <View
      accessibilityRole="summary"
      accessibilityLiveRegion={isSolidEmergency ? 'assertive' : 'polite'}
      accessibilityLabel={`Monitoring state ${readinessTag}: ${title}. ${subtitle}`}
      style={[
        styles.heroCard,
        isSolidEmergency
          ? [styles.emergencyHero, { backgroundColor: palette.emergency }]
          : {
              backgroundColor: toneStyle.bg,
              borderColor: toneStyle.border,
            },
      ]}
    >
      <View
        style={[
          styles.iconCircle,
          isSolidEmergency
            ? styles.emergencyIconCircle
            : {
                backgroundColor: palette.surface,
                borderColor: toneStyle.border,
              },
        ]}
      >
        <IconComponent
          size={34}
          color={isSolidEmergency ? '#FFFFFF' : toneStyle.icon}
          strokeWidth={2.2}
        />
      </View>

      <View style={styles.textContainer}>
        <Text
          style={[
            styles.readinessChip,
            { color: isSolidEmergency ? '#FEE2E2' : toneStyle.icon },
          ]}
        >
          {readinessTag}
        </Text>
        <Text
          style={[
            styles.titleText,
            isSolidEmergency ? styles.emergencyTitle : { color: toneStyle.text },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.subtitleText,
            isSolidEmergency
              ? styles.emergencySubtitle
              : { color: toneStyle.text, opacity: 0.9 },
          ]}
        >
          {subtitle}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  heroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.lg,
    borderRadius: borderRadius.xl,
    borderWidth: 1.5,
    marginVertical: spacing.sm,
    ...shadows.sm,
  },
  emergencyHero: {
    borderColor: '#991B1B',
    ...shadows.md,
  },
  readinessChip: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 2,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    marginRight: spacing.md,
  },
  emergencyIconCircle: {
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    borderColor: 'rgba(255, 255, 255, 0.4)',
  },
  textContainer: {
    flex: 1,
    justifyContent: 'center',
  },
  titleText: {
    ...typography.h2,
    fontWeight: '700',
    marginBottom: 4,
    letterSpacing: -0.3,
  },
  emergencyTitle: {
    color: '#FFFFFF',
  },
  subtitleText: {
    ...typography.body2,
    lineHeight: 20,
    fontWeight: '500',
  },
  emergencySubtitle: {
    color: '#FFFFFF',
    opacity: 0.95,
  },
});
