const { startServer } = require('./app');

startServer().catch((err) => {
  console.error('[scj-api] 启动失败:', err?.message || err);
  process.exit(1);
});
