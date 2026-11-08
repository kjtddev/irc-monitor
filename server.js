const net = require('net');
const express = require('express');
const dns = require('dns').promises;

const app = express();
app.use(express.static('public'));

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

servers.forEach(host => {
    // 1. Resolve IP and Geolocation
    dns.resolve4(host).then(async (records) => {
        const ip = records[0];
        metrics[host].ip = ip;
        try {
            const res = await fetch(`http://ip-api.com/json/${ip}?fields=city,country,as`);
            const data = await res.json();
            if (data.city) {
                metrics[host].location = `${data.city}, ${data.country}`;
                metrics[host].asn = data.as;
            } else {
                metrics[host].location = 'Unknown Location';
                metrics[host].asn = 'Unknown ASN';
            }
        } catch (err) {
            console.error(`GeoIP lookup failed for ${ip}: ${err.message}`);
            metrics[host].location = 'Lookup Failed';
            metrics[host].asn = 'Lookup Failed';
        }
    }).catch(err => {
        console.error(`DNS lookup failed for ${host}: ${err.message}`);
        metrics[host].ip = 'DNS Error';
    });

    // 2. IRC Connection & Polling
    let client = new net.Socket();
    let pingStart = 0;
    
    function connect() {
        client.connect(6667, host, () => {
            metrics[host].status = 'connected';
            const nick = 'MonBot' + Math.floor(Math.random() * 10000);
            client.write(`NICK ${nick}\r\n`);
            client.write(`USER ${nick} 0 * :Monitoring Dashboard\r\n`);
            
            setTimeout(() => poll(), 3000);
        });
    }

    function poll() {
        if (metrics[host].status === 'connected') {
            metrics[host].lastChecked = Date.now();
            pingStart = Date.now();
            client.write(`PING :${pingStart}\r\n`);
            client.write('LUSERS\r\n');
        }
    }
    
    client.on('data', data => {
        const lines = data.toString().split('\r\n');
        lines.forEach(line => {
            if (line.startsWith('PING')) {
                client.write(line.replace('PING', 'PONG') + '\r\n');
            }
            
            // Scrape the reported Host from IRC numeric prefixes (e.g., :server.name 001)
            const prefixMatch = line.match(/^:([^\s]+)\s+(?:001|002|003|004|251|255)/);
            if (prefixMatch && prefixMatch[1]) {
                metrics[host].reportedHost = prefixMatch[1];
            }

            // Latency tracking via custom PING replies
            if (line.match(/\bPONG\b/) && pingStart > 0) {
                metrics[host].latency = Date.now() - pingStart;
                pingStart = 0; // Reset so server PONGs don't double-trigger
            }

            if (line.includes(' 251 ')) {
                const match = line.match(/There are (\d+)[^0-9]*(\d+)/i);
                if (match) {
                    metrics[host].globalUsers = parseInt(match[1]) + parseInt(match[2]);
                }
            }
            if (line.includes(' 255 ')) {
                const match = line.match(/I have (\d+)[^0-9]*(\d+)/i);
                if (match) {
                    metrics[host].localUsers = parseInt(match[1]);
                    metrics[host].upstreamConnections = parseInt(match[2]);
                }
            }
        });
    });
    
    client.on('error', () => metrics[host].status = 'error');
    
    client.on('close', () => {
        metrics[host].status = 'disconnected';
        metrics[host].reportedHost = 'Connecting...';
        setTimeout(connect, 10000);
    });
    
    connect();
    setInterval(poll, 15 * 60 * 1000);
});

app.get('/api/metrics', (req, res) => res.json(metrics));
app.listen(8080, () => console.log('Dashboard running on port 8080'));

