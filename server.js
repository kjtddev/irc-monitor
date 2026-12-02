const path = require('path');
const net = require('net');
const express = require('express');
const dns = require('dns').promises;

const app = express();
const PORT = process.env.PORT || 8080;
const HOST = '0.0.0.0';

app.use(express.static('public'));

// Serve index.html from the project root so "/" works out of the box
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const servers = [
    'cowabunga.iegmc.org',
    'gadget.iegmc.org',
    'skeletor.iegmc.org',
    'launchpad.iegmc.org',
    'tula.iegmc.org',
    'ioz.iegmc.org'
];

const metrics = {};
servers.forEach(host => {
    metrics[host] = {
        status: 'disconnected',
        reportedHost: 'Connecting...',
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

        const res = await fetch(`http://ip-api.com/json/${ip}?fields=city,country,as`);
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

servers.forEach(host => {
    resolveGeo(host);

    let client = null;
    let pingStart = 0;
    let buffer = '';
    let reconnectTimer = null;
    let isConnected = false;

    function poll() {
        if (isConnected && client && !client.destroyed) {
            metrics[host].lastChecked = Date.now();
            pingStart = Date.now();
            client.write(`PING :${pingStart}\r\n`);
            client.write('LUSERS\r\n');
        }
    }

    function scheduleReconnect() {
        if (reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, 10000);
    }

    function connect() {
        if (client) {
            client.removeAllListeners();
            client.destroy();
        }

        isConnected = false;
        buffer = '';
        metrics[host].status = 'disconnected';
        metrics[host].reportedHost = 'Connecting...';

        const socket = new net.Socket();
        client = socket;
        socket.setTimeout(30000);

        socket.connect(6667, host, () => {
            if (client !== socket) return;
            isConnected = true;
            metrics[host].status = 'connected';
            const nick = 'MonBot' + Math.floor(Math.random() * 10000);
            socket.write(`NICK ${nick}\r\n`);
            socket.write(`USER ${nick} 0 * :Monitoring Dashboard\r\n`);
            setTimeout(poll, 3000);
        });

        socket.on('data', chunk => {
            if (client !== socket) return;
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
                    metrics[host].latency = Date.now() - pingStart;
                    pingStart = 0;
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

        socket.on('timeout', () => {
            if (client !== socket) return;
            isConnected = false;
            metrics[host].status = 'error';
            socket.destroy();
        });

        socket.on('error', err => {
            if (client !== socket) return;
            isConnected = false;
            console.error(`IRC socket error for ${host}: ${err.message}`);
            metrics[host].status = 'error';
        });

        socket.on('close', () => {
            if (client !== socket) return;
            isConnected = false;
            metrics[host].status = 'disconnected';
            metrics[host].reportedHost = 'Connecting...';
            scheduleReconnect();
        });
    }

    connect();
    setInterval(poll, 15 * 60 * 1000);
});

app.get('/api/metrics', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(metrics);
});

app.listen(PORT, HOST, () => {
    console.log(`Dashboard running on http://${HOST}:${PORT}`);
});
```[cite: 2, 3, 6]

### Key Changes and Why They Matter on Fly.io
* **Explicit `GET /` route:** Serves `index.html` from the root directory so `/` loads the UI instead of returning `Cannot GET /`[cite: 3, 6].
* **Fresh `new net.Socket()` per connection:** Avoids reusing a closed/errored socket object across reconnect loops[cite: 6].
* **Line buffering (`buffer`):** IRC messages arrive in arbitrary TCP chunks; buffering incomplete trailing lines prevents splitting `251`/`255` or `PONG` lines mid-packet[cite: 6].
* **Binding `0.0.0.0` on port `8080`:** Matches `EXPOSE 8080` in `Dockerfile` and ensures Fly Proxy can reach the Node server inside the container[cite: 2, 6].
* **Optional hardening in `index.html`:** Escape text or guard against `undefined` fields if an IRC server omits `251`/`255` or `ip-api.com` is rate-limited (45 requests/minute on the free endpoint)[cite: 3, 6].

### Matching `fly.toml` Settings
Once you deploy with `fly launch --no-deploy`, make sure your `fly.toml` has:
```toml
[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "off"
  auto_start_machines = true
  min_machines_running = 1
```[cite: 2]

*(Verification: Run `node server.js` locally first and check `http://localhost:8080/` and `http://localhost:8080/api/metrics`, then deploy with `fly deploy --ha=false` and check `fly logs`.)*
