import {
  DAYS_LIST,
  DEFAULT_TAGS,
  LEGACY_REMOVED_DEFAULT_TAGS,
  METADATA_KEY,
  SAMPLE_CARD_DATA,
  STORAGE_AVAILABLE_TAGS,
  STORAGE_AVAILABLE_TAGS_V2,
  STORAGE_CUSTOM_TAGS,
  TAICHUNG_DISTRICTS,
  TIME_OPTIONS,
} from '../constants';
import type {
  BatchRecord,
  CardData,
  ParseLog,
  SlotOverlapConflict,
  TimeSlot,
} from '../types';
import {
  decodeCardFromHash,
  detectSlotOverlaps,
  encodeCardToHash,
  escapeHtml,
  formatDateDisplay,
  formatDuration,
  formatSlotSchedule,
  getLocalTodayISO,
  getSlotErrors,
  injectPngITXt,
  normalizeCardData,
  normalizeDayName,
  normalizeSlot,
  normalizeTimeString,
  parseCardImageFile,
  sortDates,
  sortDays,
} from '../services/cardCodec';
import { renderCaregiverCard } from '../services/cardRenderer';
import {
  buildCSVFromCards,
  exportRecordsToExcel,
  getRecordUniqueAreas,
  parseCardsFromCSVText,
  triggerCSVDownload,
} from '../services/csvExcel';

type ActiveTab = 'create' | 'batch';
type PendingOverlapAction = 'download-png' | 'preview-png-modal' | 'export-csv' | null;

interface GeneratedPngModalState {
  filename: string;
  dataUrl: string;
  blob: Blob;
  canShareFile: boolean;
}

function isLineInAppBrowser(): boolean {
  return /\bLine\//i.test(navigator.userAgent || '');
}

function isMobileOrInAppBrowser(): boolean {
  return /Line\/|FBAN|FBAV|Instagram|MicroMessenger|Android|iPhone|iPad|iPod/i.test(
    navigator.userAgent || '',
  );
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), 'image/png');
    } catch {
      resolve(null);
    }
  });
  if (blob) {
    return new Uint8Array(await blob.arrayBuffer());
  }
  // Fallback via toDataURL for mobile WebViews where toBlob may return null
  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1] || '';
  const binStr = atob(base64);
  const out = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
  return out;
}

function loadAvailableTags(): string[] {
  try {
    const rawV3 = localStorage.getItem(STORAGE_AVAILABLE_TAGS);
    if (rawV3 !== null) {
      const parsed = JSON.parse(rawV3);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map(String).filter(Boolean)));
      }
    }

    // Migrate custom tags from v2/v1 while adopting updated DEFAULT_TAGS
    const extras: string[] = [];
    const oldKnownDefaults = new Set([...DEFAULT_TAGS, ...LEGACY_REMOVED_DEFAULT_TAGS]);
    for (const key of [STORAGE_AVAILABLE_TAGS_V2, STORAGE_CUSTOM_TAGS]) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed
            .map(String)
            .filter((t) => Boolean(t) && !oldKnownDefaults.has(t))
            .forEach((t) => extras.push(t));
        }
      } catch {
        // Ignore malformed legacy storage
      }
    }

    const migrated = Array.from(new Set([...DEFAULT_TAGS, ...extras]));
    saveAvailableTags(migrated);
    return migrated;
  } catch {
    return [...DEFAULT_TAGS];
  }
}

function saveAvailableTags(tags: string[]): void {
  try {
    localStorage.setItem(STORAGE_AVAILABLE_TAGS, JSON.stringify(tags));
  } catch {
    // Ignore storage quota errors
  }
}

function deepCloneCard(data: CardData): CardData {
  return normalizeCardData({
    ...data,
    tags: [...data.tags],
    slots: data.slots.map((s) => ({
      ...s,
      days: [...s.days],
      dates: [...s.dates],
      areas: [...s.areas],
    })),
  });
}

function createEmptySlot(): TimeSlot {
  return {
    scheduleType: 'weekly',
    days: ['星期一'],
    dates: [],
    noPrev: false,
    endTime: '',
    endDist: '',
    endRoad: '',
    noNext: false,
    nextTime: '',
    nextDist: '',
    nextRoad: '',
    areas: [],
  };
}

function buildTextSummary(data: CardData): string {
  const lines: string[] = [];
  lines.push(`【居服員空檔名片】${data.name || '未填寫姓名'}`);
  if (data.org) lines.push(`單位：${data.org}`);
  if (data.phone) lines.push(`電話：${data.phone}`);
  if (data.tags.length > 0) lines.push(`特質：${data.tags.join('、')}`);
  lines.push('');
  if (data.slots.length === 0) {
    lines.push('（尚未填寫空檔時段）');
  } else {
    data.slots.forEach((s, i) => {
      const sched = formatSlotSchedule(s, true);
      const prevStr = s.noPrev
        ? '我前面沒有接案'
        : `${s.endTime || '未填時間'} ${`${s.endDist}${s.endRoad}` || '未填地點'}`;
      const nextStr = s.noNext
        ? '我後面沒有接案'
        : `${s.nextTime || '未填時間'} ${`${s.nextDist}${s.nextRoad}` || '未填地點'}`;
      const dur = !s.noPrev && !s.noNext ? formatDuration(s.endTime, s.nextTime) : '';
      lines.push(`${i + 1}. ${sched}`);
      lines.push(`   ${prevStr} ➔ ${nextStr}${dur ? `（${dur}）` : ''}`);
      if (s.areas.length > 0) lines.push(`   可接區域：${s.areas.join('、')}`);
    });
  }
  return lines.join('\n');
}

function dataIdentityKey(d: CardData): string {
  return `${d.name.trim().toLowerCase()}__${d.org.trim().toLowerCase()}__${d.phone.trim()}`;
}

function getOffsetDateISO(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function mountAppController(root: HTMLElement): void {
  let availableTags: string[] = loadAvailableTags();
  let cardData: CardData = deepCloneCard(SAMPLE_CARD_DATA);
  let lastOverlapSignature = '';
  const inLineBrowser = isLineInAppBrowser();
  const inMobileBrowser = isMobileOrInAppBrowser();
  let autoDownloadPngOnReady = false;

  // Restore card data handed off via client-side URL hash (e.g. from LINE to Safari/Chrome)
  try {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (rawHash) {
      const hashParams = new URLSearchParams(rawHash);
      const encodedCard = hashParams.get('card');
      if (encodedCard) {
        const restored = decodeCardFromHash(encodedCard);
        if (restored) {
          cardData = deepCloneCard(restored);
          if (hashParams.get('auto') === 'png' && !inLineBrowser) {
            autoDownloadPngOnReady = true;
          }
        }
      }
    }
    if (!inLineBrowser) {
      const cleanUrl = new URL(window.location.href);
      let changed = false;
      if (cleanUrl.searchParams.has('openExternalBrowser')) {
        cleanUrl.searchParams.delete('openExternalBrowser');
        changed = true;
      }
      if (cleanUrl.hash && cleanUrl.hash.includes('card=')) {
        cleanUrl.hash = '';
        changed = true;
      }
      if (changed) {
        window.history.replaceState(null, '', cleanUrl.toString());
      }
    }
  } catch {
    // Ignore URL hash parse errors
  }

  function buildExternalBrowserUrl(autoPng: boolean): string {
    const url = new URL(window.location.href);
    url.searchParams.set('openExternalBrowser', '1');
    const hashParams = new URLSearchParams();
    hashParams.set('card', encodeCardToHash(cardData));
    if (autoPng) hashParams.set('auto', 'png');
    url.hash = hashParams.toString();
    return url.toString();
  }

  // Tab 2 state
  let batchRecords: BatchRecord[] = [];
  let parseLogs: ParseLog[] = [];
  let duplicateMode: 'overwrite' | 'keep' = 'overwrite';
  let filterKeyword = '';
  let filterTag = '';
  let filterArea = '';
  let filterDay = '';
  let filterDate = '';

  // Modal state
  let pendingCSVCards: CardData[] | null = null;
  let detailRecordId: string | null = null;
  let editingTagIndex: number | null = null;
  let overlapModalConflicts: SlotOverlapConflict[] | null = null;
  let pendingOverlapAction: PendingOverlapAction = null;
  let generatedPngModal: GeneratedPngModalState | null = null;

  const previewCanvas = document.createElement('canvas');
  previewCanvas.className = 'w-full h-auto rounded-xl border border-slate-200 bg-white';

  // Build static outer shell once
  root.innerHTML = `
    ${
      inLineBrowser
        ? `
          <div id="line-browser-banner" class="bg-teal-900 text-teal-50 px-4 py-3 text-xs border-b border-teal-700">
            <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
              <div class="leading-relaxed">
                <strong>📱 LINE 內建瀏覽器限制提醒：</strong>LINE 內建瀏覽器會封鎖檔案下載與長按存圖，請點右側按鈕切換至 <strong>Chrome／Safari</strong> 開啟（會自動保留您目前填寫的資料）。
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button id="btn-open-external-banner" type="button" class="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black whitespace-nowrap">🚀 用外部瀏覽器開啟</button>
                <button id="btn-copy-page-url" type="button" class="px-2.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-600 text-white font-bold whitespace-nowrap">複製含資料網址</button>
              </div>
            </div>
          </div>
        `
        : ''
    }
    <div class="workspace-shell">
      <header class="bg-white border-b border-slate-200 shadow-xs shrink-0">
        <div class="max-w-7xl mx-auto px-4 py-3 flex flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="text-lg sm:text-xl font-black text-slate-900 tracking-tight flex items-center gap-2">
                <span class="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-teal-700 text-white text-base">居</span>
                居服員空檔名片產生與彙整系統
              </h1>
              <p class="text-xs text-slate-500 mt-0.5">
                PNG 空檔名片產生（含時段重疊提醒）｜批次彙整 Excel / CSV
              </p>
            </div>
          </div>
          <nav class="flex flex-wrap gap-2" id="main-tabs">
            <button data-tab="create" type="button" class="px-4 py-2 rounded-lg text-sm font-bold transition tab-active">1. 產出名片</button>
            <button data-tab="batch" type="button" class="px-4 py-2 rounded-lg text-sm font-bold transition tab-inactive">
              2. 上傳名片彙整 Excel <span id="batch-count-badge" class="ml-1 inline-block px-1.5 py-0.5 text-[11px] rounded-full bg-slate-200 text-slate-700">0</span>
            </button>
          </nav>
        </div>
      </header>

      <main class="workspace-scroll">
        <div class="max-w-7xl mx-auto px-4 py-5 pb-20">
          <section id="tab-create"></section>
          <section id="tab-batch" class="hidden"></section>
        </div>
      </main>
    </div>

    <div id="modal-container" class="pointer-events-auto"></div>
    <div id="toast-container" class="fixed bottom-5 right-5 z-[60] flex flex-col gap-2 max-w-md pointer-events-none"></div>

    <input id="input-import-card-img" type="file" accept=".png,image/png" class="hidden" />
    <input id="input-import-single-csv" type="file" accept=".csv,text/csv" class="hidden" />
    <input id="input-batch-files" type="file" multiple accept=".png,.csv,image/png,text/csv" class="hidden" />
  `;

  const tabCreateEl = root.querySelector<HTMLElement>('#tab-create')!;
  const tabBatchEl = root.querySelector<HTMLElement>('#tab-batch')!;
  const batchCountBadge = root.querySelector<HTMLElement>('#batch-count-badge')!;
  const modalContainer = root.querySelector<HTMLElement>('#modal-container')!;
  const toastContainer = root.querySelector<HTMLElement>('#toast-container')!;

  const inputImportCardImg = root.querySelector<HTMLInputElement>('#input-import-card-img')!;
  const inputImportSingleCSV = root.querySelector<HTMLInputElement>('#input-import-single-csv')!;
  const inputBatchFiles = root.querySelector<HTMLInputElement>('#input-batch-files')!;

  root.querySelector('#btn-open-external-banner')?.addEventListener('click', () => {
    window.location.href = buildExternalBrowserUrl(false);
  });

  root.querySelector('#btn-copy-page-url')?.addEventListener('click', async () => {
    const extUrl = buildExternalBrowserUrl(true);
    try {
      await navigator.clipboard.writeText(extUrl);
      showToast('已複製含您已填資料的網址，貼到 Chrome 或 Safari 即可直接下載 PNG', 'success', 4500);
    } catch {
      showToast('請點選 LINE 選單「以預設瀏覽器開啟」', 'info', 4000);
    }
  });

  function showToast(
    message: string,
    type: 'success' | 'warn' | 'error' | 'info' = 'info',
    durationMs = 3200,
  ): void {
    const colors: Record<string, string> = {
      success: 'bg-emerald-700 text-white border-emerald-500',
      warn: 'bg-amber-600 text-white border-amber-400',
      error: 'bg-rose-700 text-white border-rose-500',
      info: 'bg-slate-800 text-white border-slate-600',
    };
    const el = document.createElement('div');
    el.className = `px-4 py-2.5 rounded-lg border shadow-lg text-sm font-bold leading-snug transition-opacity duration-300 ${colors[type]}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 320);
    }, durationMs);
  }

  function updateBatchBadge(): void {
    batchCountBadge.textContent = String(batchRecords.length);
  }

  function updatePreviewCanvas(): void {
    renderCaregiverCard(previewCanvas, cardData);
  }

  function notifyIfOverlapsChanged(forceToast = false): SlotOverlapConflict[] {
    const conflicts = detectSlotOverlaps(cardData.slots);
    const sig = conflicts.map((c) => `${c.slotA}-${c.slotB}:${c.message}`).join('|');
    if (conflicts.length > 0 && (forceToast || sig !== lastOverlapSignature)) {
      showToast(`⚠️ 時段重疊提醒：${conflicts[0].message}`, 'warn', 5200);
    }
    lastOverlapSignature = sig;
    return conflicts;
  }

  function triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function buildFinalPngPackage(): Promise<GeneratedPngModalState> {
    if (document.fonts && document.fonts.ready) {
      try {
        await document.fonts.ready;
      } catch {
        // Ignore font wait failure
      }
    }
    updatePreviewCanvas();
    const rawBytes = await canvasToPngBytes(previewCanvas);
    const payloadObj = normalizeCardData({ ...cardData, updatedAt: new Date().toISOString() });
    const injected = injectPngITXt(rawBytes, METADATA_KEY, JSON.stringify(payloadObj));
    const blob = new Blob([injected], { type: 'image/png' });
    const dataUrl = `data:image/png;base64,${uint8ToBase64(injected)}`;
    const filename = `${cardData.name.trim()}_空檔名片.png`;

    let canShareFile = false;
    try {
      if (typeof navigator.canShare === 'function' && typeof File === 'function') {
        const testFile = new File([blob], filename, { type: 'image/png' });
        canShareFile = navigator.canShare({ files: [testFile] });
      }
    } catch {
      canShareFile = false;
    }

    return { filename, dataUrl, blob, canShareFile };
  }

  async function executeDownloadPng(forceOpenModal = false): Promise<void> {
    try {
      const pkg = await buildFinalPngPackage();
      if (inLineBrowser) {
        generatedPngModal = pkg;
        renderModals();
        showToast('LINE 內建瀏覽器封鎖直接下載，請點選「用 Chrome／Safari 開啟並下載」', 'warn', 5000);
        return;
      }
      if (inMobileBrowser) {
        // Trigger direct download AND show modal (for Safari Share Sheet / long-press fallback)
        triggerBlobDownload(pkg.blob, pkg.filename);
        generatedPngModal = pkg;
        renderModals();
        showToast('已開始下載 PNG；若手機未自動存檔，可長按下方圖片或點選分享儲存', 'success', 4500);
        return;
      }
      if (forceOpenModal) {
        generatedPngModal = pkg;
        renderModals();
        showToast('已產生 PNG 名片圖片', 'success');
        return;
      }
      triggerBlobDownload(pkg.blob, pkg.filename);
      showToast(`已下載「${pkg.filename}」`, 'success');
    } catch (err) {
      console.error(err);
      showToast('產生 PNG 名片失敗，請稍後再試', 'error');
    }
  }

  function executeExportSingleCsv(): void {
    const csv = buildCSVFromCards([cardData]);
    triggerCSVDownload(csv, `${cardData.name.trim()}_空檔名片.csv`);
    showToast('已匯出 CSV 檔案', 'success');
  }

  function switchTab(next: ActiveTab): void {
    root.querySelectorAll<HTMLButtonElement>('#main-tabs button[data-tab]').forEach((btn) => {
      const isActive = btn.dataset.tab === next;
      btn.className = `px-4 py-2 rounded-lg text-sm font-bold transition ${isActive ? 'tab-active' : 'tab-inactive'}`;
    });
    tabCreateEl.classList.toggle('hidden', next !== 'create');
    tabBatchEl.classList.toggle('hidden', next !== 'batch');

    if (next === 'create') {
      updatePreviewCanvas();
    } else if (next === 'batch') {
      renderBatchTab();
    }
  }

  root.querySelectorAll<HTMLButtonElement>('#main-tabs button[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tab as ActiveTab;
      if (t) switchTab(t);
    });
  });

  function getAllDisplayTags(): string[] {
    const imported = cardData.tags.filter((t) => !availableTags.includes(t));
    return [...availableTags, ...imported];
  }

  function hasMissingDefaultTags(): boolean {
    return DEFAULT_TAGS.some((t) => !availableTags.includes(t));
  }

  function getDistrictOptions(selected: string): string {
    const list = [...TAICHUNG_DISTRICTS];
    if (selected && !list.includes(selected)) list.unshift(selected);
    return (
      `<option value="">（可空白／選行政區）</option>` +
      list.map((d) => `<option value="${escapeHtml(d)}"${d === selected ? ' selected' : ''}>${escapeHtml(d)}</option>`).join('')
    );
  }

  function getTimeSelectOptions(selected: string): string {
    return (
      `<option value="">選擇時間</option>` +
      TIME_OPTIONS.map((t) => `<option value="${t}"${t === selected ? ' selected' : ''}>${t}</option>`).join('')
    );
  }

  function renderCreateTab(checkOverlapToast = false): void {
    const allTags = getAllDisplayTags();
    const todayISO = getLocalTodayISO();
    const overlapConflicts = checkOverlapToast
      ? notifyIfOverlapsChanged(false)
      : detectSlotOverlaps(cardData.slots);

    const overlapsBySlot = new Map<number, SlotOverlapConflict[]>();
    overlapConflicts.forEach((c) => {
      overlapsBySlot.set(c.slotA, [...(overlapsBySlot.get(c.slotA) || []), c]);
      overlapsBySlot.set(c.slotB, [...(overlapsBySlot.get(c.slotB) || []), c]);
    });

    const slotsHtml = cardData.slots
      .map((slot, idx) => {
        const errs = getSlotErrors(slot);
        const slotOverlaps = overlapsBySlot.get(idx) || [];
        const isDates = slot.scheduleType === 'dates';
        const nonTaichungAreas = slot.areas.filter((a) => !TAICHUNG_DISTRICTS.includes(a));
        const orderedAreas = [...nonTaichungAreas, ...TAICHUNG_DISTRICTS];

        return `
          <div class="rounded-xl border ${slotOverlaps.length > 0 ? 'border-amber-400 bg-amber-50/40 ring-1 ring-amber-300' : 'border-slate-200 bg-slate-50/70'} p-4 space-y-3" data-slot-idx="${idx}">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-md text-xs font-black text-white ${isDates ? 'bg-indigo-700' : 'bg-teal-700'}">時段 ${idx + 1}</span>
                <div class="inline-flex rounded-lg border border-slate-300 bg-white overflow-hidden text-xs font-bold">
                  <button type="button" data-action="slot-type" data-idx="${idx}" data-type="weekly" class="px-2.5 py-1 ${!isDates ? 'bg-teal-700 text-white' : 'text-slate-600 hover:bg-slate-100'}">固定星期</button>
                  <button type="button" data-action="slot-type" data-idx="${idx}" data-type="dates" class="px-2.5 py-1 ${isDates ? 'bg-indigo-700 text-white' : 'text-slate-600 hover:bg-slate-100'}">特定日期</button>
                </div>
                ${
                  slotOverlaps.length > 0
                    ? `<span class="px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 text-[11px] font-black">⚠️ 時段重疊</span>`
                    : ''
                }
              </div>
              <div class="flex items-center gap-1.5">
                <button type="button" data-action="slot-duplicate" data-idx="${idx}" class="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-100">複製</button>
                <button type="button" data-action="slot-delete" data-idx="${idx}" class="px-2.5 py-1 rounded-md border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 hover:bg-rose-100">刪除</button>
              </div>
            </div>

            ${
              !isDates
                ? `
                  <div class="space-y-2">
                    <div class="flex flex-wrap items-center gap-1.5 text-xs">
                      <span class="font-bold text-slate-600 mr-1">快捷：</span>
                      <button type="button" data-action="day-preset" data-idx="${idx}" data-preset="weekdays" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-teal-50 text-slate-700 font-medium">平日一到五</button>
                      <button type="button" data-action="day-preset" data-idx="${idx}" data-preset="mwf" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-teal-50 text-slate-700 font-medium">一三五</button>
                      <button type="button" data-action="day-preset" data-idx="${idx}" data-preset="tt" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-teal-50 text-slate-700 font-medium">二四</button>
                      <button type="button" data-action="day-preset" data-idx="${idx}" data-preset="weekend" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-teal-50 text-slate-700 font-medium">六、日</button>
                      <button type="button" data-action="day-preset" data-idx="${idx}" data-preset="all" class="px-2 py-0.5 rounded bg-white border border-slate-300 hover:bg-teal-50 text-slate-700 font-medium">全選</button>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      ${DAYS_LIST.map((day) => {
                        const checked = slot.days.includes(day);
                        return `
                          <button type="button" data-action="toggle-day" data-idx="${idx}" data-day="${day}"
                            class="px-3 py-1.5 rounded-lg text-xs font-bold border transition ${
                              checked
                                ? 'bg-teal-700 text-white border-teal-700'
                                : 'bg-white text-slate-700 border-slate-300 hover:border-teal-400'
                            }">
                            ${day}
                          </button>
                        `;
                      }).join('')}
                    </div>
                  </div>
                `
                : `
                  <div class="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 space-y-2.5">
                    <div class="text-xs font-bold text-indigo-900">📅 選擇特定日期（可選多天，選擇後會自動加入）</div>
                    <div class="flex flex-wrap items-center gap-2">
                      <input type="date" id="slot-date-picker-${idx}" data-date-picker="${idx}" value="${todayISO}" class="px-3 py-1.5 rounded-lg border border-indigo-300 bg-white text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                      <button type="button" data-action="add-date" data-idx="${idx}" class="px-3 py-1.5 rounded-lg bg-indigo-700 text-white text-xs font-bold hover:bg-indigo-800">+ 新增日期</button>
                      <div class="flex items-center gap-1 text-xs">
                        <button type="button" data-action="quick-date" data-idx="${idx}" data-offset="0" class="px-2 py-1 rounded bg-white border border-indigo-200 text-indigo-800 font-bold hover:bg-indigo-100">今天</button>
                        <button type="button" data-action="quick-date" data-idx="${idx}" data-offset="1" class="px-2 py-1 rounded bg-white border border-indigo-200 text-indigo-800 font-bold hover:bg-indigo-100">明天</button>
                        <button type="button" data-action="quick-date" data-idx="${idx}" data-offset="2" class="px-2 py-1 rounded bg-white border border-indigo-200 text-indigo-800 font-bold hover:bg-indigo-100">後天</button>
                      </div>
                    </div>
                    <div class="flex flex-wrap gap-1.5 pt-0.5">
                      ${
                        slot.dates.length === 0
                          ? `<span class="text-xs text-rose-600 font-bold">尚未新增特定日期，請使用上方日曆選擇</span>`
                          : sortDates(slot.dates)
                              .map(
                                (dt) => `
                                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-indigo-300 text-indigo-900 text-xs font-bold shadow-2xs">
                                  ${formatDateDisplay(dt)}
                                  <button type="button" data-action="remove-date" data-idx="${idx}" data-date="${dt}" aria-label="移除日期" class="text-indigo-400 hover:text-rose-600 font-black leading-none">×</button>
                                </span>
                              `,
                              )
                              .join('')
                      }
                    </div>
                  </div>
                `
            }

            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div class="rounded-lg border ${slot.noPrev ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'} p-3 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-black text-slate-700">前案結束</span>
                  <label class="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 cursor-pointer">
                    <input type="checkbox" data-slot-check="noPrev" data-idx="${idx}" ${slot.noPrev ? 'checked' : ''} class="rounded border-slate-300 text-emerald-700" />
                    我前面沒有接案
                  </label>
                </div>
                <div class="grid grid-cols-2 gap-2 ${slot.noPrev ? 'opacity-45 pointer-events-none' : ''}">
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">直接輸入（如 1420）</label>
                    <input type="text" maxlength="10" data-slot-field="endTime" data-idx="${idx}" value="${escapeHtml(slot.endTime)}" placeholder="12:00" ${slot.noPrev ? 'disabled' : ''}
                      class="w-full px-2.5 py-1.5 rounded-md border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-500" />
                  </div>
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">5 分鐘快選</label>
                    <select data-slot-select-time="endTime" data-idx="${idx}" ${slot.noPrev ? 'disabled' : ''} class="w-full px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                      ${getTimeSelectOptions(slot.endTime)}
                    </select>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2 ${slot.noPrev ? 'opacity-45 pointer-events-none' : ''}">
                  <select data-slot-field="endDist" data-idx="${idx}" ${slot.noPrev ? 'disabled' : ''} class="px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                    ${getDistrictOptions(slot.endDist)}
                  </select>
                  <input type="text" data-slot-field="endRoad" data-idx="${idx}" value="${escapeHtml(slot.endRoad)}" placeholder="路段（選填，如中山路）" ${slot.noPrev ? 'disabled' : ''}
                    class="px-2.5 py-1.5 rounded-md border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
                </div>
              </div>

              <div class="rounded-lg border ${slot.noNext ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'} p-3 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-black text-slate-700">後續開始</span>
                  <label class="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 cursor-pointer">
                    <input type="checkbox" data-slot-check="noNext" data-idx="${idx}" ${slot.noNext ? 'checked' : ''} class="rounded border-slate-300 text-emerald-700" />
                    我後面沒有接案
                  </label>
                </div>
                <div class="grid grid-cols-2 gap-2 ${slot.noNext ? 'opacity-45 pointer-events-none' : ''}">
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">直接輸入（如 1525）</label>
                    <input type="text" maxlength="10" data-slot-field="nextTime" data-idx="${idx}" value="${escapeHtml(slot.nextTime)}" placeholder="14:20" ${slot.noNext ? 'disabled' : ''}
                      class="w-full px-2.5 py-1.5 rounded-md border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-500" />
                  </div>
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">5 分鐘快選</label>
                    <select data-slot-select-time="nextTime" data-idx="${idx}" ${slot.noNext ? 'disabled' : ''} class="w-full px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                      ${getTimeSelectOptions(slot.nextTime)}
                    </select>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2 ${slot.noNext ? 'opacity-45 pointer-events-none' : ''}">
                  <select data-slot-field="nextDist" data-idx="${idx}" ${slot.noNext ? 'disabled' : ''} class="px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                    ${getDistrictOptions(slot.nextDist)}
                  </select>
                  <input type="text" data-slot-field="nextRoad" data-idx="${idx}" value="${escapeHtml(slot.nextRoad)}" placeholder="路段（選填，如成功路）" ${slot.noNext ? 'disabled' : ''}
                    class="px-2.5 py-1.5 rounded-md border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
                </div>
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="text-xs font-bold text-slate-700">可接案區域（可複選，已選 ${slot.areas.length} 區）</span>
                ${
                  slot.areas.length > 0
                    ? `<button type="button" data-action="clear-areas" data-idx="${idx}" class="text-[11px] text-slate-500 hover:text-rose-600 font-bold">清除此列區域</button>`
                    : ''
                }
              </div>
              <div class="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-2 rounded-lg border border-slate-200 bg-white">
                ${orderedAreas
                  .map((dist) => {
                    const selected = slot.areas.includes(dist);
                    const isCustomDist = !TAICHUNG_DISTRICTS.includes(dist);
                    return `
                      <button type="button" data-action="toggle-area" data-idx="${idx}" data-area="${escapeHtml(dist)}"
                        class="px-2.5 py-1 rounded-md text-xs font-bold border transition ${
                          selected
                            ? 'bg-amber-100 text-amber-900 border-amber-400'
                            : isCustomDist
                              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-amber-300'
                        }">
                        ${escapeHtml(dist)}
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>

            ${
              errs.length > 0
                ? `<div class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 space-y-0.5">${errs.map((e) => `<div>• ${escapeHtml(e)}</div>`).join('')}</div>`
                : ''
            }
            ${
              slotOverlaps.length > 0
                ? `<div class="rounded-lg border border-amber-300 bg-amber-100/80 px-3 py-2 text-xs font-bold text-amber-950 space-y-0.5">${slotOverlaps.map((c) => `<div>⚠️ ${escapeHtml(c.message)}</div>`).join('')}</div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    tabCreateEl.innerHTML = `
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div class="xl:col-span-7 space-y-4">
          <div class="bg-white rounded-xl border border-slate-200 p-3 flex flex-wrap items-center gap-2 shadow-xs">
            <button type="button" id="btn-import-card-img" class="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-200">匯入舊名片圖檔</button>
            <button type="button" id="btn-import-single-csv" class="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-200">匯入 CSV</button>
            <button type="button" id="btn-export-single-csv" class="px-3 py-1.5 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-800 hover:bg-slate-200">匯出此筆 CSV</button>
            <button type="button" id="btn-load-sample" class="px-3 py-1.5 rounded-lg bg-teal-50 border border-teal-200 text-xs font-bold text-teal-800 hover:bg-teal-100">載入範例（王大寶）</button>
            <button type="button" id="btn-reset-empty" class="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700 hover:bg-rose-100 ml-auto">清空重填</button>
          </div>

          <section class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <h2 class="text-sm font-black text-slate-900 border-l-4 border-teal-600 pl-2.5">基本資料</h2>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">姓名 <span class="text-rose-600">*</span></label>
                <input id="field-name" type="text" value="${escapeHtml(cardData.name)}" placeholder="例如：王大寶"
                  class="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
              </div>
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">單位名稱（選填）</label>
                <input id="field-org" type="text" value="${escapeHtml(cardData.org)}" placeholder="例如：安康居家長照機構"
                  class="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
              </div>
              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">聯絡電話（選填）</label>
                <input id="field-phone" type="tel" value="${escapeHtml(cardData.phone)}" placeholder="例如：0912-345-678"
                  class="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
              </div>
            </div>
          </section>

          <section class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-sm font-black text-slate-900 border-l-4 border-teal-600 pl-2.5">特質標籤（已選 ${cardData.tags.length} 項）</h2>
              <div class="flex items-center gap-2">
                ${
                  hasMissingDefaultTags()
                    ? `<button id="btn-restore-default-tags" type="button" class="text-[11px] font-bold text-teal-700 hover:underline">還原預設標籤</button>`
                    : ''
                }
                <span class="text-[11px] text-slate-500">所有標籤皆可編輯或刪除，自動儲存在本機</span>
              </div>
            </div>
            <div class="flex flex-wrap gap-2">
              ${
                allTags.length === 0
                  ? `<span class="text-xs text-slate-400">目前無標籤，請由下方新增或點擊「還原預設標籤」</span>`
                  : allTags
                      .map((tag) => {
                        const selected = cardData.tags.includes(tag);
                        const availIdx = availableTags.indexOf(tag);
                        return `
                          <div class="inline-flex items-center rounded-full border ${
                            selected
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-slate-50 text-slate-700 border-slate-300'
                          } overflow-hidden">
                            <button type="button" data-action="toggle-tag" data-tag="${escapeHtml(tag)}" class="px-3 py-1 text-xs font-bold hover:opacity-90">
                              ${escapeHtml(tag)}
                            </button>
                            ${
                              availIdx >= 0
                                ? `
                                  <button type="button" data-action="edit-tag" data-tidx="${availIdx}" title="編輯標籤" class="px-1.5 py-1 text-[11px] opacity-80 hover:opacity-100 border-l ${selected ? 'border-teal-500' : 'border-slate-300'}">✎</button>
                                  <button type="button" data-action="delete-tag" data-tidx="${availIdx}" title="刪除標籤" class="px-1.5 py-1 text-[11px] opacity-80 hover:opacity-100 hover:text-rose-400">×</button>
                                `
                                : `
                                  <button type="button" data-action="remove-imported-tag" data-tag="${escapeHtml(tag)}" title="移除標籤" class="px-1.5 py-1 text-[11px] opacity-80 hover:opacity-100 hover:text-rose-400 border-l ${selected ? 'border-teal-500' : 'border-slate-300'}">×</button>
                                `
                            }
                          </div>
                        `;
                      })
                      .join('')
              }
            </div>
            <div class="flex flex-wrap gap-2 pt-1">
              <input id="input-new-tag" type="text" placeholder="新增自訂標籤（例如：會開手排車）"
                class="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
              <button id="btn-add-tag" type="button" class="px-4 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-bold hover:bg-slate-900">+ 新增標籤</button>
            </div>
          </section>

          <section class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-black text-slate-900 border-l-4 border-teal-600 pl-2.5">有空時間時段（共 ${cardData.slots.length} 筆）</h2>
              <button id="btn-add-slot" type="button" class="px-3.5 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800">+ 新增時段</button>
            </div>
            ${
              overlapConflicts.length > 0
                ? `
                  <div class="rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                    <div class="font-black text-amber-900">⚠️ 偵測到 ${overlapConflicts.length} 處時段重疊，請檢查並修正時間：</div>
                    ${overlapConflicts.map((c) => `<div class="font-medium">• ${escapeHtml(c.message)}</div>`).join('')}
                  </div>
                `
                : ''
            }
            <div class="space-y-3">
              ${
                cardData.slots.length === 0
                  ? `<div class="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-8 text-center text-sm text-slate-500">尚未新增空檔時段，點擊上方「+ 新增時段」開始建立。</div>`
                  : slotsHtml
              }
            </div>
          </section>
        </div>

        <aside class="xl:col-span-5 xl:sticky xl:top-4 space-y-3">
          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-black text-slate-900">即時名片預覽（1200px 高解析度）</h2>
            </div>
            <div class="preview-canvas-wrap" id="preview-mount"></div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button id="btn-download-png" type="button" class="px-4 py-2.5 rounded-lg bg-teal-700 text-white text-sm font-bold hover:bg-teal-800 shadow-sm">
                ${inLineBrowser || inMobileBrowser ? '🖼 產生 PNG 名片圖片' : '⬇ 下載 PNG 名片'}
              </button>
              <button id="btn-copy-summary" type="button" class="px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold hover:bg-slate-900 shadow-sm">📋 複製純文字摘要</button>
            </div>
            ${
              !(inLineBrowser || inMobileBrowser)
                ? `<button id="btn-open-png-modal" type="button" class="w-full px-3 py-2 rounded-lg border border-teal-200 bg-teal-50 text-teal-800 text-xs font-bold hover:bg-teal-100">🖼 產生可右鍵／長按儲存的圖片（LINE／手機相容模式）</button>`
                : ''
            }
            <p class="text-[11px] leading-relaxed text-slate-500">
              💡 若在 <strong>LINE 內建瀏覽器</strong>開啟，點擊上方按鈕會直接產生名片圖檔供您<strong>長按圖片存到相簿</strong>或透過系統分享；電腦版則直接下載含內嵌 Metadata 的原始 PNG 檔。
            </p>
          </div>
        </aside>
      </div>
    `;

    tabCreateEl.querySelector('#preview-mount')?.appendChild(previewCanvas);
    updatePreviewCanvas();
    bindCreateTabEvents();
  }

  function validateBeforePngAction(nameInput: HTMLInputElement | null, action: 'download-png' | 'preview-png-modal'): void {
    if (!cardData.name.trim()) {
      showToast('請先填寫必填欄位「姓名」', 'error');
      nameInput?.focus();
      return;
    }
    for (let i = 0; i < cardData.slots.length; i++) {
      const errs = getSlotErrors(cardData.slots[i]);
      if (errs.length > 0) {
        showToast(`時段 ${i + 1} 有誤：${errs[0]}`, 'error');
        return;
      }
    }
    const conflicts = detectSlotOverlaps(cardData.slots);
    if (conflicts.length > 0) {
      overlapModalConflicts = conflicts;
      pendingOverlapAction = action;
      renderModals();
      return;
    }
    void executeDownloadPng(action === 'preview-png-modal');
  }

  function bindCreateTabEvents(): void {
    tabCreateEl.querySelector('#btn-import-card-img')?.addEventListener('click', () => {
      inputImportCardImg.value = '';
      inputImportCardImg.click();
    });

    tabCreateEl.querySelector('#btn-import-single-csv')?.addEventListener('click', () => {
      inputImportSingleCSV.value = '';
      inputImportSingleCSV.click();
    });

    tabCreateEl.querySelector('#btn-export-single-csv')?.addEventListener('click', () => {
      if (!cardData.name.trim()) {
        showToast('請先填寫姓名再匯出 CSV', 'warn');
        return;
      }
      const conflicts = detectSlotOverlaps(cardData.slots);
      if (conflicts.length > 0) {
        overlapModalConflicts = conflicts;
        pendingOverlapAction = 'export-csv';
        renderModals();
        return;
      }
      executeExportSingleCsv();
    });

    tabCreateEl.querySelector('#btn-load-sample')?.addEventListener('click', () => {
      cardData = deepCloneCard(SAMPLE_CARD_DATA);
      renderCreateTab(true);
      showToast('已載入「王大寶」範例資料', 'info');
    });

    tabCreateEl.querySelector('#btn-reset-empty')?.addEventListener('click', () => {
      cardData = { v: 2, name: '', org: '', phone: '', tags: [], slots: [createEmptySlot()] };
      lastOverlapSignature = '';
      renderCreateTab(false);
      showToast('已清空表單', 'info');
    });

    tabCreateEl.querySelector('#btn-restore-default-tags')?.addEventListener('click', () => {
      availableTags = Array.from(new Set([...DEFAULT_TAGS, ...availableTags]));
      saveAvailableTags(availableTags);
      renderCreateTab(false);
      showToast('已還原全部預設標籤', 'success');
    });

    // Basic fields
    const nameInput = tabCreateEl.querySelector<HTMLInputElement>('#field-name');
    const orgInput = tabCreateEl.querySelector<HTMLInputElement>('#field-org');
    const phoneInput = tabCreateEl.querySelector<HTMLInputElement>('#field-phone');
    nameInput?.addEventListener('input', () => {
      cardData.name = nameInput.value;
      updatePreviewCanvas();
    });
    orgInput?.addEventListener('input', () => {
      cardData.org = orgInput.value;
      updatePreviewCanvas();
    });
    phoneInput?.addEventListener('input', () => {
      cardData.phone = phoneInput.value;
      updatePreviewCanvas();
    });

    // Add tag
    const newTagInput = tabCreateEl.querySelector<HTMLInputElement>('#input-new-tag');
    const handleAddTag = () => {
      const val = (newTagInput?.value || '').trim();
      if (!val) return;
      const existing = getAllDisplayTags();
      if (existing.includes(val)) {
        showToast(`標籤「${val}」已存在，請勿重複新增`, 'warn');
        return;
      }
      availableTags.push(val);
      saveAvailableTags(availableTags);
      cardData.tags.push(val);
      renderCreateTab(false);
      showToast(`已新增並勾選標籤「${val}」`, 'success');
    };
    tabCreateEl.querySelector('#btn-add-tag')?.addEventListener('click', handleAddTag);
    newTagInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddTag();
      }
    });

    // Add slot
    tabCreateEl.querySelector('#btn-add-slot')?.addEventListener('click', () => {
      cardData.slots.push(createEmptySlot());
      renderCreateTab(true);
    });

    // Download / Generate PNG
    tabCreateEl.querySelector('#btn-download-png')?.addEventListener('click', () => {
      validateBeforePngAction(nameInput, 'download-png');
    });

    tabCreateEl.querySelector('#btn-open-png-modal')?.addEventListener('click', () => {
      validateBeforePngAction(nameInput, 'preview-png-modal');
    });

    // Copy summary
    tabCreateEl.querySelector('#btn-copy-summary')?.addEventListener('click', async () => {
      const txt = buildTextSummary(cardData);
      try {
        await navigator.clipboard.writeText(txt);
        showToast('已複製純文字摘要，可直接貼到 LINE 群組', 'success');
      } catch {
        showToast('瀏覽器阻擋剪貼簿，請手動選取複製', 'warn');
      }
    });

    // Delegated actions inside Tab 1
    tabCreateEl.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      el.addEventListener('click', () => {
        const action = el.dataset.action;
        const idx = Number(el.dataset.idx);
        if (action === 'toggle-tag') {
          const tag = el.dataset.tag || '';
          if (cardData.tags.includes(tag)) {
            cardData.tags = cardData.tags.filter((t) => t !== tag);
          } else {
            cardData.tags.push(tag);
          }
          renderCreateTab(false);
        } else if (action === 'edit-tag') {
          editingTagIndex = Number(el.dataset.tidx);
          renderModals();
        } else if (action === 'delete-tag') {
          const tidx = Number(el.dataset.tidx);
          const removed = availableTags[tidx];
          if (removed === undefined) return;
          availableTags.splice(tidx, 1);
          saveAvailableTags(availableTags);
          cardData.tags = cardData.tags.filter((t) => t !== removed);
          renderCreateTab(false);
          showToast(`已刪除標籤「${removed}」`, 'info');
        } else if (action === 'remove-imported-tag') {
          const tag = el.dataset.tag || '';
          cardData.tags = cardData.tags.filter((t) => t !== tag);
          renderCreateTab(false);
          showToast(`已移除標籤「${tag}」`, 'info');
        } else if (action === 'slot-type') {
          const t = el.dataset.type === 'dates' ? 'dates' : 'weekly';
          cardData.slots[idx].scheduleType = t;
          if (t === 'dates' && cardData.slots[idx].dates.length === 0) {
            cardData.slots[idx].dates = [getLocalTodayISO()];
          } else if (t === 'weekly' && cardData.slots[idx].days.length === 0) {
            cardData.slots[idx].days = ['星期一'];
          }
          renderCreateTab(true);
        } else if (action === 'slot-duplicate') {
          const copy = normalizeSlot(cardData.slots[idx]);
          cardData.slots.splice(idx + 1, 0, copy);
          renderCreateTab(true);
        } else if (action === 'slot-delete') {
          cardData.slots.splice(idx, 1);
          renderCreateTab(true);
        } else if (action === 'toggle-day') {
          const day = el.dataset.day || '';
          const arr = cardData.slots[idx].days;
          cardData.slots[idx].days = arr.includes(day)
            ? arr.filter((d) => d !== day)
            : sortDays([...arr, day]);
          renderCreateTab(true);
        } else if (action === 'day-preset') {
          const p = el.dataset.preset;
          if (p === 'weekdays') cardData.slots[idx].days = ['星期一', '星期二', '星期三', '星期四', '星期五'];
          else if (p === 'mwf') cardData.slots[idx].days = ['星期一', '星期三', '星期五'];
          else if (p === 'tt') cardData.slots[idx].days = ['星期二', '星期四'];
          else if (p === 'weekend') cardData.slots[idx].days = ['星期六', '星期日'];
          else if (p === 'all') cardData.slots[idx].days = [...DAYS_LIST];
          renderCreateTab(true);
        } else if (action === 'add-date') {
          const picker = tabCreateEl.querySelector<HTMLInputElement>(`#slot-date-picker-${idx}`);
          const dVal = picker?.value || '';
          if (dVal && !cardData.slots[idx].dates.includes(dVal)) {
            cardData.slots[idx].dates = sortDates([...cardData.slots[idx].dates, dVal]);
            renderCreateTab(true);
          } else if (dVal) {
            showToast(`已包含日期 ${formatDateDisplay(dVal)}`, 'info');
          }
        } else if (action === 'quick-date') {
          const offset = Number(el.dataset.offset || '0');
          const dVal = getOffsetDateISO(offset);
          if (!cardData.slots[idx].dates.includes(dVal)) {
            cardData.slots[idx].dates = sortDates([...cardData.slots[idx].dates, dVal]);
            renderCreateTab(true);
          } else {
            showToast(`已包含日期 ${formatDateDisplay(dVal)}`, 'info');
          }
        } else if (action === 'remove-date') {
          const dVal = el.dataset.date || '';
          cardData.slots[idx].dates = cardData.slots[idx].dates.filter((d) => d !== dVal);
          renderCreateTab(true);
        } else if (action === 'toggle-area') {
          const area = el.dataset.area || '';
          const arr = cardData.slots[idx].areas;
          cardData.slots[idx].areas = arr.includes(area)
            ? arr.filter((a) => a !== area)
            : [...arr, area];
          renderCreateTab(false);
        } else if (action === 'clear-areas') {
          cardData.slots[idx].areas = [];
          renderCreateTab(false);
        }
      });
    });

    // Auto-add specific date when user selects one from the calendar
    tabCreateEl.querySelectorAll<HTMLInputElement>('[data-date-picker]').forEach((picker) => {
      picker.addEventListener('change', () => {
        const idx = Number(picker.dataset.datePicker);
        const dVal = picker.value;
        if (dVal && cardData.slots[idx] && !cardData.slots[idx].dates.includes(dVal)) {
          cardData.slots[idx].dates = sortDates([...cardData.slots[idx].dates, dVal]);
          renderCreateTab(true);
          showToast(`已新增日期 ${formatDateDisplay(dVal)}`, 'success');
        }
      });
    });

    // Slot text/select fields
    tabCreateEl.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-slot-field]').forEach((el) => {
      const idx = Number(el.dataset.idx);
      const field = el.dataset.slotField as keyof TimeSlot;
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        if (field === 'endTime' || field === 'nextTime') {
          cardData.slots[idx][field] = el.value;
          const norm = normalizeTimeString(el.value);
          if (norm.ok && norm.value) {
            notifyIfOverlapsChanged(false);
          }
        } else if (field === 'endDist' || field === 'endRoad' || field === 'nextDist' || field === 'nextRoad') {
          cardData.slots[idx][field] = el.value;
        }
        updatePreviewCanvas();
      });
      if (field === 'endTime' || field === 'nextTime') {
        el.addEventListener('blur', () => {
          const norm = normalizeTimeString(el.value);
          if (norm.ok) {
            cardData.slots[idx][field] = norm.value;
          }
          renderCreateTab(true);
        });
      }
    });

    tabCreateEl.querySelectorAll<HTMLSelectElement>('[data-slot-select-time]').forEach((sel) => {
      const idx = Number(sel.dataset.idx);
      const field = sel.dataset.slotSelectTime as 'endTime' | 'nextTime';
      sel.addEventListener('change', () => {
        cardData.slots[idx][field] = sel.value;
        renderCreateTab(true);
      });
    });

    tabCreateEl.querySelectorAll<HTMLInputElement>('[data-slot-check="noPrev"]').forEach((chk) => {
      const idx = Number(chk.dataset.idx);
      chk.addEventListener('change', () => {
        cardData.slots[idx].noPrev = chk.checked;
        if (chk.checked) {
          cardData.slots[idx].endTime = '';
          cardData.slots[idx].endDist = '';
          cardData.slots[idx].endRoad = '';
        }
        renderCreateTab(true);
      });
    });

    tabCreateEl.querySelectorAll<HTMLInputElement>('[data-slot-check="noNext"]').forEach((chk) => {
      const idx = Number(chk.dataset.idx);
      chk.addEventListener('change', () => {
        cardData.slots[idx].noNext = chk.checked;
        if (chk.checked) {
          cardData.slots[idx].nextTime = '';
          cardData.slots[idx].nextDist = '';
          cardData.slots[idx].nextRoad = '';
        }
        renderCreateTab(true);
      });
    });
  }

  // File input handlers for Tab 1
  inputImportCardImg.addEventListener('change', async () => {
    const file = inputImportCardImg.files?.[0];
    if (!file) return;
    const res = await parseCardImageFile(file);
    if (res.ok && res.data) {
      cardData = deepCloneCard(res.data);
      renderCreateTab(true);
      showToast(`已匯入「${res.data.name}」（來源：PNG Metadata）`, 'success');
    } else {
      showToast(res.reason || '無法讀取此圖片', 'error');
    }
  });

  inputImportSingleCSV.addEventListener('change', async () => {
    const file = inputImportSingleCSV.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const cards = parseCardsFromCSVText(text);
      if (cards.length === 0) {
        showToast('CSV 內沒有可讀取的人員資料', 'warn');
        return;
      }
      if (cards.length === 1) {
        cardData = deepCloneCard(cards[0]);
        renderCreateTab(true);
        showToast(`已帶入「${cards[0].name}」`, 'success');
      } else {
        pendingCSVCards = cards;
        renderModals();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'CSV 解析失敗', 'error');
    }
  });

  // Tab 2 batch parsing & rendering
  function upsertBatchRecord(data: CardData, source: BatchRecord['source'], filename: string): void {
    const rec: BatchRecord = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      filename,
      source,
      parsedAt: new Date().toISOString(),
      data: deepCloneCard(data),
    };
    if (duplicateMode === 'overwrite') {
      const key = dataIdentityKey(data);
      const existingIdx = batchRecords.findIndex((r) => dataIdentityKey(r.data) === key);
      if (existingIdx >= 0) {
        batchRecords[existingIdx] = rec;
        return;
      }
    }
    batchRecords.push(rec);
  }

  async function processBatchFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files);
    if (list.length === 0) return;

    for (const file of list) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.csv')) {
        try {
          const text = await file.text();
          const cards = parseCardsFromCSVText(text);
          if (cards.length === 0) {
            parseLogs.unshift({
              filename: file.name,
              ok: false,
              statusText: '讀取失敗（CSV 無有效資料列）',
              name: '',
            });
          } else {
            cards.forEach((c) => upsertBatchRecord(c, 'csv', file.name));
            parseLogs.unshift({
              filename: file.name,
              ok: true,
              statusText: `成功（CSV 匯入，共 ${cards.length} 人）`,
              name: cards.map((c) => c.name).join('、'),
            });
          }
        } catch (err) {
          parseLogs.unshift({
            filename: file.name,
            ok: false,
            statusText: `讀取失敗（${err instanceof Error ? err.message : 'CSV 格式錯誤'}）`,
            name: '',
          });
        }
      } else if (lower.endsWith('.png')) {
        const res = await parseCardImageFile(file);
        if (res.ok && res.data && res.source) {
          upsertBatchRecord(res.data, res.source, file.name);
          parseLogs.unshift({
            filename: file.name,
            ok: true,
            statusText: '成功（PNG Metadata）',
            name: res.data.name,
          });
        } else {
          parseLogs.unshift({
            filename: file.name,
            ok: false,
            statusText: res.reason || '讀取失敗（非本網站產出的原始 PNG 檔）',
            name: '',
          });
        }
      } else {
        parseLogs.unshift({
          filename: file.name,
          ok: false,
          statusText: '讀取失敗（僅支援 .png 與 .csv 檔案）',
          name: '',
        });
      }
    }

    parseLogs = parseLogs.slice(0, 50);
    updateBatchBadge();
    renderBatchTab();
    showToast(`已完成 ${list.length} 個檔案解析`, 'success');
  }

  inputBatchFiles.addEventListener('change', async () => {
    if (inputBatchFiles.files && inputBatchFiles.files.length > 0) {
      await processBatchFiles(inputBatchFiles.files);
      inputBatchFiles.value = '';
    }
  });

  function getFilteredBatchRecords(): BatchRecord[] {
    const kw = filterKeyword.trim().toLowerCase();
    return batchRecords.filter((rec) => {
      const d = rec.data;
      if (kw) {
        const hay = `${d.name} ${d.org} ${d.phone}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      if (filterTag && !d.tags.includes(filterTag)) return false;
      if (filterArea && !getRecordUniqueAreas(rec).includes(filterArea)) return false;
      if (filterDay) {
        const hasDay = d.slots.some(
          (s) => s.scheduleType === 'weekly' && s.days.some((dy) => normalizeDayName(dy) === filterDay),
        );
        if (!hasDay) return false;
      }
      if (filterDate) {
        const hasDate = d.slots.some(
          (s) => s.scheduleType === 'dates' && s.dates.includes(filterDate),
        );
        if (!hasDate) return false;
      }
      return true;
    });
  }

  function renderBatchTab(): void {
    const allTagsSet = new Set<string>();
    const allAreasSet = new Set<string>();
    batchRecords.forEach((r) => {
      r.data.tags.forEach((t) => allTagsSet.add(t));
      getRecordUniqueAreas(r).forEach((a) => allAreasSet.add(a));
    });
    const filtered = getFilteredBatchRecords();
    const isFiltered = Boolean(filterKeyword || filterTag || filterArea || filterDay || filterDate);

    tabBatchEl.innerHTML = `
      <div class="space-y-4">
        <div id="batch-drop-zone" class="bg-white rounded-xl border-2 border-dashed border-slate-300 p-7 text-center transition cursor-pointer hover:border-teal-600 hover:bg-teal-50/40">
          <div class="text-3xl mb-2">📂</div>
          <div class="text-base font-black text-slate-900">拖曳或點擊選取多張 PNG 名片檔 / CSV 檔案</div>
          <p class="text-xs text-slate-500 mt-1">支援本系統產出之原始 .png 名片檔（內嵌 Metadata）與標準 .csv 批次匯入</p>
          <button id="btn-pick-batch-files" type="button" class="mt-3 px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-bold hover:bg-teal-800">選擇檔案</button>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-3 text-sm">
            <label class="font-bold text-slate-700">重複名單處理：</label>
            <select id="select-dup-mode" class="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-medium">
              <option value="overwrite"${duplicateMode === 'overwrite' ? ' selected' : ''}>覆蓋更新同名資料</option>
              <option value="keep"${duplicateMode === 'keep' ? ' selected' : ''}>保留所有上傳紀錄</option>
            </select>
            <button id="btn-dedup-batch" type="button" class="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-200">一鍵去除重複</button>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button id="btn-export-xlsx-all" type="button" class="px-4 py-2 rounded-lg bg-emerald-700 text-white text-xs sm:text-sm font-bold hover:bg-emerald-800 disabled:opacity-40" ${batchRecords.length === 0 ? 'disabled' : ''}>
              ⬇ 匯出全部 Excel (.xlsx)
            </button>
            ${
              isFiltered
                ? `<button id="btn-export-xlsx-filtered" type="button" class="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs sm:text-sm font-bold hover:bg-teal-800 disabled:opacity-40" ${filtered.length === 0 ? 'disabled' : ''}>匯出篩選結果 (.xlsx)</button>`
                : ''
            }
            <button id="btn-export-batch-csv" type="button" class="px-3.5 py-2 rounded-lg bg-slate-800 text-white text-xs sm:text-sm font-bold hover:bg-slate-900 disabled:opacity-40" ${batchRecords.length === 0 ? 'disabled' : ''}>
              匯出批次 CSV
            </button>
            <button id="btn-clear-batch" type="button" class="px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 text-xs font-bold hover:bg-rose-100 disabled:opacity-40" ${batchRecords.length === 0 ? 'disabled' : ''}>
              清空
            </button>
          </div>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-sm font-black text-slate-900">篩選條件（顯示 ${filtered.length} / ${batchRecords.length} 人）</h2>
            ${isFiltered ? `<button id="btn-clear-filters" type="button" class="text-xs font-bold text-teal-700 hover:underline">重設篩選</button>` : ''}
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <input id="filter-kw" type="text" value="${escapeHtml(filterKeyword)}" placeholder="搜尋姓名／單位／電話"
              class="px-3 py-2 rounded-lg border border-slate-300 text-sm" />
            <select id="filter-tag" class="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white">
              <option value="">全部特質標籤</option>
              ${Array.from(allTagsSet)
                .map((t) => `<option value="${escapeHtml(t)}"${t === filterTag ? ' selected' : ''}>${escapeHtml(t)}</option>`)
                .join('')}
            </select>
            <select id="filter-area" class="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white">
              <option value="">全部可接區域</option>
              ${Array.from(allAreasSet)
                .map((a) => `<option value="${escapeHtml(a)}"${a === filterArea ? ' selected' : ''}>${escapeHtml(a)}</option>`)
                .join('')}
            </select>
            <select id="filter-day" class="px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white">
              <option value="">全部固定星期</option>
              ${DAYS_LIST.map((d) => `<option value="${d}"${d === filterDay ? ' selected' : ''}>${d}</option>`).join('')}
            </select>
            <input id="filter-date" type="date" value="${escapeHtml(filterDate)}" title="篩選特定日期"
              class="px-3 py-2 rounded-lg border border-slate-300 text-sm" />
          </div>
        </div>

        <div class="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full text-sm text-left">
              <thead class="bg-slate-50 border-b border-slate-200 text-xs font-black text-slate-600">
                <tr>
                  <th class="px-4 py-3">姓名</th>
                  <th class="px-4 py-3">單位／電話</th>
                  <th class="px-4 py-3">特質標籤</th>
                  <th class="px-4 py-3 text-center">空檔筆數</th>
                  <th class="px-4 py-3">可接區域彙整</th>
                  <th class="px-4 py-3">讀取來源</th>
                  <th class="px-4 py-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${
                  filtered.length === 0
                    ? `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">目前尚無符合條件的名片資料</td></tr>`
                    : filtered
                        .map((rec) => {
                          const d = rec.data;
                          const areas = getRecordUniqueAreas(rec);
                          const srcLabel =
                            rec.source === 'metadata'
                              ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-xs font-bold">PNG</span>`
                              : `<span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800 text-xs font-bold">CSV</span>`;
                          return `
                            <tr class="hover:bg-slate-50">
                              <td class="px-4 py-3 font-black text-slate-900">${escapeHtml(d.name)}</td>
                              <td class="px-4 py-3 text-xs text-slate-600">${escapeHtml(d.org || '—')}<br/>${escapeHtml(d.phone || '')}</td>
                              <td class="px-4 py-3 text-xs">${d.tags.map((t) => `<span class="inline-block mr-1 mb-1 px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 font-bold">${escapeHtml(t)}</span>`).join('') || '—'}</td>
                              <td class="px-4 py-3 text-center font-bold">${d.slots.length}</td>
                              <td class="px-4 py-3 text-xs text-slate-700">${escapeHtml(areas.join('、') || '—')}</td>
                              <td class="px-4 py-3">${srcLabel}</td>
                              <td class="px-4 py-3 text-right whitespace-nowrap space-x-1">
                                <button type="button" data-batch-action="detail" data-id="${rec.id}" class="px-2.5 py-1 rounded border border-slate-300 bg-white text-xs font-bold hover:bg-slate-100">詳情</button>
                                <button type="button" data-batch-action="edit" data-id="${rec.id}" class="px-2.5 py-1 rounded border border-teal-200 bg-teal-50 text-xs font-bold text-teal-800 hover:bg-teal-100">帶入編輯</button>
                                <button type="button" data-batch-action="delete" data-id="${rec.id}" class="px-2.5 py-1 rounded border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 hover:bg-rose-100">刪除</button>
                              </td>
                            </tr>
                          `;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
        </div>

        ${
          parseLogs.length > 0
            ? `
              <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-2">
                <div class="flex items-center justify-between">
                  <h3 class="text-xs font-black text-slate-700">最近上傳解析紀錄</h3>
                  <button id="btn-clear-logs" type="button" class="text-[11px] text-slate-500 hover:underline">清除紀錄</button>
                </div>
                <div class="max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                  ${parseLogs
                    .map(
                      (log) => `
                      <div class="py-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span class="font-medium text-slate-800 truncate max-w-md">${escapeHtml(log.filename)}</span>
                        <span class="px-2 py-0.5 rounded font-bold ${log.ok ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700'}">
                          ${escapeHtml(log.statusText)}${log.name ? `：${escapeHtml(log.name)}` : ''}
                        </span>
                      </div>
                    `,
                    )
                    .join('')}
                </div>
              </div>
            `
            : ''
        }
      </div>
    `;

    // Bind Tab 2 events
    const dropZone = tabBatchEl.querySelector<HTMLElement>('#batch-drop-zone')!;
    dropZone.addEventListener('click', () => inputBatchFiles.click());
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('drop-zone-active');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drop-zone-active'));
    dropZone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropZone.classList.remove('drop-zone-active');
      if (e.dataTransfer?.files?.length) {
        await processBatchFiles(e.dataTransfer.files);
      }
    });

    tabBatchEl.querySelector('#btn-pick-batch-files')?.addEventListener('click', (e) => {
      e.stopPropagation();
      inputBatchFiles.click();
    });

    tabBatchEl.querySelector<HTMLSelectElement>('#select-dup-mode')?.addEventListener('change', (e) => {
      duplicateMode = (e.target as HTMLSelectElement).value === 'keep' ? 'keep' : 'overwrite';
    });

    tabBatchEl.querySelector('#btn-dedup-batch')?.addEventListener('click', () => {
      const seen = new Map<string, BatchRecord>();
      batchRecords.forEach((r) => seen.set(dataIdentityKey(r.data), r));
      const before = batchRecords.length;
      batchRecords = Array.from(seen.values());
      updateBatchBadge();
      renderBatchTab();
      showToast(`已移除 ${before - batchRecords.length} 筆重複資料`, 'success');
    });

    tabBatchEl.querySelector('#btn-export-xlsx-all')?.addEventListener('click', () => {
      const { filename, detailCount } = exportRecordsToExcel(batchRecords, false);
      showToast(`已匯出 ${filename}（${batchRecords.length} 人／${detailCount} 筆明細）`, 'success');
    });

    tabBatchEl.querySelector('#btn-export-xlsx-filtered')?.addEventListener('click', () => {
      const { filename, detailCount } = exportRecordsToExcel(filtered, true);
      showToast(`已匯出篩選結果 ${filename}（${filtered.length} 人／${detailCount} 筆明細）`, 'success');
    });

    tabBatchEl.querySelector('#btn-export-batch-csv')?.addEventListener('click', () => {
      const csv = buildCSVFromCards(batchRecords.map((r) => r.data));
      triggerCSVDownload(csv, `居服員空檔彙整_${getLocalTodayISO().replace(/-/g, '')}.csv`);
      showToast('已匯出批次 CSV 檔案', 'success');
    });

    tabBatchEl.querySelector('#btn-clear-batch')?.addEventListener('click', () => {
      batchRecords = [];
      updateBatchBadge();
      renderBatchTab();
      showToast('已清空彙整清單', 'info');
    });

    tabBatchEl.querySelector('#btn-clear-logs')?.addEventListener('click', () => {
      parseLogs = [];
      renderBatchTab();
    });

    tabBatchEl.querySelector('#btn-clear-filters')?.addEventListener('click', () => {
      filterKeyword = '';
      filterTag = '';
      filterArea = '';
      filterDay = '';
      filterDate = '';
      renderBatchTab();
    });

    tabBatchEl.querySelector<HTMLInputElement>('#filter-kw')?.addEventListener('input', (e) => {
      const inp = e.target as HTMLInputElement;
      const pos = inp.selectionStart ?? inp.value.length;
      filterKeyword = inp.value;
      renderBatchTab();
      const restored = tabBatchEl.querySelector<HTMLInputElement>('#filter-kw');
      if (restored) {
        restored.focus();
        try {
          restored.setSelectionRange(pos, pos);
        } catch {
          // Ignore selection errors
        }
      }
    });
    tabBatchEl.querySelector<HTMLSelectElement>('#filter-tag')?.addEventListener('change', (e) => {
      filterTag = (e.target as HTMLSelectElement).value;
      renderBatchTab();
    });
    tabBatchEl.querySelector<HTMLSelectElement>('#filter-area')?.addEventListener('change', (e) => {
      filterArea = (e.target as HTMLSelectElement).value;
      renderBatchTab();
    });
    tabBatchEl.querySelector<HTMLSelectElement>('#filter-day')?.addEventListener('change', (e) => {
      filterDay = (e.target as HTMLSelectElement).value;
      renderBatchTab();
    });
    tabBatchEl.querySelector<HTMLInputElement>('#filter-date')?.addEventListener('change', (e) => {
      filterDate = (e.target as HTMLInputElement).value;
      renderBatchTab();
    });

    tabBatchEl.querySelectorAll<HTMLButtonElement>('[data-batch-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.batchAction;
        const id = btn.dataset.id || '';
        const rec = batchRecords.find((r) => r.id === id);
        if (!rec) return;
        if (act === 'detail') {
          detailRecordId = id;
          renderModals();
        } else if (act === 'edit') {
          cardData = deepCloneCard(rec.data);
          switchTab('create');
          renderCreateTab(true);
          showToast(`已將「${rec.data.name}」帶入編輯器`, 'success');
        } else if (act === 'delete') {
          batchRecords = batchRecords.filter((r) => r.id !== id);
          updateBatchBadge();
          renderBatchTab();
        }
      });
    });
  }

  function renderModals(): void {
    if (generatedPngModal) {
      const pkg = generatedPngModal;
      const extUrl = buildExternalBrowserUrl(true);
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-3 sm:p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-3.5">
            <div class="flex items-start justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div>
                <h3 class="text-base font-black text-slate-900">PNG 名片圖片已產生</h3>
                <p class="text-xs text-slate-500 mt-0.5">${escapeHtml(pkg.filename)}</p>
              </div>
              <button id="btn-close-png-modal" type="button" class="text-slate-500 hover:text-slate-800 font-black text-xl leading-none px-2">×</button>
            </div>

            ${
              inLineBrowser
                ? `
                  <div class="rounded-xl border-2 border-amber-400 bg-amber-50 px-3.5 py-3 text-xs text-amber-950 space-y-2.5">
                    <div class="font-black text-sm text-amber-950">⚠️ 偵測到 LINE 內建瀏覽器（會封鎖存圖與下載）</div>
                    <p class="leading-relaxed">請點擊下方按鈕切換至手機的 <strong>Chrome / Safari</strong>，系統會<strong>自動保留您剛填好的資料</strong>並直接下載 PNG：</p>
                    <div class="flex flex-wrap gap-2">
                      <a id="btn-modal-open-external" href="${escapeHtml(extUrl)}" class="inline-flex items-center justify-center px-4 py-2.5 rounded-lg bg-teal-700 text-white text-xs sm:text-sm font-black hover:bg-teal-800 shadow-sm">🚀 用 Chrome／Safari 開啟並下載</a>
                      <button id="btn-modal-copy-ext-url" type="button" class="px-3.5 py-2.5 rounded-lg border border-amber-400 bg-white text-amber-950 text-xs font-bold hover:bg-amber-100">📋 複製含資料網址</button>
                    </div>
                    <p class="text-[11px] text-amber-900">或點擊 LINE 畫面右上／右下角選單「<strong>以預設瀏覽器開啟</strong>」（若選單開啟後資料空白，貼上上方複製的網址即可還原）。</p>
                  </div>
                `
                : `
                  <div class="rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-950 leading-relaxed font-medium">
                    <strong>📱 手機儲存方式：</strong>可直接<strong>長按下方名片圖片</strong>選擇「儲存到照片／下載圖片」，或點擊下方按鈕透過系統分享存檔／直接傳到 LINE。
                  </div>
                `
            }

            <div class="rounded-xl border border-slate-200 bg-slate-100 p-2">
              <img src="${pkg.dataUrl}" alt="${escapeHtml(pkg.filename)}" class="w-full h-auto rounded-lg shadow-sm" style="user-select: auto; -webkit-user-select: auto; -webkit-touch-callout: default;" />
            </div>

            <div class="flex flex-wrap gap-2 justify-end pt-1">
              ${
                pkg.canShareFile
                  ? `<button id="btn-share-png-file" type="button" class="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs sm:text-sm font-bold hover:bg-teal-800">📤 分享／儲存 PNG 原檔</button>`
                  : ''
              }
              <button id="btn-try-direct-download" type="button" class="px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs sm:text-sm font-bold hover:bg-slate-100">⬇ 直接下載檔案</button>
              <button id="btn-close-png-modal-2" type="button" class="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs sm:text-sm font-bold hover:bg-slate-900">完成關閉</button>
            </div>
          </div>
        </div>
      `;

      const close = () => {
        generatedPngModal = null;
        renderModals();
      };
      modalContainer.querySelector('#btn-close-png-modal')?.addEventListener('click', close);
      modalContainer.querySelector('#btn-close-png-modal-2')?.addEventListener('click', close);
      modalContainer.querySelector('#btn-modal-copy-ext-url')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(extUrl);
          showToast('已複製含已填資料的網址，請貼到 Chrome／Safari 開啟即可下載', 'success', 4500);
        } catch {
          showToast('瀏覽器阻擋剪貼簿，請直接點「用 Chrome／Safari 開啟並下載」', 'warn', 4000);
        }
      });
      modalContainer.querySelector('#btn-try-direct-download')?.addEventListener('click', () => {
        triggerBlobDownload(pkg.blob, pkg.filename);
        showToast(
          inLineBrowser
            ? 'LINE 內建瀏覽器通常會阻擋直接下載，建議改點上方「用 Chrome／Safari 開啟並下載」'
            : '已重新觸發下載',
          'info',
          4000,
        );
      });
      modalContainer.querySelector('#btn-share-png-file')?.addEventListener('click', async () => {
        try {
          const file = new File([pkg.blob], pkg.filename, { type: 'image/png' });
          await navigator.share({
            files: [file],
            title: pkg.filename,
          });
        } catch (err) {
          if ((err as { name?: string })?.name !== 'AbortError') {
            showToast('此瀏覽器不支援直接分享檔案，請改以長按圖片或切換外部瀏覽器儲存', 'warn');
          }
        }
      });
      return;
    }

    if (overlapModalConflicts && overlapModalConflicts.length > 0) {
      const actionLabel = pendingOverlapAction === 'export-csv' ? '匯出 CSV' : '產生 PNG 名片';
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-5 space-y-4 border-2 border-amber-400">
            <div class="flex items-start gap-2.5">
              <span class="text-2xl leading-none">⚠️</span>
              <div>
                <h3 class="text-base font-black text-amber-950">偵測到時段重疊提醒</h3>
                <p class="text-xs text-slate-600 mt-0.5">以下空檔時段在相同星期或日期有時間衝突，建議先返回修正後再${actionLabel}：</p>
              </div>
            </div>
            <div class="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-1.5 text-xs font-bold text-amber-950 max-h-56 overflow-y-auto">
              ${overlapModalConflicts.map((c) => `<div>• ${escapeHtml(c.message)}</div>`).join('')}
            </div>
            <div class="flex flex-wrap justify-end gap-2 pt-1">
              <button id="btn-overlap-continue" type="button" class="px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100">忽略提醒仍要${actionLabel}</button>
              <button id="btn-overlap-cancel" type="button" class="px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700">返回修改（建議）</button>
            </div>
          </div>
        </div>
      `;
      modalContainer.querySelector('#btn-overlap-cancel')?.addEventListener('click', () => {
        overlapModalConflicts = null;
        pendingOverlapAction = null;
        renderModals();
      });
      modalContainer.querySelector('#btn-overlap-continue')?.addEventListener('click', () => {
        const act = pendingOverlapAction;
        overlapModalConflicts = null;
        pendingOverlapAction = null;
        renderModals();
        if (act === 'download-png') void executeDownloadPng(false);
        else if (act === 'preview-png-modal') void executeDownloadPng(true);
        else if (act === 'export-csv') executeExportSingleCsv();
      });
      return;
    }

    if (pendingCSVCards) {
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-4">
            <h3 class="text-base font-black text-slate-900">選擇要帶入編輯器的人員</h3>
            <p class="text-xs text-slate-500">此 CSV 檔案包含 ${pendingCSVCards.length} 筆居服員資料，請選擇其中一位：</p>
            <div class="max-h-64 overflow-y-auto space-y-2">
              ${pendingCSVCards
                .map(
                  (c, i) => `
                  <button type="button" data-pick-csv="${i}" class="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 hover:border-teal-500 hover:bg-teal-50 transition">
                    <div class="font-bold text-slate-900 text-sm">${escapeHtml(c.name)}</div>
                    <div class="text-xs text-slate-500">${escapeHtml(c.org || '無單位')}｜${c.slots.length} 筆空檔</div>
                  </button>
                `,
                )
                .join('')}
            </div>
            <div class="flex justify-end">
              <button id="btn-close-modal" type="button" class="px-4 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-xs font-bold hover:bg-slate-300">取消</button>
            </div>
          </div>
        </div>
      `;
      modalContainer.querySelectorAll<HTMLButtonElement>('[data-pick-csv]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.pickCsv);
          if (pendingCSVCards && pendingCSVCards[idx]) {
            cardData = deepCloneCard(pendingCSVCards[idx]);
            pendingCSVCards = null;
            renderModals();
            renderCreateTab(true);
            showToast(`已帶入「${cardData.name}」`, 'success');
          }
        });
      });
      modalContainer.querySelector('#btn-close-modal')?.addEventListener('click', () => {
        pendingCSVCards = null;
        renderModals();
      });
      return;
    }

    if (detailRecordId) {
      const rec = batchRecords.find((r) => r.id === detailRecordId);
      if (!rec) {
        detailRecordId = null;
        modalContainer.innerHTML = '';
        return;
      }
      const d = rec.data;
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 space-y-4">
            <div class="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 class="text-lg font-black text-slate-900">${escapeHtml(d.name)}</h3>
                <p class="text-xs text-slate-500">${escapeHtml(d.org || '未填單位')}｜${escapeHtml(d.phone || '未填電話')}｜來源：${escapeHtml(rec.filename)}</p>
              </div>
              <button id="btn-close-modal" type="button" class="text-slate-500 hover:text-slate-800 font-black text-lg px-2">×</button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              ${d.tags.map((t) => `<span class="px-2.5 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold">${escapeHtml(t)}</span>`).join('') || '<span class="text-xs text-slate-400">無特質標籤</span>'}
            </div>
            <div class="space-y-2">
              ${d.slots
                .map(
                  (s, i) => `
                  <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                    <div class="font-black text-slate-800">時段 ${i + 1}：${escapeHtml(formatSlotSchedule(s, true))}</div>
                    <div class="text-slate-700">
                      ${s.noPrev ? '<strong>我前面沒有接案</strong>' : `前案結束：${escapeHtml(s.endTime || '未填')} ${escapeHtml(`${s.endDist}${s.endRoad}` || '未填地點')}`}
                      ➔
                      ${s.noNext ? '<strong>我後面沒有接案</strong>' : `${escapeHtml(s.nextTime || '未填')} ${escapeHtml(`${s.nextDist}${s.nextRoad}` || '未填地點')}`}
                    </div>
                    <div class="text-amber-800">可接區域：${escapeHtml(s.areas.join('、') || '未填')}</div>
                  </div>
                `,
                )
                .join('')}
            </div>
            <div class="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button id="btn-edit-from-detail" type="button" class="px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800">帶入編輯器修改</button>
              <button id="btn-close-modal-2" type="button" class="px-4 py-2 rounded-lg bg-slate-200 text-slate-800 text-xs font-bold hover:bg-slate-300">關閉</button>
            </div>
          </div>
        </div>
      `;
      const close = () => {
        detailRecordId = null;
        renderModals();
      };
      modalContainer.querySelector('#btn-close-modal')?.addEventListener('click', close);
      modalContainer.querySelector('#btn-close-modal-2')?.addEventListener('click', close);
      modalContainer.querySelector('#btn-edit-from-detail')?.addEventListener('click', () => {
        cardData = deepCloneCard(d);
        detailRecordId = null;
        renderModals();
        switchTab('create');
        renderCreateTab(true);
        showToast(`已將「${d.name}」帶入編輯器`, 'success');
      });
      return;
    }

    if (editingTagIndex !== null) {
      const oldTag = availableTags[editingTagIndex] ?? '';
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-5 space-y-4">
            <h3 class="text-base font-black text-slate-900">編輯標籤</h3>
            <input id="input-edit-tag-val" type="text" value="${escapeHtml(oldTag)}"
              class="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
            <div class="flex justify-end gap-2">
              <button id="btn-close-modal" type="button" class="px-4 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-xs font-bold">取消</button>
              <button id="btn-save-edit-tag" type="button" class="px-4 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-bold">儲存</button>
            </div>
          </div>
        </div>
      `;
      modalContainer.querySelector('#btn-close-modal')?.addEventListener('click', () => {
        editingTagIndex = null;
        renderModals();
      });
      modalContainer.querySelector('#btn-save-edit-tag')?.addEventListener('click', () => {
        const input = modalContainer.querySelector<HTMLInputElement>('#input-edit-tag-val');
        const nextVal = (input?.value || '').trim();
        if (!nextVal || editingTagIndex === null) return;
        const allOthers = getAllDisplayTags().filter((t) => t !== oldTag);
        if (allOthers.includes(nextVal)) {
          showToast(`標籤「${nextVal}」已存在`, 'warn');
          return;
        }
        availableTags[editingTagIndex] = nextVal;
        saveAvailableTags(availableTags);
        cardData.tags = cardData.tags.map((t) => (t === oldTag ? nextVal : t));
        editingTagIndex = null;
        renderModals();
        renderCreateTab(false);
        showToast('已更新標籤', 'success');
      });
      return;
    }

    modalContainer.innerHTML = '';
  }

  // Initial render
  renderCreateTab(false);
  updateBatchBadge();

  if (autoDownloadPngOnReady && cardData.name.trim()) {
    setTimeout(() => {
      void executeDownloadPng(false);
    }, 350);
  }
}
