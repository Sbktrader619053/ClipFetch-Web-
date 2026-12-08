const crypto = require('crypto');
const http = require('http');
const net = require('net');
const { isPrivateOrLoopbackHost, resolveAndValidatePublicHost } = require('./urlValidator');

function parseConnectTarget(authority) {
  if (typeof authority !== 'string' || !authority || authority.length > 512) {
    return null;
  }

  // Block raw IPv6 bracket notation or embedded credentials/paths
  if (authority.startsWith('[') || authority.includes('@') || authority.includes('/') || /\s/.test(authority)) {
    return null;
  }

  const lastColon = authority.lastIndexOf(':');
  if (lastColon <= 0 || lastColon === authority.length - 1) {
    return null;
  }

  const host = authority.slice(0, lastColon).toLowerCase();
  const portStr = authority.slice(lastColon + 1);
  if (!/^\d{1,5}$/.test(portStr)) {
    return null;
  }

  const port = Number.parseInt(portStr, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  return { host, port };
}

function constantTimeEquals(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function writeSocketError(socket, statusCode, statusText) {
  if (!socket || socket.destroyed) return;
  try {
    socket.end(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    socket.destroy();
  }
}

/**
 * Local-only validating HTTPS CONNECT proxy for yt-dlp / FFmpeg subprocess egress.
 *
 * Security properties:
 * - Binds strictly to 127.0.0.1 on an ephemeral port with per-instance random Proxy-Authorization.
 * - Rejects all plain HTTP (cleartext) requests.
 * - Restricts CONNECT tunnels strictly to port 443 (unless overridden in tests).
 * - Rejects raw IP literals, localhost, .local, .internal, and metadata hostnames.
 * - Resolves DNS at connection time, verifies ALL A/AAAA records are public routable IPs
 *   (failing closed on DNS errors or mixed private/public responses), and connects directly
 *   to the pinned validated IP to prevent TOCTOU DNS rebinding.
 *
 * Note: Proxy routing is cooperative at the application/subprocess layer. Kernel- or VPC-level
 * egress firewalls are required for hard enforcement against any native binary ignoring proxy vars.
 */
function createEgressProxy(options = {}) {
  const allowedPorts = new Set(options.allowedPorts || [443]);
  const resolveHost = options.resolveHost || ((host) => resolveAndValidatePublicHost(host, { lookup: options.lookup }));
  const connectFn = options.connectFn || net.connect;
  const connectTimeoutMs = options.connectTimeoutMs ?? 15000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 60000;
  const logger = options.logger || console;

  const proxyUser = 'clipfetch';
  const proxyToken = crypto.randomBytes(24).toString('hex');
  const expectedAuthHeader = `Basic ${Buffer.from(`${proxyUser}:${proxyToken}`).toString('base64')}`;

  let server = null;
  let startPromise = null;
  let proxyUrl = null;
  const activeSockets = new Set();

  function trackSocket(socket) {
    activeSockets.add(socket);
    socket.once('close', () => {
      activeSockets.delete(socket);
    });
  }

  function isAuthorized(req) {
    const authHeader = req.headers['proxy-authorization'];
    if (typeof authHeader !== 'string') return false;
    return constantTimeEquals(authHeader, expectedAuthHeader);
  }

  function createServerInstance() {
    const srv = http.createServer((req, res) => {
      // Fail closed on all plain HTTP (non-CONNECT) proxy requests to enforce HTTPS-only egress
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        Connection: 'close',
      });
      res.end('Plain HTTP egress is blocked by security policy.');
    });

    srv.on('connect', async (req, clientSocket, head) => {
      trackSocket(clientSocket);
      clientSocket.setTimeout(idleTimeoutMs, () => {
        clientSocket.destroy();
      });

      if (!isAuthorized(req)) {
        writeSocketError(clientSocket, 407, 'Proxy Authentication Required');
        return;
      }

      const target = parseConnectTarget(req.url);
      if (!target) {
        writeSocketError(clientSocket, 400, 'Bad Request');
        return;
      }

      if (!allowedPorts.has(target.port)) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[ClipFetch] Egress proxy blocked disallowed port', { port: target.port });
        }
        writeSocketError(clientSocket, 403, 'Forbidden');
        return;
      }

      if (target.host.endsWith('.') || isPrivateOrLoopbackHost(target.host)) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[ClipFetch] Egress proxy blocked restricted hostname');
        }
        writeSocketError(clientSocket, 403, 'Forbidden');
        return;
      }

      let resolution;
      try {
        resolution = await resolveHost(target.host);
      } catch {
        resolution = { valid: false };
      }

      if (!resolution || !resolution.valid || !Array.isArray(resolution.addresses) || resolution.addresses.length === 0) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn('[ClipFetch] Egress proxy blocked destination after DNS validation');
        }
        writeSocketError(clientSocket, 403, 'Forbidden');
        return;
      }

      if (clientSocket.destroyed) {
        return;
      }

      // Prefer IPv4 when available for compatibility with IPv4-only container networks,
      // connecting strictly to the already-validated IP address (prevents DNS rebinding).
      const chosen =
        resolution.addresses.find((entry) => entry.family === 4) || resolution.addresses[0];

      const upstreamSocket = connectFn({
        host: chosen.address,
        port: target.port,
        family: chosen.family,
      });
      trackSocket(upstreamSocket);

      let connected = false;
      const connectTimer = setTimeout(() => {
        if (!connected) {
          upstreamSocket.destroy();
          writeSocketError(clientSocket, 504, 'Gateway Timeout');
        }
      }, connectTimeoutMs);
      if (typeof connectTimer.unref === 'function') {
        connectTimer.unref();
      }

      upstreamSocket.setTimeout(idleTimeoutMs, () => {
        upstreamSocket.destroy();
        clientSocket.destroy();
      });

      upstreamSocket.once('connect', () => {
        connected = true;
        clearTimeout(connectTimer);
        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length > 0) {
          upstreamSocket.write(head);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });

      upstreamSocket.on('error', () => {
        clearTimeout(connectTimer);
        if (!connected) {
          writeSocketError(clientSocket, 502, 'Bad Gateway');
        } else {
          clientSocket.destroy();
        }
      });

      clientSocket.on('error', () => {
        clearTimeout(connectTimer);
        upstreamSocket.destroy();
      });

      clientSocket.on('close', () => {
        clearTimeout(connectTimer);
        if (!upstreamSocket.destroyed) {
          upstreamSocket.destroy();
        }
      });
    });

    return srv;
  }

  async function ensureStarted() {
    if (proxyUrl && server && server.listening) {
      return proxyUrl;
    }
    if (startPromise) {
      return startPromise;
    }

    startPromise = new Promise((resolve, reject) => {
      const srv = createServerInstance();
      srv.once('error', (err) => {
        startPromise = null;
        reject(err);
      });
      srv.listen(0, '127.0.0.1', () => {
        if (typeof srv.unref === 'function') {
          srv.unref();
        }
        const addr = srv.address();
        server = srv;
        proxyUrl = `http://${proxyUser}:${proxyToken}@127.0.0.1:${addr.port}`;
        startPromise = null;
        resolve(proxyUrl);
      });
    });

    return startPromise;
  }

  async function close() {
    for (const sock of activeSockets) {
      try {
        sock.destroy();
      } catch {
        // Ignore socket destroy errors
      }
    }
    activeSockets.clear();

    const currentServer = server;
    server = null;
    proxyUrl = null;
    startPromise = null;

    if (!currentServer) return;
    await new Promise((resolve) => {
      currentServer.close(() => resolve());
    });
  }

  return {
    ensureStarted,
    close,
    getProxyUrl: () => proxyUrl,
  };
}

module.exports = {
  createEgressProxy,
  parseConnectTarget,
};
