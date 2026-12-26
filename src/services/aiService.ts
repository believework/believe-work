import type { AIMapsResponse, AISearchResponse } from '../types';

export async function querySearchGrounding(query: string): Promise<AISearchResponse> {
  const res = await fetch('/api/ai/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });

  if (res.status === 429) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }

  const data = (await res.json()) as AISearchResponse;
  if (!res.ok) {
    throw new Error(data.error || `搜尋請求失敗（HTTP ${res.status}）`);
  }
  return data;
}

export async function queryMapsGrounding(
  query: string,
  coords?: { latitude: number; longitude: number } | null,
): Promise<AIMapsResponse> {
  const res = await fetch('/api/ai/maps-grounding', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query,
      ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
    }),
  });

  if (res.status === 429) {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }

  const data = (await res.json()) as AIMapsResponse;
  if (!res.ok) {
    throw new Error(data.error || `地圖情報請求失敗（HTTP ${res.status}）`);
  }
  return data;
}
