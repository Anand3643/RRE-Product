'use strict';
/**
 * For a computer that lets no program listen on a network port (security software, locked-down policy: every port answers
 * "listen EACCES"). The server then listens on a Windows named pipe, which needs no network permission, and the window's
 * requests for ORIGIN are handed to that pipe inside the program. Nothing is listening on ORIGIN's port and none is needed.
 */
const http = require('http');

const ORIGIN = 'http://localhost:48999';
const NO_BODY = new Set([101, 204, 205, 304]);

/** one request to the server behind the pipe; resolves with { status, headers, body } */
function send(socketPath, { method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const h = { ...headers, host: new URL(ORIGIN).host };
    delete h['content-length'];
    if (body && body.length) h['content-length'] = String(body.length);
    const req = http.request({ socketPath, method, path, headers: h }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body && body.length) req.write(body);
    req.end();
  });
}

/** protocol and net are Electron's; every other address goes to the network as before */
function install(protocol, net, socketPath) {
  protocol.handle('http', async (request) => {
    const url = new URL(request.url);
    if (url.origin !== ORIGIN) return net.fetch(request, { bypassCustomProtocolHandlers: true });
    const body = ['GET', 'HEAD'].includes(request.method) ? null : Buffer.from(await request.arrayBuffer());
    const r = await send(socketPath, { method: request.method, path: url.pathname + url.search, headers: Object.fromEntries(request.headers), body });
    const headers = new Headers();
    for (const [k, v] of Object.entries(r.headers)) {
      if (['connection', 'keep-alive', 'transfer-encoding'].includes(k)) continue;
      for (const one of [].concat(v)) headers.append(k, one);
    }
    return new Response(NO_BODY.has(r.status) || request.method === 'HEAD' ? null : r.body, { status: r.status, headers });
  });
}

module.exports = { ORIGIN, send, install };
