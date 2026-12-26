import { setOptions, importLibrary } from '@googlemaps/js-api-loader';
import { TAICHUNG_CENTER } from '../constants';
import type { RouteEvaluation, TimeSlot } from '../types';
import { timeToMinutes } from './cardCodec';

const ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

let loaderConfigured = false;
let quotaErrorLatched = false;

let activePolylines: google.maps.Polyline[] = [];
let activeMarkers: google.maps.marker.AdvancedMarkerElement[] = [];

export type CaregiverTravelMode = 'TWO_WHEELER' | 'DRIVING' | 'TRANSIT' | 'WALKING';

const TRAVEL_MODE_LABELS: Record<CaregiverTravelMode, string> = {
  TWO_WHEELER: '機車',
  DRIVING: '汽車',
  TRANSIT: '大眾運輸',
  WALKING: '步行',
};

function notifyQuotaErrorIfMatched(err: unknown): boolean {
  const msg = String(err ?? '');
  if (/OverQuotaMapError|QuotaExceededError|OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED|\b429\b/i.test(msg)) {
    quotaErrorLatched = true;
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    return true;
  }
  return false;
}

function ensureLoaderConfigured(): void {
  if (loaderConfigured) return;
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    throw new Error('尚未設定 Google Maps API 金鑰（VITE_GOOGLE_MAPS_API_KEY）。');
  }
  setOptions({
    key: apiKey,
    v: 'weekly',
    language: 'zh-TW',
    region: 'TW',
  });
  loaderConfigured = true;
}

export function clearMapOverlays(): void {
  activePolylines.forEach((pl) => pl.setMap(null));
  activePolylines = [];
  activeMarkers.forEach((mk) => {
    mk.map = null;
  });
  activeMarkers = [];
}

export async function initCaregiverMap(container: HTMLElement): Promise<google.maps.Map> {
  ensureLoaderConfigured();
  const { Map } = (await importLibrary('maps')) as google.maps.MapsLibrary;
  await importLibrary('marker');
  await importLibrary('routes');

  const map = new Map(container, {
    center: TAICHUNG_CENTER,
    zoom: 12,
    mapId: 'DEMO_MAP_ID',
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: true,
    internalUsageAttributionIds: [ATTRIBUTION_ID],
  });

  return map;
}

function buildTaichungAddress(dist: string, road: string): string {
  const d = (dist || '').trim();
  const r = (road || '').trim();
  if (!d && !r) return '';
  if (d.startsWith('台灣') || d.startsWith('臺') || d.startsWith('台') || /[市縣]/.test(d)) {
    return `${d}${r}`;
  }
  return `台中市${d}${r}`;
}

function formatDurationZh(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `約 ${h} 小時 ${m} 分鐘` : `約 ${h} 小時`;
  }
  return `約 ${mins} 分鐘`;
}

function formatDistanceZh(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} 公里`;
  }
  return `${Math.round(meters)} 公尺`;
}

const SLOT_COLORS = ['#0F766E', '#2563EB', '#D97706', '#7C3AED', '#DB2777'];

export interface RouteEvaluationSummary {
  evaluations: RouteEvaluation[];
  errors: string[];
}

export async function evaluateAndRenderRoutes(
  map: google.maps.Map,
  slots: TimeSlot[],
  travelMode: CaregiverTravelMode,
): Promise<RouteEvaluationSummary> {
  clearMapOverlays();

  const evaluations: RouteEvaluation[] = [];
  const errors: string[] = [];

  if (quotaErrorLatched) {
    return {
      evaluations,
      errors: ['目前已達 Demo 金鑰配額上限，已暫停路線運算。'],
    };
  }

  let RouteClass: typeof google.maps.routes.Route;
  let LatLngBoundsClass: typeof google.maps.LatLngBounds;
  try {
    ensureLoaderConfigured();
    const routesLib = (await importLibrary('routes')) as google.maps.RoutesLibrary;
    const coreLib = (await importLibrary('core')) as google.maps.CoreLibrary;
    RouteClass = routesLib.Route;
    LatLngBoundsClass = coreLib.LatLngBounds;
  } catch (err) {
    notifyQuotaErrorIfMatched(err);
    return {
      evaluations,
      errors: [err instanceof Error ? err.message : '無法載入 Google Routes 函式庫'],
    };
  }

  const combinedBounds = new LatLngBoundsClass();
  let hasBounds = false;

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.noNext) continue;

    const origin = buildTaichungAddress(slot.endDist, slot.endRoad);
    const destination = buildTaichungAddress(slot.nextDist, slot.nextRoad);
    if (!origin || !destination) continue;

    try {
      const request: google.maps.routes.ComputeRoutesRequest = {
        origin,
        destination,
        travelMode: travelMode as google.maps.TravelMode,
        fields: ['durationMillis', 'distanceMeters', 'localizedValues', 'path', 'legs', 'viewport'],
        language: 'zh-TW',
        region: 'TW',
        internalUsageAttributionIds: [ATTRIBUTION_ID],
      };

      const { routes } = await RouteClass.computeRoutes(request);
      const route = routes?.[0];
      if (!route) {
        errors.push(`時段 ${i + 1}（${origin} → ${destination}）找不到可用路線。`);
        continue;
      }

      const color = SLOT_COLORS[i % SLOT_COLORS.length];
      const polylines = route.createPolylines({
        polylineOptions: {
          strokeColor: color,
          strokeOpacity: 0.9,
          strokeWeight: 5,
        },
      });
      polylines.forEach((pl) => {
        pl.setMap(map);
        activePolylines.push(pl);
      });

      const markers = await route.createWaypointAdvancedMarkers((defaultOpts, details) => {
        const isOrigin = details.index === 0;
        const badge = document.createElement('div');
        badge.className =
          'px-2.5 py-1 rounded-full text-xs font-bold text-white shadow-md border-2 border-white whitespace-nowrap';
        badge.style.backgroundColor = isOrigin ? color : '#1E293B';
        badge.textContent = isOrigin ? `時段${i + 1} 起` : `時段${i + 1} 迄`;
        return {
          ...defaultOpts,
          title: isOrigin ? `時段 ${i + 1} 前案結束：${origin}` : `時段 ${i + 1} 後案開始：${destination}`,
          content: badge,
        };
      });
      markers.forEach((mk) => {
        mk.map = map;
        activeMarkers.push(mk);
      });

      if (route.viewport) {
        combinedBounds.union(route.viewport);
        hasBounds = true;
      } else if (route.path && route.path.length > 0) {
        route.path.forEach((pt) => combinedBounds.extend({ lat: pt.lat, lng: pt.lng }));
        hasBounds = true;
      }

      const durationSeconds = route.durationMillis ? Math.round(route.durationMillis / 1000) : 0;
      const distanceMeters = route.distanceMeters ?? 0;

      const endMins = timeToMinutes(slot.endTime);
      const nextMins = timeToMinutes(slot.nextTime);
      const gapMinutes =
        endMins !== null && nextMins !== null && nextMins > endMins ? nextMins - endMins : null;

      let feasibility: RouteEvaluation['feasibility'] = 'unknown';
      let feasibilityLabel = '未填寫前後時間，無法比對空檔';

      if (gapMinutes !== null && durationSeconds > 0) {
        const travelMins = Math.ceil(durationSeconds / 60);
        const buffer = gapMinutes - travelMins;
        if (buffer >= 15) {
          feasibility = 'comfortable';
          feasibilityLabel = `時間充裕（剩餘緩衝約 ${buffer} 分鐘）`;
        } else if (buffer >= 0) {
          feasibility = 'tight';
          feasibilityLabel = `時間偏緊（僅剩約 ${buffer} 分鐘緩衝）`;
        } else {
          feasibility = 'overdue';
          feasibilityLabel = `可能來不及（不足約 ${Math.abs(buffer)} 分鐘）`;
        }
      }

      evaluations.push({
        slotIndex: i,
        origin,
        destination,
        travelMode: TRAVEL_MODE_LABELS[travelMode],
        durationSeconds,
        durationText:
          route.localizedValues?.duration || (durationSeconds > 0 ? formatDurationZh(durationSeconds) : '—'),
        distanceMeters,
        distanceText:
          route.localizedValues?.distance || (distanceMeters > 0 ? formatDistanceZh(distanceMeters) : '—'),
        gapMinutes,
        feasibility,
        feasibilityLabel,
      });
    } catch (err) {
      const isQuota = notifyQuotaErrorIfMatched(err);
      const msg = err instanceof Error ? err.message : String(err);
      if (isQuota) {
        errors.push('已達 Google Maps 配額上限，請稍後再試或改用自行申請的金鑰。');
        break;
      }
      errors.push(`時段 ${i + 1}（${origin} → ${destination}）路線運算失敗：${msg}`);
    }
  }

  if (hasBounds) {
    map.fitBounds(combinedBounds, { top: 48, right: 48, bottom: 48, left: 48 });
  } else {
    map.setCenter(TAICHUNG_CENTER);
    map.setZoom(12);
  }

  return { evaluations, errors };
}
