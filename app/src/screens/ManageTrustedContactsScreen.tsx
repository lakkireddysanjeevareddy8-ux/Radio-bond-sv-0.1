import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Alert,
  Modal,
  Share,
  Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTrustedContactStore } from '../store/useTrustedContactStore';
import { useDeviceStore } from '../store/useDeviceStore';
import { CaregiverInvitationService } from '../services/CaregiverInvitationService';
import { DeviceManagementService } from '../services/DeviceManagementService';
import { EmergencyPushService, PushReadinessSummary } from '../services/EmergencyPushService';
import { EmailDeliveryStatus } from '../types';
import { colors, spacing, borderRadius, typography } from '../utils/theme';
import {
  Users,
  UserPlus,
  Mail,
  User,
  Trash2,
  CheckCircle2,
  Clock,
  ShieldAlert,
  X,
  Send,
  Eye,
} from 'lucide-react-native';

interface ManageTrustedContactsScreenProps {
  onClose?: () => void;
  isReadOnlyViewer?: boolean;
}

export const ManageTrustedContactsScreen: React.FC<ManageTrustedContactsScreenProps> = ({
  onClose,
  isReadOnlyViewer = false,
}) => {
  const insets = useSafeAreaInsets();
  const { devices, activeDeviceId, getActiveDevice } = useDeviceStore();
  const ownedDevices = devices.filter((d) => !(d.userRole === 'SHARED_VIEWER' || d.isShared));
  const activeDevice = getActiveDevice();
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    (!activeDevice?.isShared && (activeDevice?.logicalDeviceId || activeDevice?.deviceId)) ||
      ownedDevices[0]?.logicalDeviceId ||
      ownedDevices[0]?.deviceId ||
      activeDeviceId ||
      'WSG-000001'
  );
  const deviceId = selectedDeviceId;

  const {
    trustedContacts,
    deviceInvitations,
    familyMembers,
    isLoading,
    error: storeError,
    loadContactsForDevice,
    loadDeviceInvitations,
    loadFamilyMembers,
    sendCaregiverTestAlert,
    removeCaregiverMember,
    inviteContact,
    resendEmailInvitation,
    revokeEmailInvitation,
    removeContact,
  } = useTrustedContactStore();

  const [showInviteModal, setShowInviteModal] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [relationshipInput, setRelationshipInput] = useState('Family / Caregiver');
  const [roleInput, setRoleInput] = useState<'responder' | 'viewer'>('responder');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [sendingTestAlert, setSendingTestAlert] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [acceptingCode, setAcceptingCode] = useState(false);
  const [pushReadiness, setPushReadiness] = useState<PushReadinessSummary | null>(null);
  const [testingReadiness, setTestingReadiness] = useState(false);
  const [syncingOwnership, setSyncingOwnership] = useState(false);
  const [ownershipSyncError, setOwnershipSyncError] = useState<string | null>(null);

  const selectedOwnedDevice = ownedDevices.find(
    (d) => (d.logicalDeviceId || d.deviceId) === deviceId || d.deviceId === deviceId
  );
  const hasVerifiedCloudOwner = Boolean(selectedOwnedDevice?.ownerUserId);

  useEffect(() => {
    loadContactsForDevice(deviceId);
    if (!isReadOnlyViewer) {
      loadDeviceInvitations(deviceId);
      loadFamilyMembers(deviceId);
    }
    EmergencyPushService.getPushReadinessSummary().then(setPushReadiness).catch(() => {});
  }, [deviceId, isReadOnlyViewer]);

  const formatDeliveryLabel = (status: EmailDeliveryStatus): { label: string; color: string; bg: string } => {
    switch (status) {
      case 'delivered':
        return { label: 'Email Delivered', color: '#059669', bg: '#ECFDF5' };
      case 'provider_accepted':
        return { label: 'Accepted by Mail Provider', color: '#0284C7', bg: '#F0F9FF' };
      case 'delayed':
        return { label: 'Email Delayed', color: '#D97706', bg: '#FFFBEB' };
      case 'bounced':
        return { label: 'Email Bounced', color: '#DC2626', bg: '#FEF2F2' };
      case 'failed':
        return { label: 'Delivery Failed', color: '#DC2626', bg: '#FEF2F2' };
      case 'expired':
        return { label: 'Email Expired', color: '#64748B', bg: '#F1F5F9' };
      default:
        return { label: 'Queued (Pending Domain)', color: '#B45309', bg: '#FEF3C7' };
    }
  };

  const handleResendEmail = async (invitationId: string, inviteeEmail: string) => {
    setResendingId(invitationId);
    try {
      const res = await resendEmailInvitation(deviceId, invitationId);
      if (res.success) {
        Alert.alert('Invitation Resent', `A fresh 24-hour invitation email has been queued for ${inviteeEmail}.`);
      } else {
        Alert.alert('Cannot Resend Yet', res.error || 'Please wait for the resend cooldown before trying again.');
      }
    } finally {
      setResendingId(null);
    }
  };

  const handleAcceptByCode = async () => {
    if (!codeInput.trim()) return;
    setAcceptingCode(true);
    try {
      const res = await CaregiverInvitationService.acceptInvitationByToken(codeInput.trim());
      if (res.success) {
        setCodeInput('');
        await useDeviceStore.getState().loadSharedDevices();
        Alert.alert('Caregiver Access Active', `You are now linked to ${res.deviceName || 'this WSG-01 device'} without Bluetooth pairing.`);
      } else {
        Alert.alert('Invitation Error', res.error || 'Could not accept invitation code.');
      }
    } finally {
      setAcceptingCode(false);
    }
  };

  const handleSendInvite = async () => {
    if (submitting) return;
    if (!emailInput.trim()) {
      setActionError('Please enter an email address.');
      return;
    }

    setSubmitting(true);
    setActionError(null);

    try {
      const targetEmail = emailInput.trim();
      const res = await inviteContact(deviceId, targetEmail, nameInput, {
        relationship: relationshipInput,
        role: roleInput,
      });

      if (res.success) {
        setEmailInput('');
        setNameInput('');
        setRelationshipInput('Family / Caregiver');
        setRoleInput('responder');
        setShowInviteModal(false);
        const isQueued = !res.emailDeliveryStatus || res.emailDeliveryStatus === 'queued' || res.simulated;
        const shareText = res.inviteUrl
          ? `You have been invited as a WSG-01 caregiver for ${activeDevice?.name || deviceId}. Sign in with ${targetEmail} in the WSG-01 app and open: ${res.inviteUrl}`
          : '';
        const buttons: any[] = [{ text: 'OK' }];
        if (res.inviteUrl) {
          buttons.unshift({
            text: 'Share via WhatsApp',
            onPress: () => {
              Linking.openURL(`whatsapp://send?text=${encodeURIComponent(shareText)}`).catch(() => {
                Share.share({ message: shareText }).catch(() => {});
              });
            },
          });
          buttons.unshift({
            text: 'Share Link',
            onPress: () => {
              Share.share({ message: shareText }).catch(() => {});
            },
          });
        }
        Alert.alert(
          isQueued ? 'Invitation Queued' : 'Invitation Dispatched',
          isQueued
            ? `Invitation created for ${targetEmail}. Email dispatch is queued — you can also share the single-use invite link directly (requires verified sign-in, no hardware secrets included).`
            : `An invitation email has been accepted for delivery to ${targetEmail}.`,
          buttons
        );
      } else {
        setActionError(res.error || 'Failed to queue invitation.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendOwnerCaregiverTest = async () => {
    setSendingTestAlert(true);
    try {
      const res = await sendCaregiverTestAlert(deviceId);
      Alert.alert(
        res.success ? 'Caregiver Test Alert Sent' : 'Test Alert Not Dispatched',
        res.message || res.error || 'Done.'
      );
    } finally {
      setSendingTestAlert(false);
    }
  };

  const handleRunReadinessCheck = async () => {
    setTestingReadiness(true);
    try {
      await EmergencyPushService.registerForPushNotifications(deviceId);
      const summary = await EmergencyPushService.getPushReadinessSummary();
      setPushReadiness(summary);
      const testRes = await EmergencyPushService.triggerCaregiverReadinessTestNotification(
        activeDevice?.name || deviceId
      );
      Alert.alert(
        testRes.success ? 'Notification Readiness Verified' : 'Notification Setup Needed',
        testRes.success
          ? 'This phone is ready to receive caregiver emergency alerts.'
          : testRes.error || 'Enable notifications in phone settings.'
      );
    } finally {
      setTestingReadiness(false);
    }
  };

  const handleConfirmRemove = (id: string, email: string) => {
    Alert.alert(
      'Remove Trusted Contact',
      `Are you sure you want to revoke emergency alert access for ${email}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            await removeContact(id);
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top || 16 }]}>
      {/* Header Bar */}
      <View style={styles.headerBar}>
        <View style={styles.headerLeft}>
          <View style={styles.iconCircle}>
            <Users size={22} color="#2563EB" />
          </View>
          <View>
            <Text style={styles.headerTitle}>Family Safety Network</Text>
            <Text style={styles.headerSubtitle}>
              {(ownedDevices.find((d) => d.deviceId === deviceId) || activeDevice)?.name || 'WSG-01'} • {deviceId}
            </Text>
          </View>
        </View>

        {onClose && (
          <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.7}>
            <X size={20} color={colors.textSecondary} />
          </TouchableOpacity>
        )}
      </View>

      {/* Read-Only Banner for Caregiver Viewers */}
      {isReadOnlyViewer && (
        <View style={styles.viewerBanner}>
          <Eye size={18} color="#0284C7" />
          <Text style={styles.viewerBannerText}>
            You are viewing this device as an authorized caregiver (Read-Only access).
          </Text>
        </View>
      )}

      {/* Main Content */}
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: (insets.bottom || 16) + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Info Card */}
        <View style={styles.infoCard}>
          <ShieldAlert size={20} color="#2563EB" style={{ marginTop: 2 }} />
          <Text style={styles.infoCardText}>
            Trusted contacts receive real-time push alerts on their phones when an emergency occurs on this
            device.
          </Text>
        </View>

        {/* Cloud Ownership Status Banner */}
        {!isReadOnlyViewer && !hasVerifiedCloudOwner && (
          <View style={[styles.infoCard, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A', flexDirection: 'column', gap: 8 }]}>
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#92400E' }}>
              Cloud Ownership Not Verified for {deviceId}
            </Text>
            <Text style={{ fontSize: 12, color: '#78350F', lineHeight: 17 }}>
              {ownershipSyncError ||
                'This device is not yet linked to your cloud account in Supabase devices. Verify hardware ownership via BLE pairing proof before inviting caregivers.'}
            </Text>
            <TouchableOpacity
              style={{ alignSelf: 'flex-start', backgroundColor: '#D97706', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8 }}
              disabled={syncingOwnership}
              onPress={async () => {
                setSyncingOwnership(true);
                setOwnershipSyncError(null);
                const syncRes = await DeviceManagementService.syncExistingLocalDevicesToCloud();
                await useDeviceStore.getState().loadOwnedDevices();
                setSyncingOwnership(false);
                if (syncRes.errors.length > 0) {
                  setOwnershipSyncError(syncRes.errors.map((e) => `${e.deviceId}: ${e.reason}`).join('\n'));
                } else if (syncRes.attempted === 0) {
                  setOwnershipSyncError('No local >=32-char BLE pairing token found for this device. Re-pair via BLE first.');
                }
              }}
            >
              <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>
                {syncingOwnership ? 'Syncing Ownership...' : 'Sync Hardware Ownership to Cloud'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Device Selector for Owners with Multiple WSG-01 Units */}
        {!isReadOnlyViewer && ownedDevices.length > 0 && (
          <View style={{ marginBottom: spacing.md }}>
            <Text style={[styles.sectionTitle, { marginBottom: 6 }]}>Select Owned Device</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {ownedDevices.map((dev) => {
                const selected = dev.deviceId === deviceId;
                return (
                  <TouchableOpacity
                    key={dev.deviceId}
                    onPress={() => setSelectedDeviceId(dev.deviceId)}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: selected ? '#2563EB' : '#CBD5E1',
                      backgroundColor: selected ? '#EFF6FF' : '#FFFFFF',
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '700', color: selected ? '#1D4ED8' : '#0F172A' }}>
                      {dev.name}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#64748B' }}>{dev.room}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Store / Offline Error Banner */}
        {Boolean(storeError) && (
          <View style={{ backgroundColor: '#FEF2F2', borderColor: '#FECACA', borderWidth: 1, borderRadius: 10, padding: 10, marginBottom: spacing.md }}>
            <Text style={{ fontSize: 12, color: '#B91C1C', fontWeight: '600' }}>
              Sync notice: {storeError}
            </Text>
          </View>
        )}

        {/* Action Buttons: Invite Family Member + Owner Caregiver Test Alert */}
        {!isReadOnlyViewer && (
          <View style={{ gap: 8, marginBottom: spacing.lg }}>
            <TouchableOpacity
              style={[styles.inviteButton, { marginBottom: 0 }]}
              onPress={() => setShowInviteModal(true)}
              activeOpacity={0.85}
            >
              <UserPlus size={18} color="#FFFFFF" />
              <Text style={styles.inviteButtonText}>Add Family Member</Text>
            </TouchableOpacity>
            {familyMembers.length > 0 && (
              <TouchableOpacity
                style={[styles.inviteButton, { backgroundColor: '#0F766E', marginBottom: 0 }]}
                onPress={handleSendOwnerCaregiverTest}
                disabled={sendingTestAlert}
                activeOpacity={0.85}
              >
                <Send size={16} color="#FFFFFF" />
                <Text style={styles.inviteButtonText}>
                  {sendingTestAlert ? 'Dispatching Caregiver Test...' : 'Send Test Alert to Caregivers'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Owner Delivery Monitoring & Resend Section */}
        {!isReadOnlyViewer && deviceInvitations.length > 0 && (
          <View style={{ marginBottom: spacing.lg }}>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionTitle}>
                Email Invitations & Delivery ({deviceInvitations.length})
              </Text>
            </View>
            <View style={styles.contactList}>
              {deviceInvitations.map((inv) => {
                const deliveryMeta = formatDeliveryLabel(inv.emailDeliveryStatus);
                const cooldownActive = Boolean(inv.cooldownUntil && Date.parse(inv.cooldownUntil) > Date.now());
                const canResend = inv.invitationStatus === 'pending' || inv.invitationStatus === 'expired';
                return (
                  <View key={inv.invitationId} style={styles.contactCard}>
                    <View style={styles.contactHeader}>
                      <View style={styles.contactInfo}>
                        <Text style={styles.contactName}>{inv.displayName || inv.inviteeEmail}</Text>
                        <Text style={styles.contactEmail}>{inv.inviteeEmail}</Text>
                      </View>
                      <View style={[styles.badgePending, { backgroundColor: deliveryMeta.bg }]}>
                        <Text style={[styles.badgePendingText, { color: deliveryMeta.color }]}>
                          {deliveryMeta.label}
                        </Text>
                      </View>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                      <Text style={{ fontSize: 12, color: '#64748B', fontWeight: '600' }}>
                        Invite Status: {inv.invitationStatus.toUpperCase()}
                      </Text>
                      {inv.emailErrorSummary ? (
                        <Text style={{ fontSize: 11, color: '#DC2626', flexShrink: 1, marginLeft: 8 }} numberOfLines={1}>
                          {inv.emailErrorSummary}
                        </Text>
                      ) : null}
                    </View>
                    <View style={[styles.cardActions, { gap: 10, marginTop: 10 }]}>
                      {canResend && (
                        <TouchableOpacity
                          style={[styles.removeBtn, { backgroundColor: cooldownActive ? '#E2E8F0' : '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1 }]}
                          onPress={() => handleResendEmail(inv.invitationId, inv.inviteeEmail)}
                          disabled={resendingId === inv.invitationId}
                        >
                          <Send size={13} color={cooldownActive ? '#64748B' : '#2563EB'} />
                          <Text style={[styles.removeBtnText, { color: cooldownActive ? '#64748B' : '#2563EB' }]}>
                            {resendingId === inv.invitationId ? 'Sending...' : cooldownActive ? 'Cooldown Active' : 'Resend Email'}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {inv.invitationStatus === 'pending' && (
                        <TouchableOpacity
                          style={styles.removeBtn}
                          onPress={() => {
                            Alert.alert(
                              'Revoke Invitation?',
                              `Cancel pending caregiver invitation for ${inv.inviteeEmail}?`,
                              [
                                { text: 'Keep', style: 'cancel' },
                                {
                                  text: 'Revoke',
                                  style: 'destructive',
                                  onPress: () => revokeEmailInvitation(deviceId, inv.invitationId),
                                },
                              ]
                            );
                          }}
                        >
                          <Trash2 size={14} color="#EF4444" />
                          <Text style={styles.removeBtnText}>Revoke</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        )}

        {/* Caregiver Invitation Code Redemption */}
        <View style={[styles.infoCard, { flexDirection: 'column', backgroundColor: '#FFFFFF', borderColor: '#E2E8F0' }]}>
          <Text style={[styles.inputLabel, { marginBottom: 4 }]}>Received an invitation email? Paste code to join:</Text>
          <View style={{ flexDirection: 'row', gap: 8, width: '100%' }}>
            <TextInput
              style={[styles.textInput, { borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 8, paddingHorizontal: 10, height: 40, backgroundColor: '#F8FAFC' }]}
              placeholder="Paste single-use invite token"
              placeholderTextColor="#94A3B8"
              value={codeInput}
              onChangeText={setCodeInput}
              autoCapitalize="none"
            />
            <TouchableOpacity
              style={[styles.modalSendBtn, { height: 40, justifyContent: 'center' }, acceptingCode && styles.modalSendBtnDisabled]}
              onPress={handleAcceptByCode}
              disabled={acceptingCode}
            >
              <Text style={styles.modalSendText}>{acceptingCode ? 'Joining...' : 'Accept'}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Contact List Section -> Active Caregivers */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>
            Active Caregivers ({familyMembers.length > 0 ? familyMembers.length : trustedContacts.length})
          </Text>
        </View>

        {isLoading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color="#2563EB" />
            <Text style={styles.loadingText}>Loading family safety network...</Text>
          </View>
        ) : familyMembers.length > 0 ? (
          <View style={styles.contactList}>
            {familyMembers.map((member) => (
              <View key={member.caregiverId || member.caregiverUserId} style={styles.contactCard}>
                <View style={styles.contactHeader}>
                  <View style={styles.avatar}>
                    <User size={18} color="#2563EB" />
                  </View>
                  <View style={styles.contactInfo}>
                    <Text style={styles.contactName}>
                      {member.displayName || 'Family Caregiver'}
                    </Text>
                    <Text style={styles.contactEmail}>
                      {member.relationship} • {member.caregiverEmail}
                    </Text>
                    <Text style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>
                      {member.role === 'viewer' ? 'Viewer (Health Read-Only)' : 'Responder (Alerts + Emergency Ack)'}
                      {' • '}
                      {member.hasActivePushToken
                        ? `Push Ready (${member.activePushDevicesCount} phone${member.activePushDevicesCount === 1 ? '' : 's'})`
                        : 'Notification Not Registered'}
                    </Text>
                  </View>
                  <View style={member.hasActivePushToken ? styles.badgeAccepted : styles.badgePending}>
                    {member.hasActivePushToken ? (
                      <CheckCircle2 size={12} color="#059669" />
                    ) : (
                      <Clock size={12} color="#D97706" />
                    )}
                    <Text style={member.hasActivePushToken ? styles.badgeAcceptedText : styles.badgePendingText}>
                      {member.hasActivePushToken ? 'Ready' : 'Pending'}
                    </Text>
                  </View>
                </View>

                {!isReadOnlyViewer && (
                  <View style={styles.cardActions}>
                    <TouchableOpacity
                      style={styles.removeBtn}
                      onPress={() => {
                        Alert.alert(
                          'Remove Family Caregiver?',
                          `Immediately revoke shared access and push notifications for ${member.displayName || member.caregiverEmail}?`,
                          [
                            { text: 'Cancel', style: 'cancel' },
                            {
                              text: 'Remove Caregiver',
                              style: 'destructive',
                              onPress: () => removeCaregiverMember(member.deviceId, member.caregiverUserId),
                            },
                          ]
                        );
                      }}
                      activeOpacity={0.7}
                    >
                      <Trash2 size={14} color="#EF4444" />
                      <Text style={styles.removeBtnText}>Remove Caregiver</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ))}
          </View>
        ) : trustedContacts.length === 0 ? (
          <View style={styles.emptyCard}>
            <Users size={40} color="#94A3B8" />
            <Text style={styles.emptyTitle}>No Trusted Contacts Yet</Text>
            <Text style={styles.emptySubtitle}>
              Invite family members or caregivers by email so they receive emergency alerts for this room.
            </Text>
          </View>
        ) : (
          <View style={styles.contactList}>
            {trustedContacts.map((contact) => (
              <View key={contact.id} style={styles.contactCard}>
                <View style={styles.contactHeader}>
                  <View style={styles.avatar}>
                    <User size={18} color="#2563EB" />
                  </View>
                  <View style={styles.contactInfo}>
                    <Text style={styles.contactName}>
                      {contact.contactName || 'Caregiver'}
                    </Text>
                    <Text style={styles.contactEmail}>{contact.contactEmail}</Text>
                  </View>

                  {/* Status Badge */}
                  {contact.status === 'accepted' ? (
                    <View style={styles.badgeAccepted}>
                      <CheckCircle2 size={12} color="#059669" />
                      <Text style={styles.badgeAcceptedText}>Active</Text>
                    </View>
                  ) : (
                    <View style={styles.badgePending}>
                      <Clock size={12} color="#D97706" />
                      <Text style={styles.badgePendingText}>Pending</Text>
                    </View>
                  )}
                </View>

                {/* Card Actions */}
                {!isReadOnlyViewer && (
                  <View style={styles.cardActions}>
                    <TouchableOpacity
                      style={styles.removeBtn}
                      onPress={() => handleConfirmRemove(contact.id, contact.contactEmail)}
                      activeOpacity={0.7}
                    >
                      <Trash2 size={14} color="#EF4444" />
                      <Text style={styles.removeBtnText}>Revoke Access</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ))}
          </View>
        )}

        {/* This Phone's Notification Readiness Card */}
        <View style={[styles.contactCard, { marginTop: spacing.lg, backgroundColor: '#F8FAFC' }]}>
          <Text style={{ fontSize: 13, fontWeight: '700', color: '#0F172A', marginBottom: 4 }}>
            This Phone Notification Readiness
          </Text>
          <Text style={{ fontSize: 12, color: '#475569', marginBottom: 10 }}>
            Permission: {pushReadiness?.permissionStatus === 'granted' ? 'Granted' : 'Not Enabled'} • Push Token: {pushReadiness?.hasExpoToken ? 'Registered' : 'Not Registered Yet'}
          </Text>
          <TouchableOpacity
            style={[styles.modalSendBtn, { alignSelf: 'flex-start' }]}
            onPress={handleRunReadinessCheck}
            disabled={testingReadiness}
          >
            <Text style={styles.modalSendText}>
              {testingReadiness ? 'Testing...' : 'Verify & Test Phone Alerts'}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>

      {/* Invite Caregiver Modal */}
      <Modal
        visible={showInviteModal}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setShowInviteModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={styles.modalIconCircle}>
                <UserPlus size={20} color="#2563EB" />
              </View>
              <Text style={styles.modalTitle}>Invite Trusted Contact</Text>
              <TouchableOpacity onPress={() => setShowInviteModal(false)} style={styles.modalCloseBtn}>
                <X size={18} color="#64748B" />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalDesc}>
              Enter the caregiver's email. They will receive emergency push notifications whenever WSG-01
              detects an incident in this washroom.
            </Text>

            {actionError && <Text style={styles.errorText}>{actionError}</Text>}

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Caregiver Name</Text>
              <View style={styles.inputRow}>
                <User size={18} color="#94A3B8" />
                <TextInput
                  style={styles.textInput}
                  placeholder="e.g. Sarah / Dad / Dr. Priya"
                  placeholderTextColor="#94A3B8"
                  value={nameInput}
                  onChangeText={setNameInput}
                  autoCapitalize="words"
                />
              </View>
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Relationship</Text>
              <View style={styles.inputRow}>
                <Users size={18} color="#94A3B8" />
                <TextInput
                  style={styles.textInput}
                  placeholder="e.g. Daughter, Spouse, Caregiver"
                  placeholderTextColor="#94A3B8"
                  value={relationshipInput}
                  onChangeText={setRelationshipInput}
                  autoCapitalize="words"
                />
              </View>
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Permission Role</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity
                  style={{
                    flex: 1,
                    paddingVertical: 10,
                    paddingHorizontal: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: roleInput === 'responder' ? '#2563EB' : '#CBD5E1',
                    backgroundColor: roleInput === 'responder' ? '#EFF6FF' : '#F8FAFC',
                  }}
                  onPress={() => setRoleInput('responder')}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: roleInput === 'responder' ? '#1D4ED8' : '#334155' }}>
                    Responder
                  </Text>
                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                    Alerts + Ack (no Wi-Fi/settings)
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{
                    flex: 1,
                    paddingVertical: 10,
                    paddingHorizontal: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: roleInput === 'viewer' ? '#2563EB' : '#CBD5E1',
                    backgroundColor: roleInput === 'viewer' ? '#EFF6FF' : '#F8FAFC',
                  }}
                  onPress={() => setRoleInput('viewer')}
                >
                  <Text style={{ fontSize: 12, fontWeight: '700', color: roleInput === 'viewer' ? '#1D4ED8' : '#334155' }}>
                    Viewer
                  </Text>
                  <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
                    View health & alerts only
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Caregiver Email Address *</Text>
              <View style={styles.inputRow}>
                <Mail size={18} color="#94A3B8" />
                <TextInput
                  style={styles.textInput}
                  placeholder="caregiver@example.com"
                  placeholderTextColor="#94A3B8"
                  value={emailInput}
                  onChangeText={setEmailInput}
                  keyboardType="email-address"
                  autoCapitalize="none"
                />
              </View>
            </View>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setShowInviteModal(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSendBtn, submitting && styles.modalSendBtnDisabled]}
                onPress={handleSendInvite}
                disabled={submitting}
                activeOpacity={0.8}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Send size={15} color="#FFFFFF" />
                    <Text style={styles.modalSendText}>Send Invite</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#EFF6FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '500',
  },
  closeBtn: {
    padding: 8,
  },
  viewerBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F0F9FF',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: '#BAE6FD',
  },
  viewerBannerText: {
    fontSize: 12,
    color: '#0369A1',
    fontWeight: '600',
    flex: 1,
  },
  scrollContent: {
    padding: spacing.md,
  },
  infoCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#EFF6FF',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  infoCardText: {
    fontSize: 13,
    color: '#1E40AF',
    lineHeight: 18,
    flex: 1,
    fontWeight: '500',
  },
  inviteButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#2563EB',
    paddingVertical: 14,
    borderRadius: borderRadius.md,
    marginBottom: spacing.lg,
    shadowColor: '#2563EB',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 2,
  },
  inviteButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  sectionHeaderRow: {
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#475569',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  loadingBox: {
    padding: 30,
    alignItems: 'center',
    gap: 8,
  },
  loadingText: {
    fontSize: 13,
    color: '#64748B',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    padding: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderStyle: 'dashed',
    marginTop: spacing.sm,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1E293B',
    marginTop: 12,
    marginBottom: 4,
  },
  emptySubtitle: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 18,
    maxWidth: 280,
  },
  contactList: {
    gap: spacing.sm,
  },
  contactCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  contactHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EFF6FF',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  contactInfo: {
    flex: 1,
  },
  contactName: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  contactEmail: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 1,
  },
  badgeAccepted: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgeAcceptedText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#059669',
  },
  badgePending: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  badgePendingText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#D97706',
  },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  removeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  removeBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#EF4444',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.md,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    width: '100%',
    maxWidth: 420,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
    elevation: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  modalIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#EFF6FF',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
    flex: 1,
  },
  modalCloseBtn: {
    padding: 6,
  },
  modalDesc: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 18,
    marginBottom: spacing.md,
  },
  errorText: {
    fontSize: 13,
    color: '#DC2626',
    fontWeight: '600',
    marginBottom: spacing.sm,
    backgroundColor: '#FEF2F2',
    padding: 8,
    borderRadius: 6,
  },
  inputGroup: {
    marginBottom: spacing.md,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: borderRadius.md,
    paddingHorizontal: 12,
    height: 46,
  },
  textInput: {
    flex: 1,
    fontSize: 14,
    color: '#0F172A',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: spacing.sm,
  },
  modalCancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: borderRadius.md,
  },
  modalCancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#64748B',
  },
  modalSendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#2563EB',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: borderRadius.md,
  },
  modalSendBtnDisabled: {
    opacity: 0.6,
  },
  modalSendText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
