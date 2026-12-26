export type ScheduleType = 'weekly' | 'dates';

export interface TimeSlot {
  scheduleType: ScheduleType;
  days: string[];
  dates: string[];
  noPrev: boolean;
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

export type ParseSource = 'metadata' | 'csv';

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

export interface ParseCardResult {
  ok: boolean;
  source?: 'metadata';
  data?: CardData;
  reason?: string;
}

export interface SlotOverlapConflict {
  slotA: number;
  slotB: number;
  sharedDays: string[];
  message: string;
}
