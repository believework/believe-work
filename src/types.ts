export type ScheduleType = 'weekly' | 'dates';

export interface TimeSlot {
  scheduleType: ScheduleType;
  days: string[];
  dates: string[];
  endTime: string;
  endDist: string;
  endRoad: string;
  noNext: boolean;
  nextTime: string;
  nextDist: string;
  nextRoad: string;
  areas: string[];
}

export interface CardData {
  v: number;
  name: string;
  org: string;
  phone: string;
  tags: string[];
  slots: TimeSlot[];
  updatedAt?: string;
}

export type ParseSource = 'metadata' | 'qrcode' | 'csv';

export interface BatchRecord {
  id: string;
  filename: string;
  source: ParseSource;
  parsedAt: string;
  data: CardData;
}

export interface ParseLog {
  filename: string;
  ok: boolean;
  statusText: string;
  name: string;
}

export interface QRCheckState {
  ok: boolean;
  level: 'ok' | 'warn' | 'error';
  payloadLen: number;
  ec?: string | null;
}

export interface ParseCardResult {
  ok: boolean;
  source?: 'metadata' | 'qrcode';
  data?: CardData;
  reason?: string;
}

export interface CitationSource {
  url: string;
  title?: string;
}

export interface GroundedPlace {
  name?: string;
  url: string;
  reviewSnippets?: unknown[];
}

export interface AISearchResponse {
  text: string;
  sources: CitationSource[];
  error?: string;
}

export interface AIMapsResponse {
  text: string;
  places: GroundedPlace[];
  error?: string;
}

export interface RouteEvaluation {
  slotIndex: number;
  origin: string;
  destination: string;
  travelMode: string;
  durationSeconds: number;
  durationText: string;
  distanceMeters: number;
  distanceText: string;
  gapMinutes: number | null;
  feasibility: 'comfortable' | 'tight' | 'overdue' | 'unknown';
  feasibilityLabel: string;
}
