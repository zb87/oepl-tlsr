#!/usr/bin/env node
/**
 * Local preview proxy for OEPL AP web_ui.html.
 * Serves the local web_ui.html file at `/` while proxying API + WebSocket
 * traffic to a live OEPL Access Point without reflashing firmware.
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML = path.resolve(__dirname, '../components/oepl_ap/web_ui.html');

function parseArgs(argv) {
  const opts = {
    port: Number(process.env.PORT || 8088),
    host: process.env.HOST || '0.0.0.0',
    target: process.env.OEPL_AP_URL || 'http://oepl-ap.local',
    html: process.env.OEPL_HTML_PATH || DEFAULT_HTML,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: preview_ui_proxy.mjs [--port 8088] [--host 0.0.0.0] [--target http://oepl-ap.local] [--html path]'
      );
      process.exit(0);
    } else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg === '--html' && argv[i + 1]) {
      opts.html = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    throw new Error(`Invalid port: ${opts.port}`);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const targetUrl = new URL(opts.target);
const isHttps = targetUrl.protocol === 'https:';
const upstreamPort = Number(targetUrl.port || (isHttps ? 443 : 80));
const upstreamHost = targetUrl.hostname;
const upstreamHostHeader = targetUrl.host;
const basePath = targetUrl.pathname.replace(/\/+$/, '');

function resolveUpstreamPath(reqUrl) {
  const raw = reqUrl || '/';
  return basePath ? `${basePath}${raw.startsWith('/') ? raw : '/' + raw}` : raw;
}

function buildSafeRequestHeaders(incoming) {
  const out = {
    host: upstreamHostHeader,
    connection: 'close',
  };
  for (const name of ['content-type', 'content-length', 'transfer-encoding', 'accept']) {
    if (incoming[name] !== undefined) {
      out[name] = incoming[name];
    }
  }
  return out;
}

function copySafeResponseHeaders(incoming) {
  const out = {};
  for (const name of ['content-type', 'content-length', 'cache-control', 'transfer-encoding']) {
    if (incoming[name] !== undefined) {
      out[name] = incoming[name];
    }
  }
  return out;
}

async function serveLocalHtml(res) {
  try {
    const html = await fs.readFile(opts.html);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': String(html.length),
    });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Failed to read local HTML (${opts.html}): ${err.message}`);
  }
}

const server = http.createServer((req, res) => {
  const reqPath = (req.url || '/').split('?')[0];
  if ((req.method === 'GET' || req.method === 'HEAD') && (reqPath === '/' || reqPath === '/index.html')) {
    if (req.method === 'HEAD') {
      fs.stat(opts.html)
        .then((st) => {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Length': String(st.size),
          });
          res.end();
        })
        .catch((err) => {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(err.message);
        });
      return;
    }
    serveLocalHtml(res);
    return;
  }

  const isOta = req.url && (req.url.startsWith('/ap_ota') || req.url.startsWith('/tlsr_ota'));
  const client = isHttps ? https : http;
  const proxyReq = client.request(
    {
      hostname: upstreamHost,
      port: upstreamPort,
      path: resolveUpstreamPath(req.url),
      method: req.method,
      headers: buildSafeRequestHeaders(req.headers),
      agent: false,
      timeout: isOta ? 120000 : 15000,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, copySafeResponseHeaders(proxyRes.headers));
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error('Upstream request timeout'));
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `Upstream proxy error: ${err.message}` }));
    } else {
      res.destroy(err);
    }
  });

  req.on('aborted', () => proxyReq.destroy());
  req.pipe(proxyReq);
});

server.on('upgrade', (req, clientSocket, head) => {
  const wsKey = req.headers['sec-websocket-key'];
  if (!wsKey) {
    clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }

  const upstreamSocket = isHttps
    ? tls.connect({ host: upstreamHost, port: upstreamPort, servername: upstreamHost })
    : net.connect({ host: upstreamHost, port: upstreamPort });

  const cleanup = () => {
    if (!clientSocket.destroyed) clientSocket.destroy();
    if (!upstreamSocket.destroyed) upstreamSocket.destroy();
  };

  upstreamSocket.on('error', cleanup);
  clientSocket.on('error', cleanup);
  clientSocket.on('close', () => {
    if (!upstreamSocket.destroyed) upstreamSocket.destroy();
  });
  upstreamSocket.on('close', () => {
    if (!clientSocket.destroyed) clientSocket.destroy();
  });

  const connectEvent = isHttps ? 'secureConnect' : 'connect';
  upstreamSocket.once(connectEvent, () => {
    const lines = [
      `GET ${resolveUpstreamPath(req.url)} HTTP/1.1`,
      `Host: ${upstreamHostHeader}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${wsKey}`,
      `Sec-WebSocket-Version: ${req.headers['sec-websocket-version'] || '13'}`,
    ];
    if (req.headers['sec-websocket-protocol']) {
      lines.push(`Sec-WebSocket-Protocol: ${req.headers['sec-websocket-protocol']}`);
    }
    lines.push('', '');

    upstreamSocket.write(lines.join('\r\n'));
    if (head && head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });
});

server.listen(opts.port, opts.host, () => {
  console.log(`OEPL AP UI preview proxy listening on http://${opts.host}:${opts.port}`);
  console.log(`  Local HTML : ${opts.html}`);
  console.log(`  Upstream AP: ${targetUrl.origin}${basePath}`);
});
