export type SafetyState =
  | 'IDLE'
  | 'PERSON_PRESENT'
  | 'MOVING'
  | 'STILL_MONITORING'
  | 'CHECKING_WELLBEING'
  | 'WAITING_FOR_RESPONSE'
  | 'INACTIVE_DETECTED'
  | 'NO_RESPONSE'
  | 'ALARM'
  | 'EMERGENCY'
  | 'RESOLVED'
  | 'DEVICE_OFFLINE';

export interface EscalationLogEntry {
  id?: string;
  timestamp: string;
  fromState: SafetyState | string;
  toState: SafetyState | string;
  trigger: string;
  stillnessSeconds: number;
}

export interface EscalationConfig {
  t1Seconds: number; // default 300 (5 min)
  repeatIntervalSec: number; // default 15
  alarmVolume: number; // 0-100, default 80
}

export interface Telemetry {
  deviceId: string;
  timestamp: string;
  presence: boolean;
  movement: boolean;
  stillnessSeconds: number;
  state: SafetyState;
  voiceDetected: boolean;
  voiceKeyword?: string;
  voiceConfidence?: number;
  temperature?: number;
  humidity?: number;
  wifiRSSI: number;
  uptime: number;
  firmwareVersion: string;
  batteryLevel?: number;
  batteryPct?: number;
}

export type EmergencyEventStatus =
  | 'detected'
  | 'active'
  | 'acknowledged'
  | 'escalating'
  | 'resolved'
  | 'cancelled'
  | 'responding'
  | 'failed'
  | 'ACTIVE'
  | 'ACKNOWLEDGED'
  | 'RESOLVED';

export type EmergencyEventSource =
  | 'voice_keyword'
  | 'manual_device_trigger'
  | 'fall_or_immobility'
  | 'future_sensor_trigger'
  | 'test'
  | 'sensor'
  | 'app';

export interface EmergencyEvent {
  id: string;
  eventId?: string; // Standardized unique emergency event ID (emg_xxxxxx)
  ownerUserId?: string;
  deviceId: string;
  deviceName?: string;
  type?: 'EMERGENCY';
  eventType: 'EMERGENCY';
  trigger: 'VOICE' | 'NO_RESPONSE' | 'BUTTON' | 'OTHER' | 'TEST' | string;
  source?: EmergencyEventSource;
  severity?: 'CRITICAL' | 'WARNING' | 'INFO';
  presenceDuration?: number; // In seconds
  keyword?: string;
  confidence?: number;
  timestamp: string;
  detectedAt?: string;
  status: EmergencyEventStatus;
  acknowledgedAt?: string;
  resolvedAt?: string;
  isTestAlert?: boolean;
  isTest?: boolean;
  locationLat?: number;
  locationLng?: number;
  locationAccuracy?: number;
  locationShared?: boolean;
  metadata?: Record<string, any>;
  feedbackStatus?: EmergencyFeedbackStatus;
  feedbackNotes?: string;
  feedbackSubmittedAt?: string;
  escalationCountdown?: number;
  notifiedContacts?: Array<{
    contactId: string;
    name: string;
    status: 'pending' | 'sent' | 'delivered' | 'failed';
    priority?: number;
  }>;
  respondingUserId?: string | null;
  respondingActorName?: string | null;
  respondingAt?: string | null;
  acknowledgements?: EmergencyAcknowledgementEntry[];
  deviceRoom?: string | null;
}

// WSG-01 App-Only Emergency & Trusted Contact Types
export type ContactInvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked';

export interface EmergencyContact {
  id: string;
  ownerUserId: string;
  name: string;
  relationship: string;
  email: string;
  isEnabled: boolean;
  priority: number;
  createdAt: string;
  updatedAt: string;
  invitationStatus?: ContactInvitationStatus;
  inviteToken?: string;
  linkedUserId?: string | null;
}

export interface ContactInvitation {
  id: string;
  ownerUserId: string;
  contactId: string;
  inviteToken: string;
  status: ContactInvitationStatus;
  expiresAt: string;
  acceptedAt?: string;
  createdAt: string;
}

export interface TrustedContactUser {
  id: string;
  contactId: string;
  contactUserId: string;
  status: 'active' | 'inactive' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDevice {
  id: string;
  userId: string;
  platform: 'android' | 'ios' | 'web';
  pushToken: string;
  deviceName: string;
  isActive: boolean;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface EmergencySettings {
  id?: string;
  userId: string;
  automaticEscalationEnabled: boolean;
  escalationDelaySeconds: 10 | 30 | 60 | 120;
  shareLocationOnEmergency: boolean;
  notifyOwner: boolean;
  escalationStrategy: 'all' | 'priority';
  createdAt?: string;
  updatedAt?: string;
}

export interface EmergencyNotification {
  id: string;
  emergencyEventId: string;
  recipientUserId?: string;
  contactId?: string;
  notificationType: 'push';
  status: 'pending' | 'sent' | 'delivered' | 'opened' | 'failed';
  providerMessageId?: string;
  sentAt?: string;
  deliveredAt?: string;
  openedAt?: string;
  failedAt?: string;
  failureReason?: string;
  createdAt: string;
}

export interface EmergencyPushPayload {
  type: 'EMERGENCY';
  eventId: string;
  deviceId: string;
  deviceName: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  timestamp: string;
  presenceDuration: number;
  trigger?: string;
  isTest?: boolean;
}

export interface QuietHoursConfig {
  enabled: boolean;
  startTime: string; // HH:MM in 24h format (e.g. '22:00')
  endTime: string;   // HH:MM in 24h format (e.g. '07:00')
  emergencyBypass: boolean; // Strictly true (life-safety sirens always bypass)
}

export interface DeviceConfig {
  deviceId: string;
  deviceName: string;
  stillnessThreshold: number; // seconds
  responseTimeout: number; // seconds
  t1ThresholdSeconds?: number; // T1 Inactivity threshold in seconds (default 300 = 5 min)
  repeatIntervalSeconds?: number; // Repeat check-in interval in seconds (default 15)
  alarmVolume?: number; // 0 - 100 (default 80)
  voiceDetectionEnabled: boolean;
  speakerEnabled: boolean;
  emergencyKeywords: string[];
  voiceSensitivity: 'Low' | 'Medium' | 'High';
  emergencyEscalation: 'WARNING_ONLY' | 'VOICE_AND_ALERT' | 'IMMEDIATE_ALERT';
  quietHours?: QuietHoursConfig;
}

export type UserDeviceRole = 'OWNER' | 'SHARED_VIEWER';

export interface DeviceStatus {
  id: string;
  userId: string;
  deviceName: string;
  deviceType: string;
  firmwareVersion: string;
  isOnline: boolean;
  lastSeen: string;
  createdAt: string;
  updatedAt: string;
  userRole?: UserDeviceRole;
  isShared?: boolean;
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  relationship: string;
  isPrimary: boolean;
}

// Feature 1: Trusted Contacts & Caregivers
export type TrustedContactStatus = 'pending' | 'accepted' | 'rejected';

export interface TrustedContact {
  id: string;
  deviceId: string;
  ownerUserId: string;
  contactUserId?: string | null;
  contactEmail: string;
  contactName?: string | null;
  status: TrustedContactStatus;
  createdAt: string;
  updatedAt?: string;
}

export type EmailDeliveryStatus =
  | 'queued'
  | 'processing'
  | 'provider_accepted'
  | 'delivered'
  | 'delayed'
  | 'bounced'
  | 'failed'
  | 'expired'
  | 'not_queued';

export interface DeviceCaregiverInvitationSummary {
  invitationId: string;
  deviceId: string;
  inviteeEmail: string;
  displayName?: string | null;
  relationship?: string;
  role: 'viewer' | 'responder';
  invitationStatus: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
  lastSentAt?: string | null;
  cooldownUntil?: string | null;
  resendCount: number;
  emailDeliveryStatus: EmailDeliveryStatus;
  emailDeliveryUpdatedAt?: string | null;
  emailErrorSummary?: string | null;
}

export type CaregiverRole = 'viewer' | 'responder';

export interface DeviceCaregiverMember {
  caregiverId: string;
  deviceId: string;
  caregiverUserId: string;
  caregiverEmail: string;
  displayName?: string | null;
  relationship: string;
  role: CaregiverRole;
  canViewTelemetry: boolean;
  canAcknowledge: boolean;
  status: 'active' | 'revoked';
  hasActivePushToken: boolean;
  activePushDevicesCount: number;
  pushPlatforms: string[];
  lastPushSeenAt?: string | null;
  createdAt: string;
}

export interface EmergencyAcknowledgementEntry {
  id: string;
  emergencyEventId: string;
  deviceId: string;
  actorUserId: string;
  actorName?: string | null;
  actorEmail?: string | null;
  actorRole: 'owner' | 'caregiver' | 'system';
  action: 'acknowledged' | 'responding' | 'resolved' | 'cancelled';
  note?: string | null;
  createdAt: string;
}

// Feature 2: Daily Check-in & Wellness Visits
export type VisitOutcome = 'NORMAL' | 'EMERGENCY' | 'FALSE_ALARM';

export interface VisitRecord {
  id: string;
  deviceId: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  outcome: VisitOutcome;
  createdAt: string;
}

export interface WellnessStats {
  todayVisitCount: number;
  avgDurationSeconds: number;
  lastVisitEndedAt: string | null;
  interVisitAvgMinutes: number;
  hasAnomaly: boolean;
  anomalyReason?: string;
}

// Feature 3: Battery & Device Health Monitoring
export type PowerSourceType = 'BATTERY' | 'MAINS';

export interface DeviceHealth {
  deviceId: string;
  logicalDeviceId?: string;
  macAddress?: string;
  batteryPct?: number | null;
  batteryVoltageMv?: number | null;
  rssi?: number;
  powerSource?: PowerSourceType | 'UNKNOWN';
  isCharging?: boolean | null;
  temperatureC?: number | null;
  radarStatus?: 'OK' | 'DEGRADED' | 'FAULT';
  micLevel?: number | null;
  micStatus?: 'OK' | 'FAULT';
  voiceInferenceStatus?: 'DISABLED' | 'ACTIVE' | 'NOT_SUPPORTED';
  speakerStatus?: 'OK' | 'FAULT' | 'UNSUPPORTED';
  buzzerStatus?: 'OK' | 'FAULT' | 'UNSUPPORTED';
  sensorsOk?: boolean;
  wifiStatus?: 'CONNECTED' | 'CONNECTING' | 'OFFLINE';
  ssid?: string;
  ipAddress?: string;
  bleStatus?: 'CONNECTED' | 'ADVERTISING' | 'IDLE';
  cloudStatus?: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  heartbeatIntervalMin?: number;
  lastSeenAt: string;
  updatedAt?: string;
  uptime?: number;
  freeHeap?: number;
  minFreeHeap?: number;
  resetReason?: string | null;
  protocolVersion?: number | null;
  emergencyQueueDepth?: number | null;
  fw?: string;
  rawPayload?: any;
}

// Feature 4: False Alarm Feedback
export type EmergencyFeedbackStatus = 'CONFIRMED_REAL' | 'FALSE_ALARM' | 'NOT_SURE';

export type EmergencyLifecycleState =
  | 'DETECTED'
  | 'PERSISTED'
  | 'NOTIFICATION_QUEUED'
  | 'DISPATCHING'
  | 'AWAITING_ACKNOWLEDGEMENT'
  | 'ACKNOWLEDGED'
  | 'RESPONDING'
  | 'ESCALATING'
  | 'RESOLVED'
  | 'CANCELLED';

export interface EmergencyDeliveryAttemptEntry {
  id: string;
  channel: 'expo_push' | 'android_native' | 'email_fallback' | 'sms' | 'voice_call' | string;
  attemptNo: number;
  deliveryStatus: string;
  failureClassification?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  latencyMs?: number | null;
  attemptedAt: string;
}

export interface EmergencyLifecycleAuditEntry {
  id: string;
  fromState?: string | null;
  toState: string;
  actorRole: string;
  reason?: string | null;
  createdAt: string;
}

export interface EmergencyMonitoringDetails {
  eventId: string;
  externalEventId?: string | null;
  deviceId: string;
  detectedAt: string;
  serverReceivedAt?: string | null;
  lifecycleState: EmergencyLifecycleState | string;
  status: string;
  isTest: boolean;
  respondingActorName?: string | null;
  respondingAt?: string | null;
  resolvedAt?: string | null;
  authorizedRecipients: Array<{
    userId: string;
    displayName: string;
    role: string;
  }>;
  escalation?: {
    id: string;
    status: string;
    delaySeconds: number;
    strategy: string;
    currentStep: number;
    maxSteps: number;
    nextEscalationAt?: string | null;
    lastEscalatedAt?: string | null;
    haltReason?: string | null;
  } | null;
  deliveryAttempts: EmergencyDeliveryAttemptEntry[];
  lifecycleAudit: EmergencyLifecycleAuditEntry[];
  acknowledgements: Array<{
    id: string;
    actorName?: string | null;
    actorRole: string;
    action: string;
    createdAt: string;
  }>;
}

export interface EmergencyFeedback {
  status: EmergencyFeedbackStatus;
  notes?: string;
  submittedAt: string;
}

export interface ReceivedCaregiverInvitation {
  invitationId: string;
  deviceId: string;
  deviceName: string;
  room: string;
  ownerUserId: string;
  ownerEmail: string;
  ownerName: string;
  role: 'viewer' | 'responder';
  relationship: string;
  canViewTelemetry: boolean;
  canAcknowledge: boolean;
  expiresAt: string;
  createdAt: string;
}


