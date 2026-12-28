import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  TextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  MailCheck,
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  RefreshCw,
  ArrowLeft,
  User,
  Lock,
} from 'lucide-react-native';
import { useTrustedContactStore } from '../store/useTrustedContactStore';
import { useDeviceStore } from '../store/useDeviceStore';
import { CaregiverInvitationService } from '../services/CaregiverInvitationService';
import { ReceivedCaregiverInvitation } from '../types';
import { colors, spacing, borderRadius, typography } from '../utils/theme';

interface ReceivedInvitationsScreenProps {
  onClose?: () => void;
}

export const ReceivedInvitationsScreen: React.FC<ReceivedInvitationsScreenProps> = ({ onClose }) => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const {
    receivedInvitations,
    isLoading,
    error,
    loadReceivedInvitations,
    acceptReceivedInvitation,
    declineReceivedInvitation,
  } = useTrustedContactStore();

  const [busyId, setBusyId] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [acceptingToken, setAcceptingToken] = useState(false);

  useEffect(() => {
    loadReceivedInvitations();
  }, [loadReceivedInvitations]);

  const handleGoBack = () => {
    if (onClose) {
      onClose();
    } else if (navigation?.canGoBack?.()) {
      navigation.goBack();
    }
  };

  const handleAccept = async (inv: ReceivedCaregiverInvitation) => {
    setBusyId(inv.invitationId);
    const res = await acceptReceivedInvitation(inv.invitationId);
    setBusyId(null);

    if (res.success) {
      Alert.alert(
        'Caregiver Access Activated',
        `You now have remote caregiver access to ${res.deviceName || inv.deviceName} without Bluetooth pairing.`
      );
      handleGoBack();
    } else {
      Alert.alert('Could Not Accept Invitation', res.error || 'Please try again.');
    }
  };

  const handleDecline = (inv: ReceivedCaregiverInvitation) => {
    Alert.alert(
      'Decline Invitation?',
      `Decline caregiver access to ${inv.deviceName} from ${inv.ownerName}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Decline',
          style: 'destructive',
          onPress: async () => {
            setBusyId(inv.invitationId);
            const res = await declineReceivedInvitation(inv.invitationId);
            setBusyId(null);
            if (!res.success) {
              Alert.alert('Error', res.error || 'Could not decline invitation.');
            }
          },
        },
      ]
    );
  };

  const handleAcceptToken = async () => {
    const clean = tokenInput.trim();
    if (!clean) return;
    setAcceptingToken(true);
    const res = await CaregiverInvitationService.acceptInvitationByToken(clean);
    setAcceptingToken(false);

    if (res.success) {
      setTokenInput('');
      await useDeviceStore.getState().loadSharedDevices();
      await loadReceivedInvitations();
      Alert.alert(
        'Caregiver Access Activated',
        `You are now linked to ${res.deviceName || 'this WSG-01 device'}.`
      );
      handleGoBack();
    } else {
      Alert.alert('Invitation Error', res.error || 'Invalid, expired, or unauthorized invitation token.');
    }
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={handleGoBack}
          style={styles.iconBtn}
          accessibilityLabel="Go back"
        >
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: spacing.sm }}>
          <Text style={styles.headerTitle}>Received Invitations</Text>
          <Text style={styles.headerSub}>Remote Caregiver Access • No Bluetooth Needed</Text>
        </View>
        <TouchableOpacity
          onPress={() => loadReceivedInvitations()}
          style={styles.iconBtn}
          accessibilityLabel="Refresh invitations"
        >
          <RefreshCw size={18} color={colors.primaryDark} />
        </TouchableOpacity>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: spacing.md, paddingBottom: insets.bottom + 32, gap: spacing.md }}
      >
        <View style={styles.privacyBanner}>
          <ShieldCheck size={18} color="#0F766E" style={{ marginTop: 2 }} />
          <View style={{ flex: 1, marginLeft: spacing.sm }}>
            <Text style={styles.privacyTitle}>Verified Account Access & Privacy</Text>
            <Text style={styles.privacyText}>
              Invitations are bound to your verified email account. Accepting grants remote status and emergency alert access only — you cannot view Wi-Fi passwords, pairing secrets, or change hardware settings.
            </Text>
          </View>
        </View>

        {isLoading && (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.mutedText}>Checking cloud invitations...</Text>
          </View>
        )}

        {!isLoading && error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => loadReceivedInvitations()}>
              <Text style={styles.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        {!isLoading && !error && receivedInvitations.length === 0 && (
          <View style={styles.emptyBox}>
            <MailCheck size={36} color={colors.textSecondary} />
            <Text style={styles.emptyTitle}>No Pending Invitations</Text>
            <Text style={styles.emptySub}>
              When a WSG-01 device owner invites your email address, it will appear here for your explicit confirmation.
            </Text>
          </View>
        )}

        {receivedInvitations.map((inv) => {
          const isBusy = busyId === inv.invitationId;
          const expiresDate = new Date(inv.expiresAt);
          const expiresLabel = Number.isNaN(expiresDate.getTime())
            ? inv.expiresAt
            : expiresDate.toLocaleString();

          return (
            <View key={inv.invitationId} style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.deviceTitle}>{inv.deviceName}</Text>
                  <Text style={styles.roomText}>
                    {inv.room} • ID: {inv.deviceId}
                  </Text>
                </View>
                <View style={styles.roleBadge}>
                  <Text style={styles.roleBadgeText}>
                    {inv.role === 'responder' ? 'Responder' : 'Viewer'}
                  </Text>
                </View>
              </View>

              <View style={styles.metaRow}>
                <User size={14} color={colors.textSecondary} />
                <Text style={styles.metaText}>
                  Invited by <Text style={{ fontWeight: '700', color: colors.textPrimary }}>{inv.ownerName}</Text>
                  {inv.ownerEmail ? ` (${inv.ownerEmail})` : ''} • {inv.relationship}
                </Text>
              </View>

              <View style={styles.metaRow}>
                <Lock size={14} color={colors.textSecondary} />
                <Text style={styles.metaText}>
                  Permissions: {inv.canAcknowledge ? 'Receive & acknowledge emergency alerts, view status' : 'View status & receive alerts (read-only)'}
                </Text>
              </View>

              <View style={styles.metaRow}>
                <Clock size={14} color="#B45309" />
                <Text style={[styles.metaText, { color: '#B45309' }]}>
                  Expires: {expiresLabel}
                </Text>
              </View>

              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[styles.declineBtn, isBusy && { opacity: 0.5 }]}
                  disabled={isBusy}
                  onPress={() => handleDecline(inv)}
                  accessibilityLabel={`Decline invitation for ${inv.deviceName}`}
                >
                  <XCircle size={16} color="#DC2626" />
                  <Text style={styles.declineBtnText}>Decline</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.acceptBtn, isBusy && { opacity: 0.5 }]}
                  disabled={isBusy}
                  onPress={() => handleAccept(inv)}
                  accessibilityLabel={`Accept invitation for ${inv.deviceName}`}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <CheckCircle2 size={16} color="#FFFFFF" />
                      <Text style={styles.acceptBtnText}>Accept Access</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          );
        })}

        <View style={styles.tokenBox}>
          <Text style={styles.tokenTitle}>Have an Invitation Code?</Text>
          <Text style={styles.tokenSub}>
            Paste a single-use token from an email or shared invite link. Only works when signed in with the invited verified email.
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.xs, marginTop: spacing.xs }}>
            <TextInput
              style={styles.tokenInput}
              value={tokenInput}
              onChangeText={setTokenInput}
              placeholder="Paste invitation token"
              placeholderTextColor={colors.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity
              style={[styles.tokenSubmitBtn, (!tokenInput.trim() || acceptingToken) && { opacity: 0.5 }]}
              disabled={!tokenInput.trim() || acceptingToken}
              onPress={handleAcceptToken}
            >
              {acceptingToken ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Text style={styles.tokenSubmitText}>Verify</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: borderRadius.md,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { ...typography.h3, color: colors.textPrimary, fontSize: 17 },
  headerSub: { fontSize: 12, color: colors.textSecondary, marginTop: 1 },
  privacyBanner: {
    flexDirection: 'row',
    backgroundColor: '#F0FDFA',
    borderColor: '#99F6E4',
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
  },
  privacyTitle: { fontSize: 13, fontWeight: '700', color: '#115E59' },
  privacyText: { fontSize: 12, color: '#134E4A', marginTop: 3, lineHeight: 17 },
  centerBox: { alignItems: 'center', paddingVertical: spacing.xl, gap: spacing.sm },
  mutedText: { fontSize: 13, color: colors.textSecondary },
  errorBox: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    alignItems: 'center',
    gap: spacing.sm,
  },
  errorText: { fontSize: 13, color: '#B91C1C', textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: '#DC2626',
    borderRadius: borderRadius.md,
  },
  retryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  emptyBox: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.xs,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: colors.textPrimary, marginTop: spacing.xs },
  emptySub: { fontSize: 13, color: colors.textSecondary, textAlign: 'center', lineHeight: 18 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.xs,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 4 },
  deviceTitle: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  roomText: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  roleBadge: {
    backgroundColor: '#E0E7FF',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  roleBadgeText: { fontSize: 11, fontWeight: '700', color: '#3730A3' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText: { fontSize: 12, color: colors.textSecondary, flex: 1 },
  actionRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  declineBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  declineBtnText: { color: '#DC2626', fontWeight: '700', fontSize: 13 },
  acceptBtn: {
    flex: 1.4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: borderRadius.md,
    backgroundColor: '#0F766E',
  },
  acceptBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  tokenBox: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  tokenTitle: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  tokenSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2, lineHeight: 17 },
  tokenInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: 9,
    fontSize: 13,
    color: colors.textPrimary,
    backgroundColor: colors.background,
  },
  tokenSubmitBtn: {
    backgroundColor: colors.primaryDark,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tokenSubmitText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
});
