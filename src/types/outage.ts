export type ScheduleRegion = 'kyiv-city' | 'kyiv-region';

export const QUEUE_IDS = [
  'GPV1.1',
  'GPV1.2',
  'GPV2.1',
  'GPV2.2',
  'GPV3.1',
  'GPV3.2',
  'GPV4.1',
  'GPV4.2',
  'GPV5.1',
  'GPV5.2',
  'GPV6.1',
  'GPV6.2',
] as const;

export type QueueId = string;

export type HourSlotState =
  | 'yes'
  | 'no'
  | 'maybe'
  | 'first'
  | 'second'
  | 'mfirst'
  | 'msecond';

export type HalfHourPowerState = 'on' | 'off' | 'maybe';

export interface DayQueueSchedule {
  timestamp: number;
  dateKey: string;
  dateLabel: string;
  isToday: boolean;
  isTomorrow: boolean;
  queues: Record<QueueId, Record<string, HourSlotState>>;
}

export interface DtekScheduleData {
  region?: ScheduleRegion;
  source: 'dtek-direct' | 'dtek-mirror';
  sourceLabel: string;
  lastFetchedAt: string;
  dtekUpdatedText: string;
  attentionText: string;
  contentHash: string;
  todayTimestamp: number;
  days: DayQueueSchedule[];
  availableQueues?: QueueId[];
  queueNames: Record<QueueId, string>;
}

export interface SavedAddress {
  id: string;
  label: string;
  city: string;
  street: string;
  house: string;
  queue: QueueId;
  isPrimary: boolean;
  notificationsEnabled: boolean;
  createdAt: string;
}

export type LeadMinutes = 0 | 15 | 30 | 60;
export type PollIntervalMinutes = 5 | 10 | 15 | 30;

export interface TelegramConfigPublic {
  enabled: boolean;
  hasBotToken: boolean;
  botTokenMasked: string;
  botUsername: string | null;
  chatId: string;
  recipients: DiscoveredChat[];
  leadMinutes: LeadMinutes;
  restoreLeadMinutes: LeadMinutes;
  notifyOnScheduleChange: boolean;
  notifyOnPowerRestore: boolean;
  pollIntervalMinutes: PollIntervalMinutes;
}

export type EventLogType =
  | 'sync'
  | 'schedule_change'
  | 'outage_warning'
  | 'power_restore'
  | 'telegram_sent'
  | 'telegram_error'
  | 'address';

export interface EventLogItem {
  id: string;
  timestamp: string;
  type: EventLogType;
  title: string;
  message: string;
  addressLabel?: string;
  status: 'ok' | 'warn' | 'error';
}

export interface DiscoveredChat {
  id: string;
  title: string;
  type: string;
  username?: string;
}

export interface AppStateResponse {
  schedule: DtekScheduleData | null;
  scheduleError: string | null;
  addresses: SavedAddress[];
  telegram: TelegramConfigPublic;
  logs: EventLogItem[];
  nextPollAt: string | null;
}
