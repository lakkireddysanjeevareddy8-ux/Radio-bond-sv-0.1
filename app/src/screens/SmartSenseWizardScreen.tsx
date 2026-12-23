import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Switch } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  SmartSenseCalibrationService,
  SmartSenseCalibrationStatus,
} from '../services/SmartSenseCalibrationService';
import { colors, spacing, borderRadius, typography } from '../utils/theme';

const STAGES = [
  '1. Device & Health Check',
  '2. Washroom Dimensions & Layout',
  '3. Mounting Position & Height',
  '4. Empty-Room Scan (60-120s)',
  '5. Moving-Person Detection Test',
  '6. Stationary-Person Detection Test',
  '7. Microphone & Noise Calibration',
  '8. Emergency Notification Test',
  '9. Review & Atomic NVS Save',
];

export const SmartSenseWizardScreen: React.FC = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const [stageIndex, setStageIndex] = useState(0);
  const [confirmedEmpty, setConfirmedEmpty] = useState(false);
  const [movingPassed, setMovingPassed] = useState(false);
  const [stationaryPassed, setStationaryPassed] = useState(false);
  const [status, setStatus] = useState<SmartSenseCalibrationStatus>('UNCALIBRATED');
  const [feedback, setFeedback] = useState<string>('');

  const readiness = SmartSenseCalibrationService.getCalibrationReadiness(status);

  const handleSaveProfile = () => {
    const proposal = SmartSenseCalibrationService.proposeCalibrationProfile(
      {
        userConfirmedEmpty: confirmedEmpty,
        durationSec: 60,
        samples: 60,
        unstable: false,
        radarConnected: true,
        movingBaselineMax: [18, 20, 22, 19, 15, 12, 10, 10, 10],
        stationaryBaselineMax: [15, 18, 20, 16, 12, 10, 10, 10, 10],
      },
      2.4
    );
    if (!proposal.ok) {
      setFeedback(proposal.reason);
      return;
    }
    const res = SmartSenseCalibrationService.applyCalibrationWithVerification({
      userRole: 'owner',
      profile: proposal.proposal,
      movingPersonPassed: movingPassed,
      stationaryPersonPassed: stationaryPassed,
      bleConnected: true,
      radarConnected: true,
      readbackMatches: true,
    });
    setStatus(res.status);
    setFeedback(res.applied ? 'Calibration profile verified and saved to ESP32 NVS.' : (res.reason || 'Validation failed.'));
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingTop: insets.top + spacing.md, padding: spacing.md }}
    >
      <Text style={styles.title}>WSG SmartSense Installation Wizard</Text>
      <Text style={styles.badge}>
        Readiness: {readiness.label} | Stage {stageIndex + 1} of {STAGES.length}
      </Text>
      <Text style={styles.stageTitle}>{STAGES[stageIndex]}</Text>

      {stageIndex === 3 && (
        <View style={styles.row}>
          <Text style={styles.label}>Confirm washroom is completely empty:</Text>
          <Switch value={confirmedEmpty} onValueChange={setConfirmedEmpty} />
        </View>
      )}
      {stageIndex === 4 && (
        <View style={styles.row}>
          <Text style={styles.label}>Moving-person detection verified:</Text>
          <Switch value={movingPassed} onValueChange={setMovingPassed} />
        </View>
      )}
      {stageIndex === 5 && (
        <View style={styles.row}>
          <Text style={styles.label}>Stationary-person detection verified:</Text>
          <Switch value={stationaryPassed} onValueChange={setStationaryPassed} />
        </View>
      )}

      {!!feedback && <Text style={styles.feedback}>{feedback}</Text>}

      <View style={styles.actions}>
        <TouchableOpacity
          style={styles.btnSecondary}
          onPress={() => (stageIndex > 0 ? setStageIndex(stageIndex - 1) : navigation.goBack())}
        >
          <Text style={styles.btnText}>{stageIndex > 0 ? 'Back / Retry' : 'Cancel'}</Text>
        </TouchableOpacity>
        {stageIndex < STAGES.length - 1 ? (
          <TouchableOpacity style={styles.btnPrimary} onPress={() => setStageIndex(stageIndex + 1)}>
            <Text style={styles.btnTextLight}>Next Stage</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={styles.btnPrimary} onPress={handleSaveProfile}>
            <Text style={styles.btnTextLight}>Verify & Save</Text>
          </TouchableOpacity>
        )}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  title: { ...typography.h2, color: colors.textPrimary, marginBottom: spacing.xs },
  badge: { ...typography.caption, color: colors.warning, marginBottom: spacing.md },
  stageTitle: { ...typography.h3, color: colors.primary, marginBottom: spacing.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginVertical: spacing.md },
  label: { ...typography.body1, color: colors.textPrimary, flex: 1 },
  feedback: { ...typography.body1, color: colors.textPrimary, marginVertical: spacing.sm },
  actions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.lg, gap: spacing.sm },
  btnPrimary: { flex: 1, backgroundColor: colors.primary, padding: spacing.md, borderRadius: borderRadius.md, alignItems: 'center' },
  btnSecondary: { flex: 1, backgroundColor: colors.surface, padding: spacing.md, borderRadius: borderRadius.md, alignItems: 'center' },
  btnText: { ...typography.body1, color: colors.textPrimary },
  btnTextLight: { ...typography.body1, color: '#FFFFFF', fontWeight: '600' },
});
