const fs = require('fs');
const path = require('path');
const net = require('net');
const express = require('express');
const dns = require('dns').promises;

const configPath = path.join(__dirname, 'config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const app = express();
const PORT = process.env.PORT || config.port || 8080;
const HOST = process.env.HOST || config.host || '0.0.0.0';
const IRC_PORT = config.ircPort || 6667;
const POLL_INTERVAL_MS = config.pollIntervalMs ?? 15 * 60 * 1000;
const RESPONSE_TIMEOUT_MS = config.responseTimeoutMs ?? 30000;
const UI_REFRESH_MS = config.uiRefreshMs ?? 2000;
const NICK_PREFIX = config.nickPrefix || 'MonBot';
const REALNAME = config.realname || 'Monitoring Dashboard';
const GEO_API_URL_TEMPLATE =
    config.geoApiUrlTemplate || 'http://ip-api.com/json/{ip}?fields=city,country,as';
const servers = Array.isArray(config.servers) ? config.servers : [];

app.use(express.static('public'));

// Serve index.html from the project root so "/" works out of the box
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const metrics = {};
servers.forEach(host => {
    metrics[host] = {
        status: 'pending',
        reportedHost: 'Waiting for poll...',
        latency: '-',
        localUsers: 0,
        globalUsers: 0,
        upstreamConnections: 0,
        lastChecked: null,
        ip: 'Resolving...',
        location: 'Fetching...',
        asn: 'Fetching...'
    };
});

async function resolveGeo(host) {
    try {
        const records = await dns.resolve4(host);
        const ip = records[0];
        metrics[host].ip = ip;

        const geoUrl = GEO_API_URL_TEMPLATE.replace('{ip}', encodeURIComponent(ip));
        const res = await fetch(geoUrl);
        const data = await res.json();
        if (data.city) {
            metrics[host].location = `${data.city}, ${data.country}`;
            metrics[host].asn = data.as || 'Unknown ASN';
        } else {
            metrics[host].location = 'Unknown Location';
            metrics[host].asn = 'Unknown ASN';
        }
    } catch (err) {
        console.error(`Lookup failed for ${host}: ${err.message}`);
        if (metrics[host].ip === 'Resolving...') {
            metrics[host].ip = 'DNS Error';
        }
        metrics[host].location = 'Lookup Failed';
        metrics[host].asn = 'Lookup Failed';
    }
}

function pollServer(host) {
    metrics[host].lastChecked = Date.now();
    metrics[host].status = 'polling';
    metrics[host].reportedHost = 'Polling...';

    const socket = new net.Socket();
    let buffer = '';
    let pingStart = 0;
    let responded = false;
    let settled = false;

    const cleanup = () => {
        clearTimeout(responseTimer);
        socket.removeAllListeners();
        if (!socket.destroyed) {
            socket.destroy();
        }
    };

    const markUnreachable = reason => {
        if (settled) return;
        settled = true;
        cleanup();
        metrics[host].status = 'unreachable';
        metrics[host].reportedHost = reason || 'Unreachable';
        metrics[host].latency = '-';
    };

    const responseTimer = setTimeout(() => {
        if (!responded) {
            markUnreachable('No response within timeout');
        }
    }, RESPONSE_TIMEOUT_MS);

    socket.connect(IRC_PORT, host, () => {
        if (settled) return;
        const nick = `${NICK_PREFIX}${Math.floor(Math.random() * 10000)}`;
        socket.write(`NICK ${nick}\r\n`);
        socket.write(`USER ${nick} 0 * :${REALNAME}\r\n`);

        pingStart = Date.now();
        socket.write(`PING :${pingStart}\r\n`);
        socket.write('LUSERS\r\n');
    });

    socket.on('data', chunk => {
        if (settled) return;
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
            if (!line) continue;

            if (line.startsWith('PING ')) {
                socket.write(line.replace(/^PING\s+/, 'PONG ') + '\r\n');
            }

            const prefixMatch = line.match(/^:([^\s]+)\s+(?:001|002|003|004|251|255)/);
            if (prefixMatch && prefixMatch[1]) {
                metrics[host].reportedHost = prefixMatch[1];
            }

            if (line.match(/\bPONG\b/) && pingStart > 0) {
                responded = true;
                settled = true;
                metrics[host].latency = Date.now() - pingStart;
                metrics[host].status = 'reachable';
                pingStart = 0;
                cleanup();
                return;
            }

            if (line.includes(' 251 ')) {
                const match = line.match(/There are (\d+)[^0-9]*(\d+)/i);
                if (match) {
                    metrics[host].globalUsers = parseInt(match[1], 10) + parseInt(match[2], 10);
                }
            }

            if (line.includes(' 255 ')) {
                const match = line.match(/I have (\d+)[^0-9]*(\d+)/i);
                if (match) {
                    metrics[host].localUsers = parseInt(match[1], 10);
                    metrics[host].upstreamConnections = parseInt(match[2], 10);
                }
            }
        }
    });

    socket.on('error', err => {
        console.error(`IRC socket error for ${host}: ${err.message}`);
        markUnreachable('Socket error');
    });

    socket.on('close', () => {
        if (!responded) {
            markUnreachable('Connection closed before response');
        }
    });
}

function pollAllServers() {
    servers.forEach(host => {
        pollServer(host);
    });
}

servers.forEach(host => {
    resolveGeo(host);
});

pollAllServers();
setInterval(pollAllServers, POLL_INTERVAL_MS);

app.get('/api/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        pollIntervalMs: POLL_INTERVAL_MS,
        responseTimeoutMs: RESPONSE_TIMEOUT_MS,
        uiRefreshMs: UI_REFRESH_MS
    });
});

app.get('/api/metrics', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(metrics);
});

app.listen(PORT, HOST, () => {
    console.log(`Dashboard running on http://${HOST}:${PORT}`);
});
