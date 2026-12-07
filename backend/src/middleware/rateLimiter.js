const rateLimit = require('express-rate-limit');
const config = require('../config');

function createApiRateLimiter(overrides = {}) {
  return rateLimit({
    windowMs: overrides.windowMs || config.rateLimitWindowMs,
    max: overrides.max || config.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: 'Too many requests. Please wait a minute before trying again.',
      code: 'RATE_LIMITED',
    },
  });
}

module.exports = { createApiRateLimiter };
