const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');
const jwt = require('jsonwebtoken');
const { createApp } = require('./app');

const SECRET = 'test-secret';
let upstream, gateway, base, upstreamURL;

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const token = (claims, opts = { expiresIn: '5m' }) => jwt.sign(claims, SECRET, opts);
const access = token({ sub: 'user-1', role: 'wholesaler', typ: 'access' });

before(async () => {
  // Echo server standing in for every downstream service.
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
    });
  });
  // Raw upgrade: reply 101, send what we received as the first line, then echo bytes. Thread "forbidden" refuses.
  upstream.on('upgrade', (req, socket) => {
    if (req.url.includes('forbidden')) return socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.write(JSON.stringify({ url: req.url, headers: req.headers }) + '\n');
    socket.pipe(socket);
  });
  upstreamURL = `http://127.0.0.1:${await listen(upstream)}`;
  const services = { auth: upstreamURL, profile: upstreamURL, catalog: upstreamURL, media: upstreamURL, order: 'http://127.0.0.1:1', ledger: upstreamURL, qr: upstreamURL, counterfeit: upstreamURL, search: upstreamURL, inventory: upstreamURL, analytics: upstreamURL, notifications: upstreamURL, chat: upstreamURL, reviews: upstreamURL };
  const app = createApp({ services, secret: SECRET, rateLimitPerMinute: 1000 });
  gateway = http.createServer(app);
  gateway.on('upgrade', app.upgrade);
  base = `http://127.0.0.1:${await listen(gateway)}`;
});

after(() => {
  upstream.close();
  gateway.close();
});

const get = (path, headers = {}) => fetch(base + path, { headers });

test('public route proxies with path rewrite, query string and body', async () => {
  const r = await fetch(`${base}/api/v1/auth/login?x=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"email":"a@b.com"}',
  });
  assert.equal(r.status, 201);
  const echo = await r.json();
  assert.equal(echo.url, '/auth/login?x=1');
  assert.equal(echo.body, '{"email":"a@b.com"}');
  assert.equal(echo.headers['x-user-id'], undefined);
});

test('protected route without token is rejected', async () => {
  const r = await get('/api/v1/auth/me');
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.code, 'UNAUTHENTICATED');
});

test('valid token forwards identity and drops the bearer token', async () => {
  const r = await get('/api/v1/auth/me', { authorization: `Bearer ${access}` });
  const echo = await r.json();
  assert.equal(echo.headers['x-user-id'], 'user-1');
  assert.equal(echo.headers['x-user-role'], 'wholesaler');
  assert.equal(echo.headers.authorization, undefined);
});

test('client-supplied identity headers are stripped', async () => {
  const forged = { 'x-user-id': 'admin-id', 'x-user-role': 'admin' };
  let echo = await (await get('/api/v1/products', forged)).json();
  assert.equal(echo.headers['x-user-id'], undefined);
  assert.equal(echo.headers['x-user-role'], undefined);

  echo = await (await get('/api/v1/auth/me', { ...forged, authorization: `Bearer ${access}` })).json();
  assert.equal(echo.headers['x-user-id'], 'user-1');
  assert.equal(echo.headers['x-user-role'], 'wholesaler');
});

test('invalid, expired, wrong-type and wrong-algorithm tokens are rejected', async () => {
  const bad = [
    'Bearer not-a-jwt',
    `Bearer ${jwt.sign({ sub: 'u', role: 'x', typ: 'access' }, 'other-secret')}`,
    `Bearer ${token({ sub: 'u', role: 'x', typ: 'access' }, { expiresIn: '-1m' })}`,
    `Bearer ${token({ sub: 'u', role: 'x', typ: 'refresh' })}`,
    `Bearer ${jwt.sign({ sub: 'u', role: 'admin', typ: 'access' }, null, { algorithm: 'none' })}`,
    `Basic ${access}`,
  ];
  for (const authorization of bad) {
    const r = await get('/api/v1/auth/me', { authorization });
    assert.equal(r.status, 401, authorization);
    assert.equal((await r.json()).error.code, 'INVALID_TOKEN');
  }
});

test('public GET is open but writes need a token', async () => {
  assert.equal((await get('/api/v1/products/5')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/products`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/payments/webhook`, { method: 'POST' })).status, 502); // public, order upstream down
  assert.equal((await get('/api/v1/pieces/p1/verify')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/pieces/p1/handoffs`, { method: 'POST' })).status, 401);
  assert.equal((await get('/api/v1/pieces/mine')).status, 401);
  assert.equal((await get('/api/v1/pieces/mine/')).status, 401);
  assert.equal((await get('/api/v1/pieces/mine', { authorization: `Bearer ${access}` })).status, 201);
  assert.equal((await get('/api/v1/pieces/mine-1')).status, 201);
  assert.equal((await get('/api/v1/qr/abc/resolve')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/qr/abc/scan-log`, { method: 'POST' })).status, 201);
  assert.equal((await fetch(`${base}/api/v1/qr/p1/generate`, { method: 'POST' })).status, 401);
  assert.equal((await get('/api/v1/designs/d1')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/designs`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base}/api/v1/designs/match`, { method: 'POST' })).status, 401);
  assert.equal((await get('/api/v1/designs')).status, 201);
  assert.equal((await get('/api/v1/search?q=silk')).status, 201);
  assert.equal((await get('/api/v1/search/suggest?q=si')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/search/reindex`, { method: 'POST' })).status, 401);
  assert.equal((await get('/api/v1/inventory/5')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/inventory/5`, { method: 'PATCH' })).status, 401);
  assert.equal((await get('/api/v1/analytics/trends')).status, 201);
  assert.equal((await get('/api/v1/analytics/seller/w1/summary')).status, 401);
  assert.equal((await get('/api/v1/reviews?wholesalerId=w1')).status, 201);
  assert.equal((await fetch(`${base}/api/v1/reviews`, { method: 'POST' })).status, 401);
  assert.equal((await get('/api/v1/trust-score/w1')).status, 201);
  assert.equal((await get('/api/v1/notifications')).status, 401);
  assert.equal((await get('/api/v1/chat/threads')).status, 401);
});

test('internal endpoints are not routed, even with a token', async () => {
  for (const path of ['/api/v1/inventory/reserve', '/api/v1/inventory/release', '/api/v1/inventory/settle', '/api/v1/inventory/reserve/']) {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${access}` } });
    assert.equal(r.status, 404, path);
  }
  for (const path of ['/api/v1/chat/offers/abc', '/api/v1/chat/offers/abc/', '/api/v1/chat/offers', '/api/v1/chat/OFFERS/abc', '/api/v1/users/u1', '/api/v1/users/u1/']) {
    assert.equal((await get(path, { authorization: `Bearer ${access}` })).status, 404, path);
  }
});

test('changing a role is still routed', async () => {
  const r = await fetch(`${base}/api/v1/users/u1/role`, { method: 'PATCH', headers: { authorization: `Bearer ${access}` } });
  assert.equal(r.status, 201);
});

// fetch() normalises dot segments client-side, so send the raw path.
function rawPost(path) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { method: 'POST', headers: { authorization: `Bearer ${access}` } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

test('dot segments cannot reach internal routes', async () => {
  for (const path of ['/api/v1/inventory/x/../reserve', '/api/v1/inventory/%2e%2e/inventory/reserve', '/api/v1/inventory/x/%2E%2E/release', '/api/v1/inventory/x\\..\\reserve']) {
    assert.equal(await rawPost(path), 404, path);
  }
  assert.equal(await rawPost('/api/v1/inventory/5'), 201); // normal paths still proxy
});

test('percent-encoded letters are refused, real escapes are not', async () => {
  for (const path of ['/api/v1/inventory/reserv%65', '/api/v1/auth/logi%6E', '/api/v1/chat/%6fffers/x']) {
    assert.equal(await rawPost(path), 404, path);
  }
  assert.equal(await rawPost('/api/v1/designs/a%20b%C3%A9'), 201);
});

// Sends raw bytes and resolves with everything received once the gateway closes the connection.
function rawRequest(text, server = gateway) {
  return new Promise((resolve, reject) => {
    const c = net.connect(server.address().port, '127.0.0.1');
    let out = '';
    c.on('data', (d) => (out += d));
    c.on('close', () => resolve(out));
    c.on('error', reject);
    c.setTimeout(3000, () => c.destroy(new Error('gateway left the connection open')));
    c.write(text);
  });
}

test('an absolute request URL cannot choose the upstream host', async () => {
  const seen = [];
  const other = http.createServer((req, res) => {
    seen.push(req.url);
    res.end();
  });
  const port = await listen(other);
  const out = await rawRequest(`GET http://127.0.0.1:${port}/api/v1/products HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
  other.close();
  assert.match(out, /^HTTP\/1\.1 404 /);
  assert.deepEqual(seen, []);
});

test('unparseable URLs get 404 on HTTP and WebSocket', async () => {
  const http404 = await rawRequest('GET /api/v1///[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
  assert.match(http404, /^HTTP\/1\.1 404 /);
  const ws404 = await rawRequest('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  assert.match(ws404, /^HTTP\/1\.1 404 /);
});

test('an HTTP/1.0 client gets a plain body, not chunks', async () => {
  const out = await rawRequest('GET /api/v1/products HTTP/1.0\r\n\r\n');
  assert.doesNotMatch(out, /transfer-encoding/i);
  assert.equal(JSON.parse(out.split('\r\n\r\n')[1]).url, '/products');
});

test('a service dying mid-response ends the client response', async () => {
  const dying = http.createServer((req, res) => {
    res.writeHead(200, { 'content-length': 100 });
    res.write('part');
    setTimeout(() => req.socket.destroy(), 20);
  });
  const server = http.createServer(createApp({ services: { catalog: `http://127.0.0.1:${await listen(dying)}` }, secret: SECRET }));
  await listen(server);
  assert.match(await rawRequest('GET /api/v1/products HTTP/1.1\r\nHost: x\r\n\r\n', server), /part$/);
  server.close();
  dying.close();
});

test('a client leaving mid-upload closes the upstream request', { timeout: 5000 }, async () => {
  let upstreamClosed;
  const closed = new Promise((resolve) => (upstreamClosed = resolve));
  let client;
  const waiting = http.createServer((req) => {
    req.on('error', () => {});
    req.on('close', upstreamClosed);
    client.destroy(); // the request arrived; now the client leaves
  });
  const server = http.createServer(createApp({ services: { auth: `http://127.0.0.1:${await listen(waiting)}` }, secret: SECRET }));
  client = net.connect(await listen(server), '127.0.0.1');
  client.write('POST /api/v1/auth/login HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc');
  await closed;
  server.close();
  waiting.close();
});

test('bodies over the limit get 413, a 10 MiB upload passes', { timeout: 20_000 }, async () => {
  const upload = (mib) => fetch(`${base}/api/v1/media`, { method: 'POST', headers: { authorization: `Bearer ${access}` }, body: Buffer.alloc(mib * 1024 * 1024) });
  const r = await upload(13);
  assert.equal(r.status, 413);
  assert.equal((await r.json()).error.code, 'BODY_TOO_LARGE');
  assert.equal((await upload(10)).status, 201);
});

test('unknown route is 404 and an unreachable service is 502', async () => {
  assert.equal((await get('/api/v1/nope')).status, 404);
  assert.equal((await get('/api/v1/authx')).status, 404);
  const r = await get('/api/v1/orders', { authorization: `Bearer ${access}` });
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error.code, 'UPSTREAM_UNAVAILABLE');
});

test('aggregate health reports each service', async () => {
  const r = await get('/api/v1/health');
  const body = await r.json();
  assert.equal(r.status, 503); // order is unreachable
  assert.equal(body.data.services.order, 'down');
});

test('rate limit returns 429', async () => {
  const app = createApp({ services: { auth: upstreamURL }, secret: SECRET, rateLimitPerMinute: 2 });
  const server = http.createServer(app);
  const port = await listen(server);
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await fetch(`http://127.0.0.1:${port}/api/v1/products`)).status);
  server.close();
  assert.deepEqual(codes, [404, 404, 429]);
});

test('images do not count against the rate limit', async () => {
  const server = http.createServer(createApp({ services: { media: upstreamURL }, secret: SECRET, rateLimitPerMinute: 1 }));
  const port = await listen(server);
  const codes = [];
  for (const path of ['m1/content', 'm2/content', 'm1', 'm1', 'm1/content']) codes.push((await fetch(`http://127.0.0.1:${port}/api/v1/media/${path}`)).status);
  server.close();
  assert.deepEqual(codes, [201, 201, 201, 429, 201]);
});

test('login and signup each have their own tighter limit', async () => {
  const server = http.createServer(createApp({ services: { auth: upstreamURL }, secret: SECRET, authRateLimitPerMinute: 1 }));
  const port = await listen(server);
  const codes = [];
  for (const path of ['login', 'login', 'signup', 'signup', 'refresh', 'refresh']) codes.push((await fetch(`http://127.0.0.1:${port}/api/v1/auth/${path}`, { method: 'POST' })).status);
  server.close();
  assert.deepEqual(codes, [201, 429, 201, 429, 201, 201]);
});

// Statuses for n requests spread round-robin over gateways built from the given options.
async function hitAll(optsList, n) {
  const servers = optsList.map((o) => http.createServer(createApp({ services: { auth: upstreamURL }, secret: SECRET, ...o })));
  const ports = await Promise.all(servers.map(listen));
  const codes = [];
  for (let i = 0; i < n; i++) codes.push((await fetch(`http://127.0.0.1:${ports[i % ports.length]}/api/v1/products`)).status);
  servers.forEach((s) => s.close());
  return codes;
}

test('gateways sharing a counter share one limit', async () => {
  const counts = new Map();
  const shared = async (ip) => counts.set(ip, (counts.get(ip) || 0) + 1).get(ip);
  const opts = { rateLimitPerMinute: 2, countHits: shared };
  assert.deepEqual(await hitAll([opts, opts], 3), [404, 404, 429]);
});

test('behind a trusted proxy each X-Forwarded-For client gets its own limit, on HTTP and WebSocket', async () => {
  const app = createApp({ services: { auth: upstreamURL, chat: upstreamURL }, secret: SECRET, rateLimitPerMinute: 1, trustProxy: '1' });
  const server = http.createServer(app);
  server.on('upgrade', app.upgrade);
  const port = await listen(server);
  const hit = (ip) => fetch(`http://127.0.0.1:${port}/api/v1/products`, { headers: { 'x-forwarded-for': ip } }).then((r) => r.status);
  const ws = (ip) =>
    new Promise((resolve) => {
      const req = http.request(`http://127.0.0.1:${port}/api/v1/ws/chat/t1`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'x-forwarded-for': ip } });
      req.on('response', (res) => resolve(res.statusCode));
      req.end();
    });
  const codes = [await hit('203.0.113.1'), await hit('203.0.113.2'), await hit('203.0.113.1')];
  const wsCodes = [await ws('203.0.113.3'), await ws('203.0.113.4'), await ws('203.0.113.3')];
  server.close();
  assert.deepEqual(codes, [404, 404, 429]);
  assert.deepEqual(wsCodes, [401, 401, 429]); // 401: past the limiter, no token
});

test('rate limiter fails open when its store is down', async () => {
  const down = async () => {
    throw new Error('connection refused');
  };
  assert.deepEqual(await hitAll([{ rateLimitPerMinute: 1, countHits: down }], 2), [404, 404]);
});

test('websocket upgrade is rate limited', async () => {
  const app = createApp({ services: { chat: upstreamURL }, secret: SECRET, rateLimitPerMinute: 0 });
  const server = http.createServer(app);
  server.on('upgrade', app.upgrade);
  const port = await listen(server);
  const status = await new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${port}/api/v1/ws/chat/t1`, { headers: { connection: 'Upgrade', upgrade: 'websocket' } });
    req.on('response', (res) => resolve(res.statusCode));
    req.on('error', reject);
    req.end();
  });
  server.close();
  assert.equal(status, 429);
});

test('redis counter shares one window across gateways', { skip: !process.env.TEST_REDIS_URL && 'TEST_REDIS_URL not set' }, async () => {
  const Redis = require('ioredis');
  const { redisCounter } = require('./app');
  const clients = [new Redis(process.env.TEST_REDIS_URL), new Redis(process.env.TEST_REDIS_URL)];
  const stale = await clients[0].keys('ratelimit:*');
  if (stale.length) await clients[0].del(...stale);
  try {
    assert.deepEqual(await hitAll(clients.map((c) => ({ rateLimitPerMinute: 2, countHits: redisCounter(c) })), 3), [404, 404, 429]);
    const [key] = await clients[0].keys('ratelimit:*');
    const ttl = await clients[0].ttl(key);
    assert.ok(ttl > 0 && ttl <= 60, `ttl ${ttl}`);
  } finally {
    clients.forEach((c) => c.disconnect());
  }
});

// Opens a WebSocket-style upgrade through the gateway. Resolves {status} on refusal or {socket, first} on success.
function upgrade(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base + path, { headers: { connection: 'Upgrade', upgrade: 'websocket', ...headers } });
    req.on('response', (res) => resolve({ status: res.statusCode }));
    req.on('upgrade', (res, socket, head) => {
      // Bytes sent right after the 101 may already be in `head`.
      const done = (d) => resolve({ status: res.statusCode, socket, first: JSON.parse(d.toString().split('\n')[0]) });
      head.length ? done(head) : socket.once('data', done);
    });
    req.on('error', reject);
    req.end();
  });
}

test('websocket upgrade without a token is rejected', async () => {
  assert.equal((await upgrade('/api/v1/ws/notifications')).status, 401);
});

test('websocket upgrade with an invalid token is rejected', async () => {
  assert.equal((await upgrade('/api/v1/ws/notifications?access_token=nope')).status, 401);
});

test('websocket upgrade on an unknown path is 404', async () => {
  assert.equal((await upgrade('/api/v1/ws/other', { authorization: `Bearer ${access}` })).status, 404);
  assert.equal((await upgrade('/api/v1/ws/chat', { authorization: `Bearer ${access}` })).status, 404);
});

test('websocket upgrade forwards identity, strips the token and pipes both ways', async () => {
  const { status, socket, first } = await upgrade(`/api/v1/ws/chat/t1?access_token=${access}&x=1`, { 'x-user-id': 'spoofed' });
  assert.equal(status, 101);
  assert.equal(first.url, '/ws/chat/t1?x=1');
  assert.equal(first.headers['x-user-id'], 'user-1');
  assert.equal(first.headers['x-user-role'], 'wholesaler');
  assert.equal(first.headers.authorization, undefined);
  const echoed = new Promise((resolve) => socket.once('data', (d) => resolve(d.toString())));
  socket.write('ping');
  assert.equal(await echoed, 'ping');
  socket.destroy();
});

test('websocket closes when its token expires', { timeout: 5000 }, async () => {
  const brief = token({ sub: 'user-1', role: 'wholesaler', typ: 'access' }, { expiresIn: '2s' });
  const { status, socket } = await upgrade(`/api/v1/ws/chat/t1?access_token=${brief}`);
  assert.equal(status, 101);
  socket.on('error', () => {});
  await new Promise((resolve) => socket.on('close', resolve));
  assert.ok(Date.now() / 1000 >= jwt.decode(brief).exp - 0.1);
});

test('websocket upgrade refused by the service passes its status through', async () => {
  assert.equal((await upgrade('/api/v1/ws/chat/forbidden', { authorization: `Bearer ${access}` })).status, 403);
});
