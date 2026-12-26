import LZString from 'lz-string';
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';
import {
  DAYS_LIST,
  DAY_SHORT,
  DEFAULT_TAGS,
  JS_DAY_TO_CHINESE,
  METADATA_KEY,
  TAICHUNG_DISTRICTS,
} from '../constants';
import type { CardData, ParseCardResult, TimeSlot } from '../types';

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

  const endNorm = normalizeTimeString(slot.endTime);
  if (!endNorm.ok) errs.push(`結束時間格式錯誤（${slot.endTime}），請輸入 00:00～23:59`);

  if (!slot.noNext) {
    const nextNorm = normalizeTimeString(slot.nextTime);
    if (!nextNorm.ok) errs.push(`後續開始時間格式錯誤（${slot.nextTime}），請輸入 00:00～23:59`);
    if (endNorm.ok && nextNorm.ok && endNorm.value && nextNorm.value) {
      const a = timeToMinutes(endNorm.value);
      const b = timeToMinutes(nextNorm.value);
      if (a !== null && b !== null && a >= b) {
        errs.push(`前案結束時間（${endNorm.value}）不可晚於或等於後續開始時間（${nextNorm.value}）`);
      }
    }
  }
  return errs;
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
  const endNorm = normalizeTimeString(s.endTime || '');
  const nextNorm = normalizeTimeString(s.nextTime || '');
  return {
    scheduleType,
    days,
    dates,
    endTime: endNorm.ok ? endNorm.value : '',
    endDist: s.endDist || '',
    endRoad: s.endRoad || '',
    noNext: Boolean(s.noNext),
    nextTime: s.noNext ? '' : nextNorm.ok ? nextNorm.value : '',
    nextDist: s.noNext ? '' : s.nextDist || '',
    nextRoad: s.noNext ? '' : s.nextRoad || '',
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

export function encodeForQR(fullData: CardData): string {
  const compactTags = (fullData.tags || []).map((t) => {
    const idx = DEFAULT_TAGS.indexOf(t);
    return idx >= 0 ? idx : t;
  });
  const encodeDist = (d: string) => {
    if (!d) return '';
    const idx = TAICHUNG_DISTRICTS.indexOf(d);
    return idx >= 0 ? idx : d;
  };
  const compactSlots = (fullData.slots || []).map((s) => {
    const isDates = s.scheduleType === 'dates';
    let schedVal: string[] | number;
    if (isDates) {
      schedVal = sortDates(s.dates);
    } else {
      let mask = 0;
      (s.days || []).forEach((d) => {
        const i = DAYS_LIST.indexOf(normalizeDayName(d));
        if (i >= 0) mask |= 1 << i;
      });
      schedVal = mask;
    }
    return [
      isDates ? 1 : 0,
      schedVal,
      s.endTime || '',
      encodeDist(s.endDist),
      s.endRoad || '',
      s.noNext ? 1 : 0,
      s.noNext ? '' : s.nextTime || '',
      s.noNext ? '' : encodeDist(s.nextDist),
      s.noNext ? '' : s.nextRoad || '',
      (s.areas || []).map(encodeDist),
    ];
  });
  return (
    'CC2:' +
    LZString.compressToBase64(
      JSON.stringify([
        2,
        fullData.name || '',
        fullData.org || '',
        fullData.phone || '',
        compactTags,
        compactSlots,
      ]),
    )
  );
}

export function decodeFromQR(qrText: string): CardData | null {
  if (!qrText || typeof qrText !== 'string') return null;
  const decodeDist = (v: unknown) =>
    typeof v === 'number' ? TAICHUNG_DISTRICTS[v] || '' : String(v || '');
  const decodeTag = (v: unknown) =>
    typeof v === 'number' ? DEFAULT_TAGS[v] || '' : String(v || '');

  if (qrText.startsWith('CC2:')) {
    const jsonStr = LZString.decompressFromBase64(qrText.slice(4));
    if (!jsonStr) return null;
    const arr = JSON.parse(jsonStr);
    if (!Array.isArray(arr) || arr[0] !== 2) return null;
    return normalizeCardData({
      v: 2,
      name: String(arr[1] || ''),
      org: String(arr[2] || ''),
      phone: String(arr[3] || ''),
      tags: (arr[4] || []).map(decodeTag).filter(Boolean),
      slots: (arr[5] || []).map((s: unknown[]) => {
        const isDates = s[0] === 1;
        const days: string[] = [];
        let dates: string[] = [];
        if (isDates) {
          dates = Array.isArray(s[1]) ? (s[1] as string[]) : [];
        } else {
          const mask = Number(s[1]) || 0;
          DAYS_LIST.forEach((d, i) => {
            if (mask & (1 << i)) days.push(d);
          });
        }
        return {
          scheduleType: isDates ? 'dates' : 'weekly',
          days,
          dates,
          endTime: String(s[2] || ''),
          endDist: decodeDist(s[3]),
          endRoad: String(s[4] || ''),
          noNext: Boolean(s[5]),
          nextTime: s[5] ? '' : String(s[6] || ''),
          nextDist: s[5] ? '' : decodeDist(s[7]),
          nextRoad: s[5] ? '' : String(s[8] || ''),
          areas: Array.isArray(s[9]) ? s[9].map(decodeDist).filter(Boolean) : [],
        };
      }),
    });
  }

  if (qrText.startsWith('CC1:')) {
    const jsonStr = LZString.decompressFromBase64(qrText.slice(4));
    if (!jsonStr) return null;
    const arr = JSON.parse(jsonStr);
    if (!Array.isArray(arr) || arr[0] !== 1) return null;
    return normalizeCardData({
      v: 1,
      name: String(arr[1] || ''),
      org: String(arr[2] || ''),
      phone: String(arr[3] || ''),
      tags: (arr[4] || []).map(decodeTag).filter(Boolean),
      slots: (arr[5] || []).map((s: unknown[]) => ({
        scheduleType: 'weekly' as const,
        days: [DAYS_LIST[Number(s[0])] || '星期一'],
        dates: [],
        endTime: String(s[1] || ''),
        endDist: decodeDist(s[2]),
        endRoad: String(s[3] || ''),
        noNext: Boolean(s[4]),
        nextTime: s[4] ? '' : String(s[5] || ''),
        nextDist: s[4] ? '' : decodeDist(s[6]),
        nextRoad: s[4] ? '' : String(s[7] || ''),
        areas: Array.isArray(s[8]) ? s[8].map(decodeDist).filter(Boolean) : [],
      })),
    });
  }

  if (qrText.startsWith('{')) {
    const parsed = JSON.parse(qrText);
    if (parsed && parsed.name !== undefined) return normalizeCardData(parsed);
  }
  return null;
}

export interface QRMatrixResult {
  qr: ReturnType<typeof qrcode> | null;
  ec: 'Q' | 'M' | 'L' | null;
  ok: boolean;
}

export function createQRMatrix(text: string): QRMatrixResult {
  const levels: Array<'Q' | 'M' | 'L'> =
    text.length <= 280 ? ['Q', 'M', 'L'] : text.length <= 650 ? ['M', 'L'] : ['L'];
  for (const ec of levels) {
    try {
      const qr = qrcode(0, ec);
      qr.addData(text, 'Byte');
      qr.make();
      return { qr, ec, ok: true };
    } catch {
      // Fallback to lower EC level
    }
  }
  return { qr: null, ec: null, ok: false };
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

function loadImageFromBuffer(arrayBuffer: ArrayBuffer, mimeType: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([arrayBuffer], { type: mimeType }));
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function decodeQRFromImageMultiStage(img: HTMLImageElement): string | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const tryRegion = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    scale = 1,
    enhance = false,
  ): string | null => {
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));
    canvas.width = dw;
    canvas.height = dh;
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    const imgData = ctx.getImageData(0, 0, dw, dh);
    if (enhance) {
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 145 ? 0 : 255;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    const res = jsQR(imgData.data, dw, dh, { inversionAttempts: 'dontInvert' });
    return res ? res.data : null;
  };

  const cropSide = Math.min(w, h, Math.round(w * 0.45));
  const rx = Math.max(0, w - cropSide);
  const ry = Math.max(0, h - cropSide);

  let found = tryRegion(rx, ry, cropSide, cropSide, 1, false);
  if (found) return found;

  found = tryRegion(rx, ry, cropSide, cropSide, cropSide < 350 ? 2 : 1, true);
  if (found) return found;

  const bw = Math.round(w * 0.55);
  const bh = Math.round(h * 0.5);
  found = tryRegion(w - bw, h - bh, bw, bh, 1, false);
  if (found) return found;

  const fullScale = Math.max(w, h) > 1600 ? 1600 / Math.max(w, h) : 1;
  found = tryRegion(0, 0, w, h, fullScale, false);
  if (found) return found;

  return tryRegion(0, 0, w, h, fullScale, true);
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
      console.warn('Metadata fallback to QR:', e);
    }
  }

  try {
    const img = await loadImageFromBuffer(arrayBuffer, file.type || 'image/png');
    const qrRaw = decodeQRFromImageMultiStage(img);
    if (qrRaw) {
      const decoded = decodeFromQR(qrRaw);
      if (decoded) return { ok: true, source: 'qrcode', data: decoded };
    }
  } catch (e) {
    console.warn('QR fallback failed:', e);
  }

  return { ok: false, reason: '讀取失敗（圖片過於模糊或非本網站產出）' };
}
