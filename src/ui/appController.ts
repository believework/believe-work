import {
  DAYS_LIST,
  DEFAULT_TAGS,
  STORAGE_CUSTOM_TAGS,
  TAICHUNG_DISTRICTS,
  TIME_OPTIONS,
  SAMPLE_CARD_DATA,
} from '../constants';
import type {
  BatchRecord,
  CardData,
  ParseLog,
  QRCheckState,
  RouteEvaluation,
  TimeSlot,
} from '../types';
import {
  escapeHtml,
  formatDateDisplay,
  formatDuration,
  formatSlotSchedule,
  getLocalTodayISO,
  getSlotErrors,
  normalizeCardData,
  normalizeSlot,
  normalizeTimeString,
  parseCardImageFile,
  injectPngITXt,
  normalizeDayName,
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
import { queryMapsGrounding, querySearchGrounding } from '../services/aiService';
import {
  evaluateAndRenderRoutes,
  initCaregiverMap,
  type CaregiverTravelMode,
} from '../services/mapsService';
import { METADATA_KEY } from '../constants';

type ActiveTab = 'create' | 'batch' | 'map';

function loadCustomTags(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_TAGS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function saveCustomTags(tags: string[]): void {
  try {
    localStorage.setItem(STORAGE_CUSTOM_TAGS, JSON.stringify(tags));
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
      const endLoc = `${s.endDist}${s.endRoad}` || '未填地點';
      lines.push(`${i + 1}. ${sched}`);
      if (s.noNext) {
        lines.push(`   前案結束：${s.endTime || '未填時間'} ${endLoc} ➔ 無後續行程`);
      } else {
        const nextLoc = `${s.nextDist}${s.nextRoad}` || '未填地點';
        const dur = formatDuration(s.endTime, s.nextTime);
        lines.push(
          `   ${s.endTime || '未填時間'} ${endLoc} ➔ ${s.nextTime || '未填時間'} ${nextLoc}${dur ? `（${dur}）` : ''}`,
        );
      }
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
  let customTags: string[] = loadCustomTags();
  let cardData: CardData = deepCloneCard(SAMPLE_CARD_DATA);
  let lastQRState: QRCheckState = { ok: true, level: 'ok', payloadLen: 0, ec: 'Q' };

  // Tab 2 state
  let batchRecords: BatchRecord[] = [];
  let parseLogs: ParseLog[] = [];
  let duplicateMode: 'overwrite' | 'keep' = 'overwrite';
  let filterKeyword = '';
  let filterTag = '';
  let filterArea = '';
  let filterDay = '';
  let filterDate = '';

  // Tab 3 state
  let mapInstance: google.maps.Map | null = null;
  let mapInitializing = false;
  let mapError = '';
  let travelMode: CaregiverTravelMode = 'TWO_WHEELER';
  let routeEvaluations: RouteEvaluation[] = [];
  let routeErrors: string[] = [];
  let isEvaluatingRoutes = false;

  let mapsGroundingQuery = '台中 太平 大里 霧峰 長照機構 日照中心 居家服務單位';
  let mapsGroundingResult: {
    text: string;
    places: Array<{ name?: string; url: string; reviewSnippets?: unknown[] }>;
  } | null = null;
  let mapsGroundingError = '';
  let isLoadingMapsGrounding = false;

  let searchGroundingQuery = '台中市長期照顧 居家服務 補助申請與最新規定';
  let searchGroundingResult: {
    text: string;
    sources: Array<{ url: string; title?: string }>;
  } | null = null;
  let searchGroundingError = '';
  let isLoadingSearchGrounding = false;

  // Modal state
  let pendingCSVCards: CardData[] | null = null;
  let detailRecordId: string | null = null;
  let editingCustomTagIndex: number | null = null;

  const previewCanvas = document.createElement('canvas');
  previewCanvas.className = 'w-full h-auto rounded-xl border border-slate-200 bg-white';

  // Build static outer shell once
  root.innerHTML = `
    <div id="gmp-quota-banner" class="hidden sticky top-0 z-50 w-full bg-amber-100 border-b border-amber-300 text-amber-950 px-4 py-2.5 text-sm shadow-sm pointer-events-auto">
      <div class="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 font-medium">
          <span>⚠️ Google Maps Demo 金鑰已達配額上限或驗證失敗，地圖與部分即時情報功能暫時受限。</span>
          <a href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors" target="_blank" rel="noopener noreferrer" class="underline font-bold text-amber-900 hover:text-amber-700">查看配額解決方式</a>
        </div>
        <button id="dismiss-quota-banner" type="button" class="text-xs px-2.5 py-1 rounded bg-amber-200 hover:bg-amber-300 font-bold text-amber-900">關閉提示</button>
      </div>
    </div>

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
                雙軌可讀取 PNG 名片（Metadata + QR Code）｜批次彙整 Excel / CSV｜Google 地圖路線與即時情報
              </p>
            </div>
          </div>
          <nav class="flex flex-wrap gap-2" id="main-tabs">
            <button data-tab="create" type="button" class="px-4 py-2 rounded-lg text-sm font-bold transition tab-active">1. 產出名片</button>
            <button data-tab="batch" type="button" class="px-4 py-2 rounded-lg text-sm font-bold transition tab-inactive">
              2. 上傳名片彙整 Excel <span id="batch-count-badge" class="ml-1 inline-block px-1.5 py-0.5 text-[11px] rounded-full bg-slate-200 text-slate-700">0</span>
            </button>
            <button data-tab="map" type="button" class="px-4 py-2 rounded-lg text-sm font-bold transition tab-inactive">3. 地圖路線與即時情報</button>
          </nav>
        </div>
      </header>

      <main class="workspace-scroll">
        <div class="max-w-7xl mx-auto px-4 py-5 pb-20">
          <section id="tab-create"></section>
          <section id="tab-batch" class="hidden"></section>
          <section id="tab-map" class="hidden"></section>
        </div>
      </main>
    </div>

    <div id="modal-container" class="pointer-events-auto"></div>
    <div id="toast-container" class="fixed bottom-5 right-5 z-[60] flex flex-col gap-2 pointer-events-none"></div>

    <input id="input-import-card-img" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg" class="hidden" />
    <input id="input-import-single-csv" type="file" accept=".csv,text/csv" class="hidden" />
    <input id="input-batch-files" type="file" multiple accept=".png,.jpg,.jpeg,.csv,image/png,image/jpeg,text/csv" class="hidden" />
  `;

  const quotaBanner = root.querySelector<HTMLElement>('#gmp-quota-banner')!;
  const tabCreateEl = root.querySelector<HTMLElement>('#tab-create')!;
  const tabBatchEl = root.querySelector<HTMLElement>('#tab-batch')!;
  const tabMapEl = root.querySelector<HTMLElement>('#tab-map')!;
  const batchCountBadge = root.querySelector<HTMLElement>('#batch-count-badge')!;
  const modalContainer = root.querySelector<HTMLElement>('#modal-container')!;
  const toastContainer = root.querySelector<HTMLElement>('#toast-container')!;

  const inputImportCardImg = root.querySelector<HTMLInputElement>('#input-import-card-img')!;
  const inputImportSingleCSV = root.querySelector<HTMLInputElement>('#input-import-single-csv')!;
  const inputBatchFiles = root.querySelector<HTMLInputElement>('#input-batch-files')!;

  window.addEventListener('gmp-quota-exceeded', () => {
    quotaBanner.classList.remove('hidden');
  });

  root.querySelector('#dismiss-quota-banner')?.addEventListener('click', () => {
    quotaBanner.classList.add('hidden');
  });

  function showToast(message: string, type: 'success' | 'warn' | 'error' | 'info' = 'info'): void {
    const colors: Record<string, string> = {
      success: 'bg-emerald-700 text-white border-emerald-500',
      warn: 'bg-amber-600 text-white border-amber-400',
      error: 'bg-rose-700 text-white border-rose-500',
      info: 'bg-slate-800 text-white border-slate-600',
    };
    const el = document.createElement('div');
    el.className = `px-4 py-2.5 rounded-lg border shadow-lg text-sm font-bold transition-opacity duration-300 ${colors[type]}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 320);
    }, 3000);
  }

  function updateBatchBadge(): void {
    batchCountBadge.textContent = String(batchRecords.length);
  }

  function updatePreviewCanvas(): void {
    lastQRState = renderCaregiverCard(previewCanvas, cardData);
    const statusBox = tabCreateEl.querySelector<HTMLElement>('#qr-status-box');
    if (statusBox) {
      if (!lastQRState.ok) {
        statusBox.className =
          'rounded-lg border border-rose-300 bg-rose-50 text-rose-800 px-3 py-2 text-xs font-bold';
        statusBox.textContent = `資料量過大（編碼 ${lastQRState.payloadLen} 字元），已超過 QR Code 容量上限；匯出仍會保留完整 PNG Metadata。建議精簡文字或拆成多張名片。`;
      } else if (lastQRState.level === 'warn') {
        statusBox.className =
          'rounded-lg border border-amber-300 bg-amber-50 text-amber-800 px-3 py-2 text-xs font-bold';
        statusBox.textContent = `QR Code 資料接近上限（${lastQRState.payloadLen} 字元，容錯等級 ${lastQRState.ec}）。建議改以 LINE「檔案」傳送保留完整精度。`;
      } else {
        statusBox.className =
          'rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 px-3 py-2 text-xs font-medium';
        statusBox.textContent = `雙軌備援就緒：PNG Metadata + QR Code（${lastQRState.payloadLen} 字元，容錯等級 ${lastQRState.ec}）`;
      }
    }
  }

  function switchTab(next: ActiveTab): void {
    root.querySelectorAll<HTMLButtonElement>('#main-tabs button[data-tab]').forEach((btn) => {
      const isActive = btn.dataset.tab === next;
      btn.className = `px-4 py-2 rounded-lg text-sm font-bold transition ${isActive ? 'tab-active' : 'tab-inactive'}`;
    });
    tabCreateEl.classList.toggle('hidden', next !== 'create');
    tabBatchEl.classList.toggle('hidden', next !== 'batch');
    tabMapEl.classList.toggle('hidden', next !== 'map');

    if (next === 'create') {
      updatePreviewCanvas();
    } else if (next === 'batch') {
      renderBatchTab();
    } else if (next === 'map') {
      renderMapTab();
      ensureMapInitialized();
    }
  }

  root.querySelectorAll<HTMLButtonElement>('#main-tabs button[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tab as ActiveTab;
      if (t) switchTab(t);
    });
  });

  function getAllAvailableTags(): string[] {
    const imported = cardData.tags.filter(
      (t) => !DEFAULT_TAGS.includes(t) && !customTags.includes(t),
    );
    return [...DEFAULT_TAGS, ...customTags, ...imported];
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

  function renderCreateTab(): void {
    const allTags = getAllAvailableTags();
    const todayISO = getLocalTodayISO();

    const slotsHtml = cardData.slots
      .map((slot, idx) => {
        const errs = getSlotErrors(slot);
        const isDates = slot.scheduleType === 'dates';
        const nonTaichungAreas = slot.areas.filter((a) => !TAICHUNG_DISTRICTS.includes(a));
        const orderedAreas = [...nonTaichungAreas, ...TAICHUNG_DISTRICTS];

        return `
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3" data-slot-idx="${idx}">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div class="flex items-center gap-2">
                <span class="px-2.5 py-0.5 rounded-md text-xs font-black text-white ${isDates ? 'bg-indigo-700' : 'bg-teal-700'}">時段 ${idx + 1}</span>
                <div class="inline-flex rounded-lg border border-slate-300 bg-white overflow-hidden text-xs font-bold">
                  <button type="button" data-action="slot-type" data-idx="${idx}" data-type="weekly" class="px-2.5 py-1 ${!isDates ? 'bg-teal-700 text-white' : 'text-slate-600 hover:bg-slate-100'}">固定星期</button>
                  <button type="button" data-action="slot-type" data-idx="${idx}" data-type="dates" class="px-2.5 py-1 ${isDates ? 'bg-indigo-700 text-white' : 'text-slate-600 hover:bg-slate-100'}">特定日期</button>
                </div>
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
              <div class="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                <div class="text-xs font-black text-slate-700">前案結束</div>
                <div class="grid grid-cols-2 gap-2">
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">直接輸入（如 1420）</label>
                    <input type="text" maxlength="10" data-slot-field="endTime" data-idx="${idx}" value="${escapeHtml(slot.endTime)}" placeholder="12:00"
                      class="w-full px-2.5 py-1.5 rounded-md border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-500" />
                  </div>
                  <div>
                    <label class="block text-[11px] text-slate-500 mb-1">5 分鐘快選</label>
                    <select data-slot-select-time="endTime" data-idx="${idx}" class="w-full px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                      ${getTimeSelectOptions(slot.endTime)}
                    </select>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <select data-slot-field="endDist" data-idx="${idx}" class="px-2 py-1.5 rounded-md border border-slate-300 text-sm bg-white">
                    ${getDistrictOptions(slot.endDist)}
                  </select>
                  <input type="text" data-slot-field="endRoad" data-idx="${idx}" value="${escapeHtml(slot.endRoad)}" placeholder="路段（選填，如中山路）"
                    class="px-2.5 py-1.5 rounded-md border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
                </div>
              </div>

              <div class="rounded-lg border ${slot.noNext ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-white'} p-3 space-y-2">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-black text-slate-700">後續開始</span>
                  <label class="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 cursor-pointer">
                    <input type="checkbox" data-slot-check="noNext" data-idx="${idx}" ${slot.noNext ? 'checked' : ''} class="rounded border-slate-300 text-emerald-700" />
                    無後續行程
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
              <span class="text-[11px] text-slate-500">自訂標籤會自動儲存在本機瀏覽器</span>
            </div>
            <div class="flex flex-wrap gap-2">
              ${allTags
                .map((tag) => {
                  const selected = cardData.tags.includes(tag);
                  const customIdx = customTags.indexOf(tag);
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
                        customIdx >= 0
                          ? `
                            <button type="button" data-action="edit-custom-tag" data-cidx="${customIdx}" title="編輯" class="px-1.5 py-1 text-[11px] opacity-80 hover:opacity-100 border-l ${selected ? 'border-teal-500' : 'border-slate-300'}">✎</button>
                            <button type="button" data-action="delete-custom-tag" data-cidx="${customIdx}" title="刪除" class="px-1.5 py-1 text-[11px] opacity-80 hover:opacity-100 hover:text-rose-300">×</button>
                          `
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')}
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
            <div id="qr-status-box" class="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 px-3 py-2 text-xs font-medium"></div>
            <div class="preview-canvas-wrap" id="preview-mount"></div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button id="btn-download-png" type="button" class="px-4 py-2.5 rounded-lg bg-teal-700 text-white text-sm font-bold hover:bg-teal-800 shadow-sm">⬇ 下載雙軌 PNG 名片</button>
              <button id="btn-copy-summary" type="button" class="px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold hover:bg-slate-900 shadow-sm">📋 複製純文字摘要</button>
            </div>
            <p class="text-[11px] leading-relaxed text-slate-500">
              💡 建議以「<strong>檔案</strong>」方式傳送可保留最高準確度；若不慎被通訊軟體壓縮成照片，系統仍會嘗試透過右下角 QR Code 自動還原。
            </p>
          </div>
        </aside>
      </div>
    `;

    tabCreateEl.querySelector('#preview-mount')?.appendChild(previewCanvas);
    updatePreviewCanvas();
    bindCreateTabEvents();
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
      const csv = buildCSVFromCards([cardData]);
      triggerCSVDownload(csv, `${cardData.name.trim()}_空檔名片.csv`);
      showToast('已匯出 CSV 檔案', 'success');
    });

    tabCreateEl.querySelector('#btn-load-sample')?.addEventListener('click', () => {
      cardData = deepCloneCard(SAMPLE_CARD_DATA);
      renderCreateTab();
      showToast('已載入「王大寶」範例資料', 'info');
    });

    tabCreateEl.querySelector('#btn-reset-empty')?.addEventListener('click', () => {
      cardData = { v: 2, name: '', org: '', phone: '', tags: [], slots: [createEmptySlot()] };
      renderCreateTab();
      showToast('已清空表單', 'info');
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

    // Add custom tag
    const newTagInput = tabCreateEl.querySelector<HTMLInputElement>('#input-new-tag');
    const handleAddTag = () => {
      const val = (newTagInput?.value || '').trim();
      if (!val) return;
      const existing = getAllAvailableTags();
      if (existing.includes(val)) {
        showToast(`標籤「${val}」已存在，請勿重複新增`, 'warn');
        return;
      }
      customTags.push(val);
      saveCustomTags(customTags);
      cardData.tags.push(val);
      renderCreateTab();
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
      renderCreateTab();
    });

    // Download PNG
    tabCreateEl.querySelector('#btn-download-png')?.addEventListener('click', () => {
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
      updatePreviewCanvas();
      previewCanvas.toBlob((blob) => {
        if (!blob) {
          showToast('匯出圖片失敗', 'error');
          return;
        }
        blob
          .arrayBuffer()
          .then((buf) => {
            const rawBytes = new Uint8Array(buf);
            const payloadObj = normalizeCardData({ ...cardData, updatedAt: new Date().toISOString() });
            const injected = injectPngITXt(rawBytes, METADATA_KEY, JSON.stringify(payloadObj));
            const outBlob = new Blob([injected], { type: 'image/png' });
            const url = URL.createObjectURL(outBlob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${cardData.name.trim()}_空檔名片.png`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            showToast(`已下載「${cardData.name.trim()}_空檔名片.png」`, 'success');
          })
          .catch((err) => {
            console.error(err);
            showToast('寫入 PNG Metadata 失敗', 'error');
          });
      }, 'image/png');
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
          renderCreateTab();
        } else if (action === 'edit-custom-tag') {
          editingCustomTagIndex = Number(el.dataset.cidx);
          renderModals();
        } else if (action === 'delete-custom-tag') {
          const cidx = Number(el.dataset.cidx);
          const removed = customTags[cidx];
          customTags.splice(cidx, 1);
          saveCustomTags(customTags);
          cardData.tags = cardData.tags.filter((t) => t !== removed);
          renderCreateTab();
          showToast(`已刪除自訂標籤「${removed}」`, 'info');
        } else if (action === 'slot-type') {
          const t = el.dataset.type === 'dates' ? 'dates' : 'weekly';
          cardData.slots[idx].scheduleType = t;
          if (t === 'dates' && cardData.slots[idx].dates.length === 0) {
            cardData.slots[idx].dates = [getLocalTodayISO()];
          } else if (t === 'weekly' && cardData.slots[idx].days.length === 0) {
            cardData.slots[idx].days = ['星期一'];
          }
          renderCreateTab();
        } else if (action === 'slot-duplicate') {
          const copy = normalizeSlot(cardData.slots[idx]);
          cardData.slots.splice(idx + 1, 0, copy);
          renderCreateTab();
        } else if (action === 'slot-delete') {
          cardData.slots.splice(idx, 1);
          renderCreateTab();
        } else if (action === 'toggle-day') {
          const day = el.dataset.day || '';
          const arr = cardData.slots[idx].days;
          cardData.slots[idx].days = arr.includes(day)
            ? arr.filter((d) => d !== day)
            : sortDays([...arr, day]);
          renderCreateTab();
        } else if (action === 'day-preset') {
          const p = el.dataset.preset;
          if (p === 'weekdays') cardData.slots[idx].days = ['星期一', '星期二', '星期三', '星期四', '星期五'];
          else if (p === 'mwf') cardData.slots[idx].days = ['星期一', '星期三', '星期五'];
          else if (p === 'tt') cardData.slots[idx].days = ['星期二', '星期四'];
          else if (p === 'weekend') cardData.slots[idx].days = ['星期六', '星期日'];
          else if (p === 'all') cardData.slots[idx].days = [...DAYS_LIST];
          renderCreateTab();
        } else if (action === 'add-date') {
          const picker = tabCreateEl.querySelector<HTMLInputElement>(`#slot-date-picker-${idx}`);
          const dVal = picker?.value || '';
          if (dVal && !cardData.slots[idx].dates.includes(dVal)) {
            cardData.slots[idx].dates = sortDates([...cardData.slots[idx].dates, dVal]);
            renderCreateTab();
          } else if (dVal) {
            showToast(`已包含日期 ${formatDateDisplay(dVal)}`, 'info');
          }
        } else if (action === 'quick-date') {
          const offset = Number(el.dataset.offset || '0');
          const dVal = getOffsetDateISO(offset);
          if (!cardData.slots[idx].dates.includes(dVal)) {
            cardData.slots[idx].dates = sortDates([...cardData.slots[idx].dates, dVal]);
            renderCreateTab();
          } else {
            showToast(`已包含日期 ${formatDateDisplay(dVal)}`, 'info');
          }
        } else if (action === 'remove-date') {
          const dVal = el.dataset.date || '';
          cardData.slots[idx].dates = cardData.slots[idx].dates.filter((d) => d !== dVal);
          renderCreateTab();
        } else if (action === 'toggle-area') {
          const area = el.dataset.area || '';
          const arr = cardData.slots[idx].areas;
          cardData.slots[idx].areas = arr.includes(area)
            ? arr.filter((a) => a !== area)
            : [...arr, area];
          renderCreateTab();
        } else if (action === 'clear-areas') {
          cardData.slots[idx].areas = [];
          renderCreateTab();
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
          renderCreateTab();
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
            renderCreateTab();
          } else {
            renderCreateTab();
          }
        });
      }
    });

    tabCreateEl.querySelectorAll<HTMLSelectElement>('[data-slot-select-time]').forEach((sel) => {
      const idx = Number(sel.dataset.idx);
      const field = sel.dataset.slotSelectTime as 'endTime' | 'nextTime';
      sel.addEventListener('change', () => {
        cardData.slots[idx][field] = sel.value;
        renderCreateTab();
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
        renderCreateTab();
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
      renderCreateTab();
      showToast(
        `已匯入「${res.data.name}」（來源：${res.source === 'metadata' ? 'Metadata' : 'QR Code 備援'}）`,
        'success',
      );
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
        renderCreateTab();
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
      } else if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
        const res = await parseCardImageFile(file);
        if (res.ok && res.data && res.source) {
          upsertBatchRecord(res.data, res.source, file.name);
          parseLogs.unshift({
            filename: file.name,
            ok: true,
            statusText: res.source === 'metadata' ? '成功（Metadata）' : '成功（QR Code 備援）',
            name: res.data.name,
          });
        } else {
          parseLogs.unshift({
            filename: file.name,
            ok: false,
            statusText: res.reason || '讀取失敗（圖片過於模糊或非本網站產出）',
            name: '',
          });
        }
      } else {
        parseLogs.unshift({
          filename: file.name,
          ok: false,
          statusText: '讀取失敗（不支援的副檔名）',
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
          <div class="text-base font-black text-slate-900">拖曳或點擊選取多張名片圖檔 / CSV 檔案</div>
          <p class="text-xs text-slate-500 mt-1">支援 .png、.jpg、.jpeg（優先讀取 PNG Metadata，失敗自動切換右下角 QR Code 備援）與標準 .csv 批次匯入</p>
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
                              ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-xs font-bold">Metadata</span>`
                              : rec.source === 'qrcode'
                                ? `<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-xs font-bold">QR 備援</span>`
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
          renderCreateTab();
          showToast(`已將「${rec.data.name}」帶入編輯器`, 'success');
        } else if (act === 'delete') {
          batchRecords = batchRecords.filter((r) => r.id !== id);
          updateBatchBadge();
          renderBatchTab();
        }
      });
    });
  }

  // Tab 3 Google Maps + Grounding
  async function ensureMapInitialized(): Promise<void> {
    const mapContainer = tabMapEl.querySelector<HTMLElement>('#gmp-map-canvas');
    if (!mapContainer) return;

    if (mapInstance) {
      // Re-attach map div if tab re-rendered
      if (mapInstance.getDiv() !== mapContainer) {
        mapContainer.replaceWith(mapInstance.getDiv());
      }
      return;
    }

    if (mapInitializing) return;
    mapInitializing = true;
    mapError = '';
    try {
      mapInstance = await initCaregiverMap(mapContainer);
    } catch (err) {
      mapError = err instanceof Error ? err.message : 'Google 地圖載入失敗';
      const errBox = tabMapEl.querySelector<HTMLElement>('#map-init-error');
      if (errBox) {
        errBox.classList.remove('hidden');
        errBox.textContent = mapError;
      }
    } finally {
      mapInitializing = false;
    }
  }

  function renderMapTab(): void {
    const existingMapDiv = mapInstance?.getDiv() || null;

    const evalCardsHtml =
      routeEvaluations.length === 0
        ? `<div class="text-xs text-slate-500 py-4 text-center">點擊「評估目前名片銜接路線」即可在左側地圖繪製各時段移動路徑並比對空檔時間。</div>`
        : routeEvaluations
            .map((ev) => {
              const badgeCls =
                ev.feasibility === 'comfortable'
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                  : ev.feasibility === 'tight'
                    ? 'bg-amber-100 text-amber-800 border-amber-200'
                    : ev.feasibility === 'overdue'
                      ? 'bg-rose-100 text-rose-800 border-rose-200'
                      : 'bg-slate-100 text-slate-700 border-slate-200';
              return `
                <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-black text-slate-900">時段 ${ev.slotIndex + 1}（${escapeHtml(ev.travelMode)}）</span>
                    <span class="px-2 py-0.5 rounded-full border font-bold ${badgeCls}">${escapeHtml(ev.feasibilityLabel)}</span>
                  </div>
                  <div class="text-slate-600">${escapeHtml(ev.origin)} ➔ ${escapeHtml(ev.destination)}</div>
                  <div class="flex flex-wrap gap-3 font-bold text-slate-800">
                    <span>車程：${escapeHtml(ev.durationText)}</span>
                    <span>距離：${escapeHtml(ev.distanceText)}</span>
                    ${ev.gapMinutes !== null ? `<span>名片空檔：${ev.gapMinutes} 分鐘</span>` : ''}
                  </div>
                </div>
              `;
            })
            .join('');

    tabMapEl.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div class="lg:col-span-7 space-y-4">
          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 class="text-sm font-black text-slate-900 border-l-4 border-teal-600 pl-2.5">
                  目前名片路線銜接評估（${escapeHtml(cardData.name || '未填姓名')}）
                </h2>
                <p class="text-[11px] text-slate-500 mt-0.5">採用 Google Routes API 計算各時段起訖距離與時間，自動比對空檔寬裕度</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <select id="select-travel-mode" class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold">
                  <option value="TWO_WHEELER"${travelMode === 'TWO_WHEELER' ? ' selected' : ''}>機車</option>
                  <option value="DRIVING"${travelMode === 'DRIVING' ? ' selected' : ''}>汽車</option>
                  <option value="TRANSIT"${travelMode === 'TRANSIT' ? ' selected' : ''}>大眾運輸</option>
                  <option value="WALKING"${travelMode === 'WALKING' ? ' selected' : ''}>步行</option>
                </select>
                <button id="btn-eval-routes" type="button" class="px-3.5 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-bold hover:bg-teal-800 disabled:opacity-50" ${isEvaluatingRoutes ? 'disabled' : ''}>
                  ${isEvaluatingRoutes ? '計算中…' : '評估目前名片銜接路線'}
                </button>
              </div>
            </div>

            <div id="map-init-error" class="${mapError ? '' : 'hidden'} rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
              ${escapeHtml(mapError)}
            </div>

            <div id="gmp-map-canvas" class="w-full h-[420px] rounded-xl border border-slate-200 bg-slate-100 overflow-hidden"></div>

            ${
              routeErrors.length > 0
                ? `<div class="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">${routeErrors.map((e) => `<div>• ${escapeHtml(e)}</div>`).join('')}</div>`
                : ''
            }
            <div class="space-y-2">${evalCardsHtml}</div>
          </div>
        </div>

        <div class="lg:col-span-5 space-y-4">
          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <h2 class="text-sm font-black text-slate-900 border-l-4 border-sky-600 pl-2.5">Google 地圖周邊長照資源</h2>
            <p class="text-[11px] text-slate-500">結合 Google Maps 即時地點資訊，查詢鄰近長照機構、日照中心或交通地標。</p>
            <div class="flex gap-2">
              <input id="input-maps-grounding" type="text" value="${escapeHtml(mapsGroundingQuery)}"
                class="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm" placeholder="輸入欲查詢的地區與資源類型" />
              <button id="btn-maps-grounding" type="button" class="px-3.5 py-2 rounded-lg bg-sky-700 text-white text-xs font-bold hover:bg-sky-800 whitespace-nowrap disabled:opacity-50" ${isLoadingMapsGrounding ? 'disabled' : ''}>
                ${isLoadingMapsGrounding ? '查詢中…' : '查詢'}
              </button>
            </div>
            ${
              mapsGroundingError
                ? `<div class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 font-bold">${escapeHtml(mapsGroundingError)}</div>`
                : ''
            }
            ${
              mapsGroundingResult
                ? `
                  <div class="space-y-2.5">
                    <div class="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap">${escapeHtml(mapsGroundingResult.text)}</div>
                    ${
                      mapsGroundingResult.places.length > 0
                        ? `
                          <div class="space-y-1.5">
                            <div class="text-xs font-black text-slate-700">Google 地圖驗證地點來源：</div>
                            ${mapsGroundingResult.places
                              .map(
                                (p) => `
                                <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer"
                                  class="block rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-xs font-bold text-sky-900 hover:bg-sky-100">
                                  📍 ${escapeHtml(p.name || '開啟 Google 地圖地點')} ↗
                                </a>
                              `,
                              )
                              .join('')}
                          </div>
                        `
                        : ''
                    }
                  </div>
                `
                : ''
            }
          </div>

          <div class="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <h2 class="text-sm font-black text-slate-900 border-l-4 border-indigo-600 pl-2.5">長照補助與交通即時情報（Google 搜尋）</h2>
            <p class="text-[11px] text-slate-500">透過即時搜尋查核最新長照政策、補助標準、停班停課或道路施工資訊。</p>
            <div class="flex gap-2">
              <input id="input-search-grounding" type="text" value="${escapeHtml(searchGroundingQuery)}"
                class="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm" placeholder="輸入搜尋關鍵字" />
              <button id="btn-search-grounding" type="button" class="px-3.5 py-2 rounded-lg bg-indigo-700 text-white text-xs font-bold hover:bg-indigo-800 whitespace-nowrap disabled:opacity-50" ${isLoadingSearchGrounding ? 'disabled' : ''}>
                ${isLoadingSearchGrounding ? '搜尋中…' : '搜尋'}
              </button>
            </div>
            ${
              searchGroundingError
                ? `<div class="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 font-bold">${escapeHtml(searchGroundingError)}</div>`
                : ''
            }
            ${
              searchGroundingResult
                ? `
                  <div class="space-y-2.5">
                    <div class="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap">${escapeHtml(searchGroundingResult.text)}</div>
                    ${
                      searchGroundingResult.sources.length > 0
                        ? `
                          <div class="space-y-1">
                            <div class="text-xs font-black text-slate-700">參考網頁來源：</div>
                            <ul class="space-y-1">
                              ${searchGroundingResult.sources
                                .map(
                                  (s) => `
                                  <li>
                                    <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer"
                                      class="text-xs text-indigo-700 hover:underline font-medium break-all">
                                      🔗 ${escapeHtml(s.title || s.url)}
                                    </a>
                                  </li>
                                `,
                                )
                                .join('')}
                            </ul>
                          </div>
                        `
                        : ''
                    }
                  </div>
                `
                : ''
            }
          </div>
        </div>
      </div>
    `;

    // Re-attach live Google Map DOM element if already created
    if (existingMapDiv) {
      const placeholder = tabMapEl.querySelector('#gmp-map-canvas');
      if (placeholder) {
        existingMapDiv.className = 'w-full h-[420px] rounded-xl border border-slate-200 bg-slate-100 overflow-hidden';
        placeholder.replaceWith(existingMapDiv);
      }
    }

    tabMapEl.querySelector<HTMLSelectElement>('#select-travel-mode')?.addEventListener('change', (e) => {
      travelMode = (e.target as HTMLSelectElement).value as CaregiverTravelMode;
    });

    tabMapEl.querySelector('#btn-eval-routes')?.addEventListener('click', async () => {
      await ensureMapInitialized();
      if (!mapInstance) return;
      isEvaluatingRoutes = true;
      renderMapTab();
      const summary = await evaluateAndRenderRoutes(mapInstance, cardData.slots, travelMode);
      routeEvaluations = summary.evaluations;
      routeErrors = summary.errors;
      isEvaluatingRoutes = false;
      renderMapTab();
    });

    const mapsInput = tabMapEl.querySelector<HTMLInputElement>('#input-maps-grounding');
    mapsInput?.addEventListener('input', () => {
      mapsGroundingQuery = mapsInput.value;
    });
    tabMapEl.querySelector('#btn-maps-grounding')?.addEventListener('click', async () => {
      const q = mapsGroundingQuery.trim();
      if (!q) return;
      isLoadingMapsGrounding = true;
      mapsGroundingError = '';
      renderMapTab();

      let coords: { latitude: number; longitude: number } | null = null;
      try {
        if ('geolocation' in navigator) {
          coords = await new Promise<{ latitude: number; longitude: number } | null>((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (pos) =>
                resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
              () => resolve(null),
              { timeout: 3000 },
            );
          });
        }
        mapsGroundingResult = await queryMapsGrounding(q, coords);
      } catch (err) {
        mapsGroundingError = err instanceof Error ? err.message : '地圖情報查詢失敗';
      } finally {
        isLoadingMapsGrounding = false;
        renderMapTab();
      }
    });

    const searchInput = tabMapEl.querySelector<HTMLInputElement>('#input-search-grounding');
    searchInput?.addEventListener('input', () => {
      searchGroundingQuery = searchInput.value;
    });
    tabMapEl.querySelector('#btn-search-grounding')?.addEventListener('click', async () => {
      const q = searchGroundingQuery.trim();
      if (!q) return;
      isLoadingSearchGrounding = true;
      searchGroundingError = '';
      renderMapTab();
      try {
        searchGroundingResult = await querySearchGrounding(q);
      } catch (err) {
        searchGroundingError = err instanceof Error ? err.message : '搜尋失敗';
      } finally {
        isLoadingSearchGrounding = false;
        renderMapTab();
      }
    });
  }

  function renderModals(): void {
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
            renderCreateTab();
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
                      前案結束：${escapeHtml(s.endTime || '未填')} ${escapeHtml(`${s.endDist}${s.endRoad}` || '未填地點')}
                      ➔
                      ${s.noNext ? '<strong>無後續行程</strong>' : `${escapeHtml(s.nextTime || '未填')} ${escapeHtml(`${s.nextDist}${s.nextRoad}` || '未填地點')}`}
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
        renderCreateTab();
        showToast(`已將「${d.name}」帶入編輯器`, 'success');
      });
      return;
    }

    if (editingCustomTagIndex !== null) {
      const oldTag = customTags[editingCustomTagIndex] ?? '';
      modalContainer.innerHTML = `
        <div class="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div class="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-5 space-y-4">
            <h3 class="text-base font-black text-slate-900">編輯自訂標籤</h3>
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
        editingCustomTagIndex = null;
        renderModals();
      });
      modalContainer.querySelector('#btn-save-edit-tag')?.addEventListener('click', () => {
        const input = modalContainer.querySelector<HTMLInputElement>('#input-edit-tag-val');
        const nextVal = (input?.value || '').trim();
        if (!nextVal || editingCustomTagIndex === null) return;
        const allOthers = getAllAvailableTags().filter((t) => t !== oldTag);
        if (allOthers.includes(nextVal)) {
          showToast(`標籤「${nextVal}」已存在`, 'warn');
          return;
        }
        customTags[editingCustomTagIndex] = nextVal;
        saveCustomTags(customTags);
        cardData.tags = cardData.tags.map((t) => (t === oldTag ? nextVal : t));
        editingCustomTagIndex = null;
        renderModals();
        renderCreateTab();
        showToast('已更新自訂標籤', 'success');
      });
      return;
    }

    modalContainer.innerHTML = '';
  }

  // Initial render
  renderCreateTab();
  updateBatchBadge();
}
