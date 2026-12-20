import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Platform,
} from 'react-native';
import {
  typography,
  spacing,
  borderRadius,
  TOUCH_TARGET,
  toneColors,
  colors,
} from '../utils/theme';
import { useWsgTheme } from '../utils/accessibility';
import { Card, Pill, IconBadge } from '../components/ui';
import { EmergencyContactService } from '../services/EmergencyContactService';
import { PendingEmergencyQueueService } from '../services/PendingEmergencyQueueService';
import { PendingAckQueueService } from '../services/PendingAckQueueService';
import {
  AlertTriangle,
  User,
  Activity,
  Wifi,
  Info,
  CheckCircle2,
  FlaskConical,
  Shield,
  Clock,
  Radio,
} from 'lucide-react-native';

type EventCategory = 'ALL' | 'EMERGENCY' | 'WELLBEING' | 'PRESENCE' | 'MOVEMENT' | 'DEVICE';

interface SafetyEvent {
  id: string;
  time: string;
  dateStr?: string;
  title: string;
  detail: string;
  category: EventCategory;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  feedbackStatus?: 'CONFIRMED_REAL' | 'FALSE_ALARM' | 'NOT_SURE';
  isTest?: boolean;
  isLive?: boolean;
  deviceId?: string;
  trigger?: string;
  status?: string;
  acknowledgedAt?: string;
  respondingActorName?: string | null;
  acknowledgements?: import('../types').EmergencyAcknowledgementEntry[];
  resolvedAt?: string;
  detectedAtIso?: string;
  offlineSyncState?: 'SYNCED' | 'PENDING_SYNC' | 'AUTH_EXPIRED';
}

type DateFilter = 'ALL' | 'TODAY' | 'LAST_7D';
const PAGE_SIZE = 15;

const MOCK_EVENTS: SafetyEvent[] = [
  {
    id: '1',
    time: '16:42',
    dateStr: 'Today',
    title: 'Emergency voice detected',
    detail: '"HELP" keyword — 92% confidence',
    category: 'EMERGENCY',
    severity: 'HIGH',
    feedbackStatus: 'CONFIRMED_REAL',
    deviceId: 'WSG-01-A482',
    trigger: 'VOICE_KEYWORD ("HELP")',
    status: 'resolved',
    acknowledgedAt: '16:43',
    resolvedAt: '16:45',
  },
  {
    id: '2',
    time: '16:40',
    title: 'Wellbeing check triggered',
    detail: 'Stillness threshold reached (25s)',
    category: 'WELLBEING',
    severity: 'MEDIUM',
  },
  {
    id: '3',
    time: '16:38',
    title: 'Person became still',
    detail: 'No movement detected',
    category: 'MOVEMENT',
    severity: 'LOW',
  },
  {
    id: '4',
    time: '16:35',
    title: 'Movement detected',
    detail: 'Person is active',
    category: 'MOVEMENT',
    severity: 'LOW',
  },
  {
    id: 'test_1',
    time: '15:10',
    dateStr: 'Today',
    title: 'Safety System Test',
    detail: 'Self-test check-in & alarm sequence',
    category: 'EMERGENCY',
    severity: 'MEDIUM',
    isTest: true,
    deviceId: 'WSG-01-A482',
    trigger: 'TEST_EMERGENCY',
    status: 'resolved',
    acknowledgedAt: '15:10',
    resolvedAt: '15:11',
  },
  {
    id: '5',
    time: '14:20',
    dateStr: 'Today',
    title: 'Stillness emergency resolved',
    detail: 'Inactivity alarm triggered',
    category: 'EMERGENCY',
    severity: 'HIGH',
    feedbackStatus: 'FALSE_ALARM',
    deviceId: 'WSG-01-A482',
    trigger: 'INACTIVITY_STILLNESS',
    status: 'cancelled',
    acknowledgedAt: '14:21',
    resolvedAt: '14:22',
  },
  {
    id: '6',
    time: '12:15',
    dateStr: 'Today',
    title: 'Manual SOS button pressed',
    detail: 'Wall button triggered by occupant',
    category: 'EMERGENCY',
    severity: 'HIGH',
    feedbackStatus: 'CONFIRMED_REAL',
    deviceId: 'WSG-01-A482',
    trigger: 'MANUAL_EMERGENCY',
    status: 'resolved',
    acknowledgedAt: '12:16',
    resolvedAt: '12:20',
  },
  {
    id: '7',
    time: '11:10',
    title: 'Device came online',
    detail: 'Wi-Fi connected',
    category: 'DEVICE',
    severity: 'LOW',
  },
];

export const EventsScreen: React.FC = () => {
  const palette = useWsgTheme();
  const [activeFilter, setActiveFilter] = useState<EventCategory>('ALL');
  const [dateFilter, setDateFilter] = useState<DateFilter>('ALL');
  const [selectedDeviceFilter, setSelectedDeviceFilter] = useState<string>('ALL');
  const [hideTests, setHideTests] = useState<boolean>(true);
  const [visibleLimit, setVisibleLimit] = useState<number>(PAGE_SIZE);
  const [liveEvents, setLiveEvents] = useState<SafetyEvent[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const filters: EventCategory[] = ['ALL', 'EMERGENCY', 'WELLBEING', 'PRESENCE', 'MOVEMENT', 'DEVICE'];

  const fetchLiveHistory = async () => {
    setLoadError(null);
    try {
      const [data, offlineEmgQueue, offlineAckQueue] = await Promise.all([
        EmergencyContactService.getEmergencyHistory(),
        PendingEmergencyQueueService.getQueue().catch(() => []),
        PendingAckQueueService.getQueue().catch(() => []),
      ]);
      const offlineMap = new Map<string, 'PENDING_SYNC' | 'AUTH_EXPIRED'>();
      for (const q of offlineEmgQueue) {
        if (q.syncStatus === 'PENDING_SYNC' || q.syncStatus === 'AUTH_EXPIRED') {
          offlineMap.set(q.eventId, q.syncStatus);
        }
      }
      for (const a of offlineAckQueue) {
        if (a.syncStatus === 'PENDING_SYNC' || a.syncStatus === 'AUTH_EXPIRED') {
          offlineMap.set(a.eventId, a.syncStatus);
        }
      }

      const mapped: SafetyEvent[] = (data || []).map((ev) => {
        const date = new Date(ev.detectedAt);
        const timeStr = !isNaN(date.getTime())
          ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : 'Recent';
        const dateStr = !isNaN(date.getTime())
          ? date.toLocaleDateString([], { month: 'short', day: 'numeric' })
          : undefined;

        const formatIso = (iso?: string) => {
          if (!iso) return undefined;
          const d = new Date(iso);
          return !isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : undefined;
        };

        const triggerName = ev.trigger || ev.source || 'Emergency Trigger';
        const title =
          triggerName === 'MANUAL_EMERGENCY'
            ? 'Manual SOS Button'
            : triggerName.includes('INACTIVITY') || triggerName.includes('STILL') || triggerName === 'NO_RESPONSE'
            ? 'Stillness Inactivity Alert'
            : ev.eventType || 'Emergency Alert';

        const extId = (ev as any).externalEventId;
        const pendingStatus = offlineMap.get(ev.id) || (extId ? offlineMap.get(extId) : undefined);

        return {
          id: ev.id,
          time: timeStr,
          dateStr,
          detectedAtIso: ev.detectedAt,
          title,
          detail: `Device: ${ev.deviceId} • Trigger: ${triggerName}`,
          category: 'EMERGENCY' as EventCategory,
          severity: (ev.severity === 'HIGH' || ev.severity === 'CRITICAL'
            ? 'HIGH'
            : ev.severity === 'MEDIUM'
            ? 'MEDIUM'
            : 'LOW') as any,
          isLive: true,
          isTest: ev.eventType?.toLowerCase().includes('test') || triggerName.toLowerCase().includes('test') || false,
          deviceId: ev.deviceId,
          trigger: triggerName,
          status: ev.status,
          acknowledgedAt: formatIso(ev.acknowledgedAt),
          respondingActorName: ev.respondingActorName || null,
          acknowledgements: Array.isArray(ev.acknowledgements) ? ev.acknowledgements : [],
          resolvedAt: formatIso(ev.resolvedAt),
          offlineSyncState: pendingStatus || 'SYNCED',
        };
      });

      // Merge any unsynchronized local offline emergency records not yet returned from cloud
      const existingIds = new Set(mapped.map((m) => m.id));
      for (const q of offlineEmgQueue) {
        if (q.syncStatus === 'SYNCED' || existingIds.has(q.eventId)) continue;
        const d = new Date(q.detectedAtIso);
        mapped.unshift({
          id: q.eventId,
          time: !isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Queued',
          dateStr: !isNaN(d.getTime()) ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'Offline',
          detectedAtIso: q.detectedAtIso,
          title: q.trigger || 'Offline Emergency Alert',
          detail: `Device: ${q.deviceId} • Queued locally`,
          category: 'EMERGENCY',
          severity: 'HIGH',
          isLive: false,
          isTest: q.isTest,
          deviceId: q.deviceId,
          trigger: q.trigger,
          status: 'active',
          offlineSyncState: q.syncStatus === 'AUTH_EXPIRED' ? 'AUTH_EXPIRED' : 'PENDING_SYNC',
        });
      }

      setLiveEvents(mapped);
    } catch (err: any) {
      console.warn('[EventsScreen] Failed to fetch live emergency history:', err);
      setLoadError(err?.message || 'Unable to load emergency history right now.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    setIsLoading(true);
    fetchLiveHistory();
  }, []);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    await fetchLiveHistory();
  };

  const availableDevices = useMemo(
    () => ['ALL', ...Array.from(new Set(liveEvents.map((e) => e.deviceId).filter((d): d is string => Boolean(d))))],
    [liveEvents]
  );

  const filtered = useMemo(() => {
    const nowMs = Date.now();
    return liveEvents.filter((e) => {
      if (activeFilter !== 'ALL' && e.category !== activeFilter) return false;
      if (hideTests && e.isTest) return false;
      if (selectedDeviceFilter !== 'ALL' && e.deviceId !== selectedDeviceFilter) return false;
      if (dateFilter !== 'ALL' && e.detectedAtIso) {
        const ageMs = Math.max(0, nowMs - Date.parse(e.detectedAtIso));
        if (dateFilter === 'TODAY' && ageMs > 24 * 60 * 60 * 1000) return false;
        if (dateFilter === 'LAST_7D' && ageMs > 7 * 24 * 60 * 60 * 1000) return false;
      }
      return true;
    });
  }, [liveEvents, activeFilter, hideTests, selectedDeviceFilter, dateFilter]);

  const paginatedEvents = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);

  const getCategoryIcon = (category: EventCategory) => {
    switch (category) {
      case 'PRESENCE':
        return User;
      case 'MOVEMENT':
      case 'WELLBEING':
        return Activity;
      case 'EMERGENCY':
        return AlertTriangle;
      case 'DEVICE':
        return Wifi;
      case 'ALL':
      default:
        return Activity;
    }
  };

  const getSeverityTone = (sev: 'LOW' | 'MEDIUM' | 'HIGH') => {
    switch (sev) {
      case 'HIGH':
        return 'emergency' as const;
      case 'MEDIUM':
        return 'warning' as const;
      case 'LOW':
      default:
        return 'safe' as const;
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>
      {/* Filter Chips Bar: Event Type, Date Window, Device Filter & Test Toggle */}
      <View style={[styles.filterBarWrapper, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.filterBar}
          contentContainerStyle={styles.filterContent}
        >
          {filters.map((f) => {
            const isSelected = activeFilter === f;
            return (
              <TouchableOpacity
                key={f}
                style={[styles.filterChip, isSelected && { backgroundColor: palette.primary, borderColor: palette.primary }]}
                onPress={() => setActiveFilter(f)}
                accessibilityRole="button"
                accessibilityLabel={`Filter events by category ${f}`}
              >
                <Text style={[styles.filterText, isSelected && styles.filterTextActive]}>{f}</Text>
              </TouchableOpacity>
            );
          })}

          {(['ALL', 'TODAY', 'LAST_7D'] as DateFilter[]).map((df) => {
            const isSel = dateFilter === df;
            return (
              <TouchableOpacity
                key={df}
                style={[styles.filterChip, isSel && { backgroundColor: palette.navyElevated, borderColor: palette.navyElevated }]}
                onPress={() => setDateFilter(df)}
                accessibilityRole="button"
                accessibilityLabel={`Filter events by date range ${df}`}
              >
                <Text style={[styles.filterText, isSel && styles.filterTextActive]}>
                  {df === 'ALL' ? 'All Dates' : df === 'TODAY' ? '24h' : '7 Days'}
                </Text>
              </TouchableOpacity>
            );
          })}

          {availableDevices.length > 2 &&
            availableDevices.map((dev) => {
              const isSel = selectedDeviceFilter === dev;
              return (
                <TouchableOpacity
                  key={dev}
                  style={[styles.filterChip, isSel && { backgroundColor: palette.info, borderColor: palette.info }]}
                  onPress={() => setSelectedDeviceFilter(dev)}
                  accessibilityRole="button"
                  accessibilityLabel={`Filter events for device ${dev}`}
                >
                  <Text style={[styles.filterText, isSel && styles.filterTextActive]}>
                    {dev === 'ALL' ? 'All Devices' : dev}
                  </Text>
                </TouchableOpacity>
              );
            })}

          <TouchableOpacity
            style={[styles.filterChip, hideTests ? styles.testToggleActive : styles.testToggleInactive]}
            onPress={() => setHideTests(!hideTests)}
            accessibilityRole="button"
            accessibilityLabel={hideTests ? 'Show test events' : 'Hide test events'}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {hideTests ? (
                <Shield size={13} color={palette.primaryDark} />
              ) : (
                <FlaskConical size={13} color="#7C3AED" />
              )}
              <Text
                style={[
                  styles.filterText,
                  hideTests ? styles.testToggleTextActive : styles.testToggleTextInactive,
                ]}
              >
                {hideTests ? 'Tests Hidden' : 'Showing Tests'}
              </Text>
            </View>
          </TouchableOpacity>
        </ScrollView>
      </View>

      {loadError ? (
        <View style={[styles.sampleBanner, { backgroundColor: palette.warningSoft, borderBottomColor: palette.warning }]}>
          <Text style={[styles.sampleBannerText, { color: palette.warningText, flex: 1 }]}>
            {loadError}
          </Text>
          <TouchableOpacity onPress={handleRefresh} accessibilityRole="button" accessibilityLabel="Retry loading events">
            <Text style={{ color: palette.primary, fontWeight: '700', fontSize: 13 }}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {isLoading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={palette.primary} />
          <Text style={styles.loadingText}>Loading history records...</Text>
        </View>
      ) : (
        <FlatList
          data={paginatedEvents}
          keyExtractor={(item) => item.id}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={palette.primary}
              colors={[palette.primary]}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Clock size={36} color={palette.textMuted} />
              <Text style={styles.emptyTitle}>No emergency events recorded</Text>
              <Text style={styles.emptySubtitle}>
                All safety, radar stillness and hardware checks report normal monitoring.
              </Text>
            </View>
          }
          ListFooterComponent={
            filtered.length > visibleLimit ? (
              <TouchableOpacity
                style={[styles.filterChip, { alignSelf: 'center', marginTop: spacing.md, paddingHorizontal: spacing.xl }]}
                onPress={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}
                accessibilityRole="button"
                accessibilityLabel="Load older emergency events"
              >
                <Text style={styles.filterText}>
                  Load more ({filtered.length - visibleLimit} remaining)
                </Text>
              </TouchableOpacity>
            ) : null
          }
          renderItem={({ item: event }) => {
            const Icon = getCategoryIcon(event.category);
            const isTestEvent = Boolean(event.isTest);
            const tone = isTestEvent ? 'info' : getSeverityTone(event.severity);
            const toneSet = toneColors(tone, palette.mode);

            return (
              <Card key={event.id} style={styles.eventCard}>
                <View style={styles.eventRow}>
                  <IconBadge
                    icon={<Icon size={18} color={toneSet.icon} />}
                    tone={tone}
                    size={40}
                    style={{ marginRight: spacing.md }}
                  />
                  <View style={styles.eventInfo}>
                    <View style={styles.eventTitleRow}>
                      <Text style={styles.eventTitle}>{event.title}</Text>
                      {isTestEvent ? (
                        <Pill size="sm" tone="info" icon={<FlaskConical size={10} color={palette.infoText} />} label="Test" />
                      ) : null}
                      {event.offlineSyncState && event.offlineSyncState !== 'SYNCED' ? (
                        <Pill
                          size="sm"
                          tone="warning"
                          label={event.offlineSyncState === 'AUTH_EXPIRED' ? 'Sign-In Required' : 'Pending Sync'}
                        />
                      ) : null}
                    </View>
                    <Text style={styles.eventDetail}>{event.detail}</Text>
                  </View>
                  <View style={styles.eventMeta}>
                    <Text style={styles.eventTime}>{event.time}</Text>
                    <View style={[styles.severityDot, { backgroundColor: toneSet.solid }]} />
                  </View>
                </View>

                {event.category === 'EMERGENCY' && (
                  <View style={styles.emergencyAuditBox}>
                    <View style={styles.auditRow}>
                      <Text style={styles.auditLabel}>Event ID:</Text>
                      <Text style={[styles.auditValue, { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 11 }]}>
                        {event.id}
                      </Text>
                    </View>
                    <View style={styles.auditRow}>
                      <Text style={styles.auditLabel}>Device:</Text>
                      <Text style={styles.auditValue}>{event.deviceId || 'WSG-000001'}</Text>
                    </View>
                    <View style={styles.auditRow}>
                      <Text style={styles.auditLabel}>Acknowledgment:</Text>
                      <Text style={[styles.auditValue, (event.respondingActorName || event.acknowledgedAt) ? styles.auditSuccess : styles.auditPending]}>
                        {event.respondingActorName
                          ? `${event.respondingActorName} (${event.status === 'responding' ? 'Responding' : 'Acknowledged'})`
                          : event.acknowledgedAt
                          ? `Acknowledged (${event.acknowledgedAt})`
                          : 'Unacknowledged'}
                      </Text>
                    </View>
                    <View style={styles.auditRow}>
                      <Text style={styles.auditLabel}>Resolution:</Text>
                      <Text style={[styles.auditValue, event.resolvedAt ? styles.auditResolved : (event.status === 'cancelled' ? styles.auditCancelled : styles.auditActive)]}>
                        {event.resolvedAt
                          ? `Resolved (${event.resolvedAt})`
                          : event.status === 'cancelled'
                          ? 'Cancelled (False Alarm)'
                          : event.status === 'acknowledged'
                          ? 'Acknowledged (Attending)'
                          : 'Active Alarm'}
                      </Text>
                    </View>
                  </View>
                )}
              </Card>
            );
          }}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  sampleBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.infoSoft,
    borderBottomWidth: 1,
    borderBottomColor: '#BAE6FD',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    gap: spacing.sm,
  },
  sampleBannerIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sampleBannerTitle: {
    ...typography.label,
    color: colors.infoText,
    fontWeight: '700',
  },
  sampleBannerText: {
    ...typography.caption,
    color: colors.infoText,
    lineHeight: 16,
    marginTop: 1,
  },
  filterBarWrapper: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  filterBar: {
    maxHeight: 54,
  },
  filterContent: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.xs + 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  filterChip: {
    minHeight: TOUCH_TARGET - 14,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: borderRadius.full,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  filterText: {
    ...typography.caption,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  filterTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  testToggleActive: {
    backgroundColor: colors.primarySoft,
    borderColor: '#BAE6FD',
  },
  testToggleInactive: {
    backgroundColor: '#F5F3FF',
    borderColor: '#DDD6FE',
  },
  testToggleTextActive: {
    color: colors.primaryDark,
    fontWeight: '600',
  },
  testToggleTextInactive: {
    color: '#7C3AED',
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    padding: spacing.md,
    paddingBottom: spacing.xxl,
    gap: spacing.xs,
  },
  eventCard: {
    marginVertical: 4,
  },
  eventRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  eventInfo: {
    flex: 1,
    justifyContent: 'center',
  },
  eventTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  eventTitle: {
    ...typography.body2,
    color: colors.textPrimary,
    fontWeight: '600',
  },
  eventDetail: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
    lineHeight: 16,
  },
  eventMeta: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginLeft: spacing.sm,
    gap: 6,
  },
  eventTime: {
    ...typography.caption,
    color: colors.textMuted,
    fontWeight: '500',
  },
  severityDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  emergencyAuditBox: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 4,
  },
  auditRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  auditLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    fontSize: 12,
  },
  auditValue: {
    ...typography.caption,
    color: colors.textPrimary,
    fontWeight: '600',
    fontSize: 12,
  },
  auditSuccess: {
    color: colors.safeText,
  },
  auditPending: {
    color: colors.warningText,
  },
  auditResolved: {
    color: colors.safeText,
  },
  auditCancelled: {
    color: colors.textMuted,
  },
  auditActive: {
    color: colors.emergency,
  },
  loadingContainer: {
    padding: spacing.xxl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: spacing.sm,
  },
  emptyContainer: {
    padding: spacing.xxl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: {
    ...typography.body1,
    color: colors.textPrimary,
    fontWeight: '600',
    marginTop: spacing.md,
  },
  emptySubtitle: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 4,
    textAlign: 'center',
  },
});
