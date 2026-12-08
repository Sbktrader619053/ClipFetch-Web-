/**
 * In-memory per-instance download concurrency guard.
 *
 * Limits simultaneous active download jobs on a single Node.js backend instance
 * (default: 2) to prevent CPU, RAM, and ephemeral disk exhaustion.
 *
 * Limitation: Because this counter is maintained in process memory, it enforces
 * a per-instance cap rather than a globally shared limit across multiple horizontally
 * scaled backend instances.
 */
function createDownloadConcurrencyGuard(options = {}) {
  const maxConcurrent =
    Number.isInteger(options.maxConcurrent) && options.maxConcurrent >= 1 ? options.maxConcurrent : 2;
  let active = 0;

  function tryAcquire() {
    // Synchronous check-and-increment avoids race conditions in the single-threaded event loop
    if (active >= maxConcurrent) {
      return {
        acquired: false,
        active,
        max: maxConcurrent,
        release: () => {},
      };
    }

    active += 1;
    let released = false;

    const release = () => {
      if (released) return;
      released = true;
      active = Math.max(0, active - 1);
    };

    return {
      acquired: true,
      active,
      max: maxConcurrent,
      release,
    };
  }

  function getStats() {
    return {
      active,
      max: maxConcurrent,
    };
  }

  return {
    tryAcquire,
    getStats,
  };
}

module.exports = {
  createDownloadConcurrencyGuard,
};
