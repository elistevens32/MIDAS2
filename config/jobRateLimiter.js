const redis = require('./redisConfig');

function createRateLimiter(options = {}) {
  const {
    windowMs = 60 * 1000, // 1 minute
    max = 100,
    keyGenerator = (req) => req.ip,
    prefix = 'http_rate_limit:'
  } = options;

  return async function httpRateLimiter(req, res, next) {
    try {
      const keyPart = keyGenerator(req);
      const key = `${prefix}${keyPart}`;

      const ttlMs = windowMs;

      const pipeline = redis.pipeline();
      pipeline.incr(key);
      pipeline.pttl(key);
      const results = await pipeline.exec();

      // results: [[null, count], [null, pttl]]
      const count = results?.[0]?.[1] || 0;
      let pttl = results?.[1]?.[1];

      if (pttl === -1) {
        await redis.pexpire(key, ttlMs);
        pttl = ttlMs;
      } else if (pttl === -2) {
        // Key was missing; ensure TTL set
        await redis.pexpire(key, ttlMs);
        pttl = ttlMs;
      }

      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - count)));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(pttl / 1000)));

      if (count > max) {
        return res.status(429).json({
          success: false,
          error: 'Too many requests, please try again later'
        });
      }

      return next();
    } catch (err) {
      // On Redis errors, fail open
      return next();
    }
  };
}

module.exports = { createRateLimiter };


