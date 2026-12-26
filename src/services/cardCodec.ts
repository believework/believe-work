import {
  DAYS_LIST,
  DAY_SHORT,
  JS_DAY_TO_CHINESE,
  METADATA_KEY,
} from '../constants';
import type { CardData, ParseCardResult, SlotOverlapConflict, TimeSlot } from '../types';

export function escapeHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getLocalTodayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeDayName(day: string): string {
  const clean = String(day || '')
    .trim()
    .replace(/^每?週|^星期/, '');
  const mapped = clean === '天' ? '日' : clean;
  const idx = DAY_SHORT.indexOf(mapped);
  return idx >= 0 ? DAYS_LIST[idx] : String(day || '').trim();
}

export function sortDays(daysArr: string[]): string[] {
  const uniq = Array.from(
    new Set((daysArr || []).map(normalizeDayName).filter((d) => DAYS_LIST.includes(d))),
  );
  return uniq.sort((a, b) => DAYS_LIST.indexOf(a) - DAYS_LIST.indexOf(b));
}

export function sortDates(datesArr: string[]): string[] {
  const uniq = Array.from(new Set((datesArr || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))));
  return uniq.sort();
}

export function getDateWeekdayZh(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return JS_DAY_TO_CHINESE[dt.getDay()] || '';
}

export function formatDateDisplay(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
  if (!m) return isoDate || '';
  return `${m[1]}/${m[2]}/${m[3]}(${getDateWeekdayZh(isoDate)})`;
}

export function formatSlotSchedule(slot: TimeSlot, verbose = false): string {
  if (slot.scheduleType === 'dates') {
    const dates = sortDates(slot.dates);
    if (dates.length === 0) return '未選特定日期';
    const formatted = dates.map(formatDateDisplay).join('、');
    return verbose ? `特定日期：${formatted}` : formatted;
  }
  const days = sortDays(slot.days);
  if (days.length === 0) return '未選星期';
  if (days.length === 1) return days[0];
  if (days.length === 7 && !verbose) return '每日（一～日）';
  if (verbose) return days.join('、');
  const shorts = days.map((d) => DAY_SHORT[DAYS_LIST.indexOf(d)]);
  return `星期${shorts.join('、')}`;
}

export function toHalfWidth(str: string): string {
  return String(str || '').replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

export function normalizeTimeString(raw: string): { ok: boolean; value: string } {
  const s = toHalfWidth(raw).trim();
  if (!s) return { ok: true, value: '' };

  let h: number | null = null;
  let m: number | null = null;

  if (/^\d{4}$/.test(s)) {
    h = parseInt(s.slice(0, 2), 10);
    m = parseInt(s.slice(2, 4), 10);
  } else if (/^\d{3}$/.test(s)) {
    h = parseInt(s.slice(0, 1), 10);
    m = parseInt(s.slice(1, 3), 10);
  } else if (/^\d{1,2}[:.]\d{1,2}(:\d{1,2})?$/.test(s)) {
    const parts = s.split(/[:.]/);
    h = parseInt(parts[0], 10);
    m = parseInt(parts[1], 10);
  } else {
    return { ok: false, value: s };
  }

  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return { ok: false, value: s };
  }
  return { ok: true, value: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

export function isValidTimeOrEmpty(val: string): boolean {
  if (!val) return true;
  return normalizeTimeString(val).ok;
}

export function timeToMinutes(t: string): number | null {
  const norm = normalizeTimeString(t);
  if (!norm.ok || !norm.value) return null;
  const [h, m] = norm.value.split(':').map(Number);
  return h * 60 + m;
}

export function getSlotErrors(slot: TimeSlot): string[] {
  const errs: string[] = [];
  if (slot.scheduleType === 'dates') {
    if (!slot.dates || slot.dates.length === 0) errs.push('請至少選擇一個特定日期');
  } else if (!slot.days || slot.days.length === 0) {
    errs.push('請至少勾選一個星期');
  }

  const endNorm = slot.noPrev ? { ok: true, value: '' } : normalizeTimeString(slot.endTime);
  if (!slot.noPrev && !endNorm.ok) {
    errs.push(`結束時間格式錯誤（${slot.endTime}），請輸入 00:00～23:59`);
  }

  const nextNorm = slot.noNext ? { ok: true, value: '' } : normalizeTimeString(slot.nextTime);
  if (!slot.noNext && !nextNorm.ok) {
    errs.push(`後續開始時間格式錯誤（${slot.nextTime}），請輸入 00:00～23:59`);
  }

  if (!slot.noPrev && !slot.noNext && endNorm.ok && nextNorm.ok && endNorm.value && nextNorm.value) {
    const a = timeToMinutes(endNorm.value);
    const b = timeToMinutes(nextNorm.value);
    if (a !== null && b !== null && a >= b) {
      errs.push(`前案結束時間（${endNorm.value}）不可晚於或等於後續開始時間（${nextNorm.value}）`);
    }
  }
  return errs;
}

function getSharedScheduleLabels(a: TimeSlot, b: TimeSlot): string[] {
  if (a.scheduleType === 'weekly' && b.scheduleType === 'weekly') {
    const daysA = sortDays(a.days);
    const daysB = new Set(sortDays(b.days));
    return daysA.filter((d) => daysB.has(d));
  }
  if (a.scheduleType === 'dates' && b.scheduleType === 'dates') {
    const datesA = sortDates(a.dates);
    const datesB = new Set(sortDates(b.dates));
    return datesA.filter((dt) => datesB.has(dt)).map(formatDateDisplay);
  }
  const weeklySlot = a.scheduleType === 'weekly' ? a : b;
  const dateSlot = a.scheduleType === 'dates' ? a : b;
  const weekSet = new Set(sortDays(weeklySlot.days));
  return sortDates(dateSlot.dates)
    .filter((dt) => weekSet.has(`星期${getDateWeekdayZh(dt)}`))
    .map(formatDateDisplay);
}

function describeSlotWindow(slot: TimeSlot): string {
  if (slot.noPrev && slot.noNext) return '全天皆無接案';
  const start = normalizeTimeString(slot.endTime);
  const startText = slot.noPrev ? '前面無接案' : start.ok && start.value ? start.value : '未填';
  const end = normalizeTimeString(slot.nextTime);
  const endText = slot.noNext ? '後面無接案' : end.ok && end.value ? end.value : '未填';
  return `${startText}～${endText}`;
}

function slotsTimeOverlap(a: TimeSlot, b: TimeSlot): boolean {
  const startA = a.noPrev ? 0 : timeToMinutes(a.endTime);
  const endA = a.noNext ? 24 * 60 : timeToMinutes(a.nextTime);
  const startB = b.noPrev ? 0 : timeToMinutes(b.endTime);
  const endB = b.noNext ? 24 * 60 : timeToMinutes(b.nextTime);

  const validRangeA = startA !== null && endA !== null && startA < endA;
  const validRangeB = startB !== null && endB !== null && startB < endB;

  if (validRangeA && validRangeB) {
    return startA < endB && startB < endA;
  }

  // Catch partial inputs immediately (e.g. Slot 1 is 12:00~14:20 and Slot 2 only has endTime 14:05)
  if (validRangeA && startB !== null && endB === null) {
    return startB >= startA && startB < endA;
  }
  if (validRangeB && startA !== null && endA === null) {
    return startA >= startB && startA < endB;
  }
  if (validRangeA && startB === null && endB !== null) {
    return endB > startA && endB <= endA;
  }
  if (validRangeB && startA === null && endA !== null) {
    return endA > startB && endA <= endB;
  }
  if (startA !== null && startB !== null && endA === null && endB === null && startA === startB) {
    return true;
  }
  return false;
}

export function detectSlotOverlaps(slots: TimeSlot[]): SlotOverlapConflict[] {
  const conflicts: SlotOverlapConflict[] = [];
  for (let i = 0; i < slots.length; i++) {
    for (let j = i + 1; j < slots.length; j++) {
      const sharedDays = getSharedScheduleLabels(slots[i], slots[j]);
      if (sharedDays.length === 0) continue;
      if (!slotsTimeOverlap(slots[i], slots[j])) continue;

      const dayText = sharedDays.join('、');
      const winA = describeSlotWindow(slots[i]);
      const winB = describeSlotWindow(slots[j]);
      conflicts.push({
        slotA: i,
        slotB: j,
        sharedDays,
        message: `時段 ${i + 1}（${winA}）與時段 ${j + 1}（${winB}）在「${dayText}」有時間重疊，請檢查前案結束與後續開始時間`,
      });
    }
  }
  return conflicts;
}

export function formatDuration(endTime: string, nextTime: string): string {
  const a = timeToMinutes(endTime);
  const b = timeToMinutes(nextTime);
  if (a === null || b === null || b <= a) return '';
  const diff = b - a;
  const hrs = Math.floor(diff / 60);
  const mins = diff % 60;
  if (hrs > 0 && mins > 0) return `空檔 ${hrs} 小時 ${mins} 分`;
  if (hrs > 0) return `空檔 ${hrs} 小時`;
  return `空檔 ${mins} 分鐘`;
}

export function normalizeSlot(s: Partial<TimeSlot> & { day?: string }): TimeSlot {
  const scheduleType = s.scheduleType === 'dates' ? 'dates' : 'weekly';
  let days: string[] = [];
  let dates: string[] = [];
  if (scheduleType === 'dates') {
    dates = sortDates(Array.isArray(s.dates) ? s.dates : []);
  } else {
    if (Array.isArray(s.days) && s.days.length > 0) days = sortDays(s.days);
    else if (s.day) {
      const normalized = normalizeDayName(s.day);
      days = DAYS_LIST.includes(normalized) ? [normalized] : ['星期一'];
    } else days = ['星期一'];
  }
  const noPrev = Boolean(s.noPrev);
  const noNext = Boolean(s.noNext);
  const endNorm = normalizeTimeString(s.endTime || '');
  const nextNorm = normalizeTimeString(s.nextTime || '');
  return {
    scheduleType,
    days,
    dates,
    noPrev,
    endTime: noPrev ? '' : endNorm.ok ? endNorm.value : '',
    endDist: noPrev ? '' : s.endDist || '',
    endRoad: noPrev ? '' : s.endRoad || '',
    noNext,
    nextTime: noNext ? '' : nextNorm.ok ? nextNorm.value : '',
    nextDist: noNext ? '' : s.nextDist || '',
    nextRoad: noNext ? '' : s.nextRoad || '',
    areas: Array.isArray(s.areas) ? Array.from(new Set(s.areas.filter(Boolean))) : [],
  };
}

export function normalizeCardData(data: Partial<CardData>): CardData {
  return {
    v: data.v || 2,
    name: String(data.name || '').trim(),
    org: String(data.org || '').trim(),
    phone: String(data.phone || '').trim(),
    tags: Array.isArray(data.tags) ? Array.from(new Set(data.tags.map(String).filter(Boolean))) : [],
    slots: Array.isArray(data.slots) ? data.slots.map((s) => normalizeSlot(s)) : [],
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function calcCRC32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isPNGSignature(u8: Uint8Array): boolean {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (u8.length < 8) return false;
  for (let i = 0; i < 8; i++) if (u8[i] !== sig[i]) return false;
  return true;
}

export function injectPngITXt(
  pngBytes: Uint8Array,
  keyword: string,
  text: string,
): Uint8Array<ArrayBuffer> {
  if (!isPNGSignature(pngBytes)) throw new Error('非有效的 PNG 檔案');
  const enc = new TextEncoder();
  const keyBytes = enc.encode(keyword);
  const textBytes = enc.encode(text);

  const chunkData = new Uint8Array(keyBytes.length + 5 + textBytes.length);
  let p = 0;
  chunkData.set(keyBytes, p);
  p += keyBytes.length;
  chunkData[p++] = 0;
  chunkData[p++] = 0;
  chunkData[p++] = 0;
  chunkData[p++] = 0;
  chunkData[p++] = 0;
  chunkData.set(textBytes, p);

  const typeAndData = new Uint8Array(4 + chunkData.length);
  typeAndData.set(enc.encode('iTXt'), 0);
  typeAndData.set(chunkData, 4);
  const crc = calcCRC32(typeAndData);

  const fullChunk = new Uint8Array(12 + chunkData.length);
  const dv = new DataView(fullChunk.buffer);
  dv.setUint32(0, chunkData.length, false);
  fullChunk.set(typeAndData, 4);
  dv.setUint32(8 + chunkData.length, crc, false);

  const srcDv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = 8;
  let iendOffset = -1;
  while (offset + 12 <= pngBytes.length) {
    const len = srcDv.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7],
    );
    if (type === 'IEND') {
      iendOffset = offset;
      break;
    }
    offset += 12 + len;
  }
  if (iendOffset < 0) throw new Error('PNG 結構不完整');

  const out = new Uint8Array(new ArrayBuffer(pngBytes.length + fullChunk.length));
  out.set(pngBytes.subarray(0, iendOffset), 0);
  out.set(fullChunk, iendOffset);
  out.set(pngBytes.subarray(iendOffset), iendOffset + fullChunk.length);
  return out;
}

export function readPngMetadata(pngBytes: Uint8Array, keyword: string): string | null {
  if (!isPNGSignature(pngBytes)) return null;
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const dec = new TextDecoder('utf-8');
  let offset = 8;
  while (offset + 12 <= pngBytes.length) {
    const len = dv.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > pngBytes.length) break;
    if (type === 'iTXt' || type === 'tEXt') {
      const chunkData = pngBytes.subarray(dataStart, dataEnd);
      const nullIdx = chunkData.indexOf(0);
      if (nullIdx > 0 && dec.decode(chunkData.subarray(0, nullIdx)) === keyword) {
        if (type === 'tEXt') return dec.decode(chunkData.subarray(nullIdx + 1));
        if (chunkData[nullIdx + 1] === 0) {
          const langNull = chunkData.indexOf(0, nullIdx + 3);
          if (langNull >= 0) {
            const transNull = chunkData.indexOf(0, langNull + 1);
            if (transNull >= 0) return dec.decode(chunkData.subarray(transNull + 1));
          }
        }
      }
    }
    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }
  return null;
}

export function encodeCardToHash(data: CardData): string {
  const json = JSON.stringify(normalizeCardData(data));
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCardFromHash(encoded: string): CardData | null {
  try {
    const pad = encoded.length % 4 === 0 ? '' : '='.repeat(4 - (encoded.length % 4));
    const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/') + pad;
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const json = new TextDecoder('utf-8').decode(bytes);
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && 'name' in parsed) {
      return normalizeCardData(parsed);
    }
    return null;
  } catch {
    return null;
  }
}

export async function parseCardImageFile(file: File): Promise<ParseCardResult> {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  if (isPNGSignature(bytes)) {
    try {
      const metaText = readPngMetadata(bytes, METADATA_KEY);
      if (metaText) {
        const parsed = JSON.parse(metaText);
        if (parsed && parsed.name !== undefined) {
          return { ok: true, source: 'metadata', data: normalizeCardData(parsed) };
        }
      }
    } catch (e) {
      console.warn('Metadata parse failed:', e);
    }
  }

  return { ok: false, reason: '讀取失敗（僅支援本網站產出的原始 PNG 名片檔，請勿經通訊軟體壓縮轉圖）' };
}
