const Redis = require('ioredis');
const { createApp, redisCounter } = require('./app');

const PORT = process.env.PORT || 3000;

// With Redis every gateway instance shares one per-IP limit. Fail fast while it is down (the limiter then lets
// requests through) instead of queueing commands and stalling every request.
function hitCounter(url) {
  if (!url) return undefined; // in-memory, per instance
  const redis = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 500 });
  redis.on('error', (err) => console.error('redis:', err.message));
  return redisCounter(redis);
}

function requireEnv(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is required`);
    process.exit(1);
  }
  return v;
}

const app = createApp({
  secret: requireEnv('JWT_SECRET'),
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE) || 300,
  authRateLimitPerMinute: Number(process.env.AUTH_RATE_LIMIT_PER_MINUTE) || 30,
  countHits: hitCounter(process.env.REDIS_URL),
  trustProxy: process.env.TRUST_PROXY,
  services: {
    auth: requireEnv('AUTH_URL'),
    profile: requireEnv('PROFILE_URL'),
    catalog: requireEnv('CATALOG_URL'),
    media: requireEnv('MEDIA_URL'),
    order: requireEnv('ORDER_URL'),
    ledger: requireEnv('LEDGER_URL'),
    qr: requireEnv('QR_URL'),
    counterfeit: requireEnv('COUNTERFEIT_URL'),
    search: requireEnv('SEARCH_URL'),
    inventory: requireEnv('INVENTORY_URL'),
    analytics: requireEnv('ANALYTICS_URL'),
    notifications: requireEnv('NOTIFICATIONS_URL'),
    chat: requireEnv('CHAT_URL'),
    reviews: requireEnv('REVIEWS_URL'),
  },
});

const server = app.listen(PORT, () => {
  console.log(`API Gateway listening on port ${PORT}`);
});
// An async handler's rejection would otherwise end the process.
server.on('upgrade', (req, socket, head) => app.upgrade(req, socket, head).catch(() => socket.destroy()));

// Let requests in flight finish. Open WebSockets never do, so leave before Docker's 10s kill either way.
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000);
});
