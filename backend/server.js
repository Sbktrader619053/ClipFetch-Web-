const config = require('./src/config');
const { createApp } = require('./src/app');
const { cleanupStaleTempDirs } = require('./src/services/ytDlpService');

const app = createApp();

// Clean up any leftover ephemeral downloads on startup and periodically
cleanupStaleTempDirs(0);
const cleanupInterval = setInterval(() => {
  cleanupStaleTempDirs();
}, 10 * 60 * 1000);
cleanupInterval.unref();

const server = app.listen(config.port, () => {
  console.log(`ClipFetch API listening on port ${config.port} (${config.nodeEnv})`);
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down ClipFetch API gracefully...`);
  clearInterval(cleanupInterval);
  server.close(() => {
    cleanupStaleTempDirs(0).finally(() => process.exit(0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
