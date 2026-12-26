import * as XLSX from 'xlsx';
import { CSV_HEADERS, DAYS_LIST, DAY_SHORT } from '../constants';
import type { BatchRecord, CardData } from '../types';
import {
  formatSlotSchedule,
  getLocalTodayISO,
  normalizeCardData,
  normalizeSlot,
  normalizeTimeString,
  sortDates,
  sortDays,
} from './cardCodec';

function csvEscape(val: unknown): string {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCSVFromCards(cardsList: CardData[]): string {
  const rows = [CSV_HEADERS.map(csvEscape).join(',')];
  cardsList.forEach((d) => {
    const tagsStr = (d.tags || []).join('、');
    if (!d.slots || d.slots.length === 0) {
      rows.push(
        [d.name, d.org, d.phone, tagsStr, '', '', '', '', '', '', '', '', '', '', '']
          .map(csvEscape)
          .join(','),
      );
    } else {
      d.slots.forEach((s) => {
        const isDates = s.scheduleType === 'dates';
        rows.push(
          [
            d.name,
            d.org || '',
            d.phone || '',
            tagsStr,
            isDates ? '特定日期' : '固定星期',
            isDates ? sortDates(s.dates).join('、') : sortDays(s.days).join('、'),
            s.noPrev ? '是' : '否',
            s.noPrev ? '' : s.endTime || '',
            s.noPrev ? '' : s.endDist || '',
            s.noPrev ? '' : s.endRoad || '',
            s.noNext ? '是' : '否',
            s.noNext ? '' : s.nextTime || '',
            s.noNext ? '' : s.nextDist || '',
            s.noNext ? '' : s.nextRoad || '',
            (s.areas || []).join('、'),
          ]
            .map(csvEscape)
            .join(','),
        );
      });
    }
  });
  return '\uFEFF' + rows.join('\r\n');
}

export function triggerCSVDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseCSVText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let curRow: string[] = [];
  let curVal = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        curVal += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        curVal += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      curRow.push(curVal);
      curVal = '';
    } else if (ch === '\r' && next === '\n') {
      curRow.push(curVal);
      rows.push(curRow);
      curRow = [];
      curVal = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      curRow.push(curVal);
      rows.push(curRow);
      curRow = [];
      curVal = '';
    } else {
      curVal += ch;
    }
  }
  if (curVal !== '' || curRow.length > 0) {
    curRow.push(curVal);
    rows.push(curRow);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function parseScheduleFromCSVCell(
  typeCell: string,
  schedCell: string,
): { scheduleType: 'weekly' | 'dates'; days: string[]; dates: string[] } {
  const raw = String(schedCell || '').trim();
  const tRaw = String(typeCell || '').trim();
  const dateMatches = raw.match(/\d{4}[-/]\d{1,2}[-/]\d{1,2}/g);
  if (tRaw.includes('特定') || tRaw.includes('日期') || (dateMatches && dateMatches.length > 0)) {
    const normalizedDates = (dateMatches || []).map((d) => {
      const p = d.split(/[-/]/);
      return `${p[0]}-${p[1].padStart(2, '0')}-${p[2].padStart(2, '0')}`;
    });
    return { scheduleType: 'dates', days: [], dates: sortDates(normalizedDates) };
  }

  if (/每日|每天|全週|一\s*[～~\-至到]\s*(?:每?週|星期)?[日天]/.test(raw)) {
    return { scheduleType: 'weekly', days: [...DAYS_LIST], dates: [] };
  }

  const days: string[] = [];
  const rangeRe = /([一二三四五六日天])\s*[～~\-至到]\s*(?:每?週|星期)?([一二三四五六日天])/g;
  let m: RegExpExecArray | null;
  while ((m = rangeRe.exec(raw)) !== null) {
    const a = m[1] === '天' ? '日' : m[1];
    const b = m[2] === '天' ? '日' : m[2];
    const ia = DAY_SHORT.indexOf(a);
    const ib = DAY_SHORT.indexOf(b);
    if (ia >= 0 && ib >= ia) {
      for (let k = ia; k <= ib; k++) days.push(DAYS_LIST[k]);
    }
  }

  if (days.length === 0) {
    const tokens = raw.split(/[、,，;；\s/]+/).filter(Boolean);
    tokens.forEach((tok) => {
      const clean = tok.replace(/^每?週|^星期/, '');
      if (clean === '日' || clean === '天') {
        days.push('星期日');
      } else {
        const idx = DAY_SHORT.indexOf(clean);
        if (idx >= 0) {
          days.push(DAYS_LIST[idx]);
        } else {
          for (const ch of clean) {
            const c = ch === '天' ? '日' : ch;
            const ci = DAY_SHORT.indexOf(c);
            if (ci >= 0) days.push(DAYS_LIST[ci]);
          }
        }
      }
    });
  }

  return {
    scheduleType: 'weekly',
    days: days.length > 0 ? sortDays(days) : ['星期一'],
    dates: [],
  };
}

export function parseCardsFromCSVText(text: string): CardData[] {
  const rows = parseCSVText(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const colIdx = (names: string[]) => {
    for (const n of names) {
      const i = header.findIndex((h) => h === n || h.includes(n));
      if (i >= 0) return i;
    }
    return -1;
  };
  const idxName = colIdx(['姓名']);
  if (idxName < 0) throw new Error('CSV 缺少「姓名」欄位，請確認為本系統匯出的標準格式');

  const idxOrg = colIdx(['單位名稱', '單位']);
  const idxPhone = colIdx(['聯絡電話', '電話']);
  const idxTags = colIdx(['特質標籤', '特質']);
  const idxSchedType = colIdx(['排程類型']);
  const idxSched = colIdx(['星期或特定日期', '星期', '日期']);
  const idxNoPrev = colIdx(['我前面沒有接案', '前面無接案', '無前案']);
  const idxEndTime = colIdx(['結束時間']);
  const idxEndDist = colIdx(['結束行政區']);
  const idxEndRoad = colIdx(['結束路段']);
  const idxNoNext = colIdx(['我後面沒有接案', '無後續行程', '後面無接案']);
  const idxNextTime = colIdx(['後續開始時間']);
  const idxNextDist = colIdx(['後續行政區']);
  const idxNextRoad = colIdx(['後續路段']);
  const idxAreas = colIdx(['可接案區域']);

  const splitMulti = (s: string) =>
    String(s || '')
      .split(/[、,，;；｜|]+/)
      .map((x) => x.trim())
      .filter(Boolean);

  const peopleMap = new Map<string, CardData>();

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (i: number) => (i >= 0 && i < row.length ? row[i].trim() : '');
    const name = get(idxName);
    if (!name) continue;

    if (!peopleMap.has(name)) {
      peopleMap.set(name, {
        v: 2,
        name,
        org: get(idxOrg),
        phone: get(idxPhone),
        tags: splitMulti(get(idxTags)),
        slots: [],
        updatedAt: new Date().toISOString(),
      });
    }
    const person = peopleMap.get(name)!;
    if (!person.org && get(idxOrg)) person.org = get(idxOrg);
    if (!person.phone && get(idxPhone)) person.phone = get(idxPhone);
    splitMulti(get(idxTags)).forEach((t) => {
      if (!person.tags.includes(t)) person.tags.push(t);
    });

    const schedRaw = get(idxSched);
    const noPrevRaw = get(idxNoPrev);
    const endTimeRaw = get(idxEndTime);
    const endDistRaw = get(idxEndDist);
    const areasRaw = get(idxAreas);
    const noNextRaw = get(idxNoNext);

    if (schedRaw || noPrevRaw || endTimeRaw || endDistRaw || areasRaw || noNextRaw) {
      const schedParsed = parseScheduleFromCSVCell(get(idxSchedType), schedRaw);
      const isNoPrev =
        /^(是|true|1|y|yes|我前面沒有接案|前面無接案)$/i.test(noPrevRaw) ||
        endTimeRaw.includes('前面沒有接案') ||
        endTimeRaw.includes('前面無接案');
      const isNoNext =
        /^(是|true|1|y|yes|無後續行程|我後面沒有接案|後面無接案)$/i.test(noNextRaw) ||
        get(idxNextTime).includes('無後續') ||
        get(idxNextTime).includes('後面沒有接案') ||
        get(idxNextTime).includes('後面無接案');
      const endNorm = normalizeTimeString(isNoPrev ? '' : endTimeRaw);
      const nextNorm = normalizeTimeString(isNoNext ? '' : get(idxNextTime));
      person.slots.push(
        normalizeSlot({
          scheduleType: schedParsed.scheduleType,
          days: schedParsed.days,
          dates: schedParsed.dates,
          noPrev: isNoPrev,
          endTime: endNorm.ok ? endNorm.value : '',
          endDist: isNoPrev ? '' : endDistRaw,
          endRoad: isNoPrev ? '' : get(idxEndRoad),
          noNext: isNoNext,
          nextTime: nextNorm.ok ? nextNorm.value : '',
          nextDist: isNoNext ? '' : get(idxNextDist),
          nextRoad: isNoNext ? '' : get(idxNextRoad),
          areas: splitMulti(areasRaw),
        }),
      );
    }
  }

  return Array.from(peopleMap.values()).map(normalizeCardData);
}

export function getRecordUniqueAreas(rec: BatchRecord): string[] {
  const set = new Set<string>();
  (rec.data.slots || []).forEach((s) => (s.areas || []).forEach((a) => set.add(a)));
  return Array.from(set);
}

export function exportRecordsToExcel(list: BatchRecord[], onlyFiltered: boolean): { filename: string; detailCount: number } {
  const sheet1Rows = list.map((r) => {
    const d = r.data;
    return {
      姓名: d.name,
      特質標籤: (d.tags || []).join('、'),
      可接案區域彙整: getRecordUniqueAreas(r).join('、'),
      單位名稱: d.org || '',
      聯絡電話: d.phone || '',
    };
  });

  const sheet2Rows: Array<Record<string, string>> = [];
  list.forEach((r) => {
    const d = r.data;
    const tagsStr = (d.tags || []).join('、');
    if (!d.slots || d.slots.length === 0) {
      sheet2Rows.push({
        姓名: d.name,
        特質標籤: tagsStr,
        排程類型: '',
        '星期／特定日期': '',
        '前案結束時間／前面沒有接案': '',
        結束地點: '',
        '後續開始時間／後面沒有接案': '',
        後續地點: '',
        可接案區域: '',
        單位名稱: d.org || '',
        聯絡電話: d.phone || '',
      });
    } else {
      d.slots.forEach((s) => {
        sheet2Rows.push({
          姓名: d.name,
          特質標籤: tagsStr,
          排程類型: s.scheduleType === 'dates' ? '特定日期' : '固定星期',
          '星期／特定日期': formatSlotSchedule(s, true),
          '前案結束時間／前面沒有接案': s.noPrev ? '我前面沒有接案' : s.endTime || '',
          結束地點: s.noPrev ? '' : `${s.endDist || ''}${s.endRoad || ''}`,
          '後續開始時間／後面沒有接案': s.noNext ? '我後面沒有接案' : s.nextTime || '',
          後續地點: s.noNext ? '' : `${s.nextDist || ''}${s.nextRoad || ''}`,
          可接案區域: (s.areas || []).join('、'),
          單位名稱: d.org || '',
          聯絡電話: d.phone || '',
        });
      });
    }
  });

  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet(sheet1Rows);
  ws1['!cols'] = [{ wch: 14 }, { wch: 30 }, { wch: 30 }, { wch: 20 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws1, '人員總表');

  const ws2 = XLSX.utils.json_to_sheet(sheet2Rows);
  ws2['!cols'] = [
    { wch: 14 }, { wch: 24 }, { wch: 11 }, { wch: 26 },
    { wch: 24 }, { wch: 22 }, { wch: 24 }, { wch: 22 },
    { wch: 26 }, { wch: 20 }, { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, ws2, '空檔明細');

  const stamp = getLocalTodayISO().replace(/-/g, '');
  const filename = `居服員空檔彙整_${stamp}${onlyFiltered ? '_篩選結果' : ''}.xlsx`;
  XLSX.writeFile(wb, filename);
  return { filename, detailCount: sheet2Rows.length };
}
