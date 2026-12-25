import express from 'express';
import cors from 'cors';
import { router } from './routes.js';
import { handleMcpRequest } from './mcp.js';
import { ApiError, errorPayload } from './services.js';
import { initializeDatabase } from './db.js';

const app = express();
const port = Number(process.env.PORT || 3001);
let databaseReady: Promise<void> | undefined;

function ensureDatabaseReady(): Promise<void> {
  databaseReady ??= initializeDatabase();
  return databaseReady;
}

app.use(cors({
  origin: process.env.CORS_ORIGIN?.split(',').map((value) => value.trim()) || true,
  credentials: true,
}));
app.use(express.json({ limit: '1mb' }));
app.use((_req, _res, next) => {
  void ensureDatabaseReady().then(() => next()).catch(next);
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'Twiggy Commerce API', status: 'healthy' });
});

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Twiggy Genie API</title>
    <style>
      :root { font-family: Inter, system-ui, sans-serif; color: #20232a; background: #f7f8fa; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
      main { width: min(720px, calc(100% - 40px)); background: white; border-radius: 18px; padding: 28px; box-shadow: 0 16px 50px rgba(31,35,44,.10); }
      .brand { display: flex; align-items: center; gap: 12px; }
      .mark { width: 44px; height: 44px; border-radius: 14px; background: #ff5a1f; color: white; display: grid; place-items: center; font-weight: 900; }
      h1 { margin: 0; font-size: 26px; }
      p { color: #69707d; line-height: 1.6; }
      .links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 18px; }
      a { border: 1px solid #e8eaee; border-radius: 11px; padding: 12px; color: #20232a; text-decoration: none; font-weight: 700; }
      a.primary { background: #ff5a1f; border-color: #ff5a1f; color: white; }
      code { display: block; margin-top: 16px; border-radius: 9px; background: #17181c; color: #a7efc5; padding: 12px; overflow-wrap: anywhere; }
      @media (max-width: 560px) { .links { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <main>
      <div class="brand"><div class="mark">TG</div><h1>Twiggy Genie API</h1></div>
      <p>Commerce REST API, Streamable HTTP MCP server, authentication, cart, preview confirmation, and order lifecycle services are running.</p>
      <div class="links">
        <a class="primary" href="http://localhost:5173/">Open Genie web app</a>
        <a href="/api/health">API health</a>
        <a href="/api/eval/token">Eval token (POST)</a>
        <a href="/api/profile">Profile (requires bearer token)</a>
      </div>
      <code>POST /api/eval/token
Authorization: Bearer &lt;token&gt;
POST /api/orders/preview
POST /api/orders
MCP: /mcp</code>
    </main>
  </body>
</html>`);
});

app.all(['/mcp', '/api/mcp'], (req, res, next) => {
  void handleMcpRequest(req, res, next);
});

app.use(router);

app.use((_req, res) => {
  res.status(404).json({
    ok: false,
    error: {
      code: 'NOT_FOUND',
      message: 'Route not found.',
    },
  });
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof ApiError) {
    res.status(error.status).json(errorPayload(error));
    return;
  }
  console.error('Unhandled API error:', error);
  res.status(500).json({
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
    },
  });
});

export { app };
export default app;

if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  void ensureDatabaseReady().then(() => {
    app.listen(port, () => {
      console.log(`Twiggy API listening on http://localhost:${port}`);
      console.log(`MCP endpoint: http://localhost:${port}/mcp`);
    });
  }).catch((error: unknown) => {
    console.error('Failed to initialize database:', error);
    process.exitCode = 1;
  });
}
