import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { ScheduleRegion } from './src/types/outage.ts';
import { getDtekSchedule } from './server/dtekService.ts';

dotenv.config();

const PORT = 3000;

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  // Current schedule state for Kyiv city or Kyiv region
  app.get('/api/state', async (req, res) => {
    const region: ScheduleRegion =
      req.query.region === 'kyiv-city' ? 'kyiv-city' : 'kyiv-region';

    try {
      const schedule = await getDtekSchedule(region, false);
      res.json({
        schedule,
        scheduleError: null,
      });
    } catch (err) {
      res.json({
        schedule: null,
        scheduleError:
          err instanceof Error
            ? err.message
            : 'Не вдалося завантажити графік.',
      });
    }
  });

  // Force refresh schedule from upstream
  app.post('/api/schedule/refresh', async (req, res) => {
    const region: ScheduleRegion =
      req.query.region === 'kyiv-city' || req.body?.region === 'kyiv-city'
        ? 'kyiv-city'
        : 'kyiv-region';

    try {
      const schedule = await getDtekSchedule(region, true);
      res.json({
        ok: true,
        schedule,
        scheduleError: null,
      });
    } catch (err) {
      res.json({
        ok: false,
        schedule: null,
        scheduleError:
          err instanceof Error
            ? err.message
            : 'Не вдалося оновити графік.',
      });
    }
  });

  // Vite dev middleware or production static assets
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

void createApp();
