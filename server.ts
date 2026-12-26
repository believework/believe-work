import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface CitationSource {
  url: string;
  title?: string;
}

interface GroundedPlace {
  name?: string;
  url: string;
  reviewSnippets?: unknown[];
}

function getApiErrorStatus(err: unknown): number {
  const status = (err as { status?: number; statusCode?: number })?.status
    ?? (err as { statusCode?: number })?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 600) return status;
  return 500;
}

function getApiErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.post('/api/ai/search', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: '尚未設定 GEMINI_API_KEY，請於 Settings > Secrets 確認金鑰設定。',
      });
      return;
    }

    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query) {
      res.status(400).json({ error: '請輸入要查詢的內容。' });
      return;
    }

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: query,
        system_instruction:
          '你是一位熟悉台灣長期照顧服務（特別是台中市居家服務派案）的資訊助理。請使用繁體中文，條列式、簡潔清楚地回答最新法規、補助、交通路況或派案相關問題，並附上重點整理。',
        tools: [{ type: 'google_search' }],
        store: false,
      });

      const sourcesByUrl = new Map<string, CitationSource>();
      for (const step of interaction.steps ?? []) {
        if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text') {
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'url_citation' && ann.url && !sourcesByUrl.has(ann.url)) {
                  sourcesByUrl.set(ann.url, { url: ann.url, title: ann.title });
                }
              }
            }
          }
        }
      }

      res.json({
        text: interaction.output_text ?? '未取得相關搜尋結果。',
        sources: Array.from(sourcesByUrl.values()),
      });
    } catch (err) {
      const status = getApiErrorStatus(err);
      const message = getApiErrorMessage(err);
      console.error('[/api/ai/search] error:', message);
      res.status(status).json({ error: `即時搜尋失敗：${message}` });
    }
  });

  app.post('/api/ai/maps-grounding', async (req: Request, res: Response) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: '尚未設定 GEMINI_API_KEY，請於 Settings > Secrets 確認金鑰設定。',
      });
      return;
    }

    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query) {
      res.status(400).json({ error: '請輸入要查詢的地點或周邊需求。' });
      return;
    }

    const latRaw = req.body?.latitude;
    const lngRaw = req.body?.longitude;
    const hasCoords =
      typeof latRaw === 'number' &&
      typeof lngRaw === 'number' &&
      Number.isFinite(latRaw) &&
      Number.isFinite(lngRaw);

    try {
      const mapsTool: { type: 'google_maps'; latitude?: number; longitude?: number } = {
        type: 'google_maps',
      };
      if (hasCoords) {
        mapsTool.latitude = latRaw;
        mapsTool.longitude = lngRaw;
      }

      // IMPORTANT: Never combine JSON response_format with google_maps grounding
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: query,
        system_instruction:
          '你是一位熟悉台中市居家服務與周邊資源的地點助理。請使用繁體中文整理真實存在的地點資訊（如日照中心、醫院、診所、藥局、社區據點、便利商店、停車場或無障礙路線重點），避免冗長敘述。',
        tools: [mapsTool],
        store: false,
      });

      const placesByUrl = new Map<string, GroundedPlace>();
      for (const step of interaction.steps ?? []) {
        if (step.type === 'google_maps_result') {
          const results = (step as { result?: Array<{ places?: Array<{ name?: string; url?: string; review_snippets?: unknown[] }> }> }).result ?? [];
          for (const resGroup of results) {
            for (const place of resGroup.places ?? []) {
              if (place.url && !placesByUrl.has(place.url)) {
                placesByUrl.set(place.url, {
                  name: place.name,
                  url: place.url,
                  reviewSnippets: place.review_snippets,
                });
              }
            }
          }
        } else if (step.type === 'model_output') {
          for (const block of step.content ?? []) {
            if (block.type === 'text') {
              for (const ann of block.annotations ?? []) {
                if (ann.type === 'place_citation' && ann.url && !placesByUrl.has(ann.url)) {
                  placesByUrl.set(ann.url, {
                    name: ann.name,
                    url: ann.url,
                    reviewSnippets: ann.review_snippets,
                  });
                } else if (ann.type === 'url_citation' && ann.url && !placesByUrl.has(ann.url)) {
                  placesByUrl.set(ann.url, {
                    name: ann.title,
                    url: ann.url,
                  });
                }
              }
            }
          }
        }
      }

      res.json({
        text: interaction.output_text ?? '未取得相關地點資訊。',
        places: Array.from(placesByUrl.values()),
      });
    } catch (err) {
      const status = getApiErrorStatus(err);
      const message = getApiErrorMessage(err);
      console.error('[/api/ai/maps-grounding] error:', message);
      res.status(status).json({ error: `地圖地點情報查詢失敗：${message}` });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
