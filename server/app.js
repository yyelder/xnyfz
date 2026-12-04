/**
 * Express 应用装配：控制器只解析请求/调用服务/格式化响应，不含业务逻辑。
 * 所有错误经统一中间件转成 { ok:false, error:{code,message} }。
 */
const express = require('express');
const cookieParser = require('cookie-parser');
const { errorHandler } = require('./middleware');
const { initDb } = require('./db/pool');
const { getConfig } = require('./config/store');

const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/user.routes');
const circuitRoutes = require('./routes/circuit.routes');
const configRoutes = require('./routes/config.routes');

function createApp() {
  const app = express();

  // 显式来源白名单：网页开发服务与 Electron（origin=null）
  const allowed = new Set([
    'null',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5176',
    'http://127.0.0.1:5176',
  ]);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });

  app.use(express.json({ limit: '8mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'scj-elec-sim-api', time: Date.now() });
  });
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/circuits', circuitRoutes);
  app.use('/api/config', configRoutes);

  app.use((_req, res) => res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } }));
  app.use(errorHandler);
  return app;
}

async function startServer() {
  await initDb();
  const port = Number(getConfig().server.port) || 3001;
  const app = createApp();
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`[scj-api] listening on http://127.0.0.1:${port}`);
  });
  return server;
}

module.exports = { createApp, startServer };
