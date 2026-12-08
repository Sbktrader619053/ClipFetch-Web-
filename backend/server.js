const config = require('./src/config');
const { createApp } = require('./src/app');
const { createYtDlpService, cleanupStaleTempDirs } = require('./src/services/ytDlpService');

const HOST = '0.0.0.0';
const ytDlpService = createYtDlpService();
const app = createApp({ ytDlpService });

// Clean up any leftover ephemeral downloads on startup and periodically
cleanupStaleTempDirs(0);
const cleanupInterval = setInterval(() => {
  cleanupStaleTempDirs();
}, 10 * 60 * 1000);
cleanupInterval.unref();

let stopBackgroundHealthChecks = () => {};

const server = app.listen(config.port, HOST, () => {
  console.log(`ClipFetch API listening on ${HOST}:${config.port} (${config.nodeEnv})`);
  // Start asynchronous engine availability probes only after the HTTP server is listening
  stopBackgroundHealthChecks = ytDlpService.startBackgroundHealthChecks();
});

// Protect against slow-header / hung-connection resource exhaustion while allowing full video streams
server.headersTimeout = 15000;
server.keepAliveTimeout = 65000;
server.requestTimeout = config.downloadTimeoutMs + 60000;

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down ClipFetch API gracefully...`);
  stopBackgroundHealthChecks();
  clearInterval(cleanupInterval);

  const forceExitTimer = setTimeout(() => {
    process.exit(0);
  }, 10000);
  if (typeof forceExitTimer.unref === 'function') {
    forceExitTimer.unref();
  }

  server.close(() => {
    Promise.resolve()
      .then(() => (typeof ytDlpService.shutdown === 'function' ? ytDlpService.shutdown() : undefined))
      .then(() => cleanupStaleTempDirs(0))
      .finally(() => process.exit(0));
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
