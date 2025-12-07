const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');
const https = require('https');
const { URL } = require('url');
const fs = require('fs');
const path = require('path');

const app = express();

app.use(cors());
// Serve static files from the root directory (one level up)
app.use(express.static(path.join(__dirname, '..')));

const BASE_URL = 'https://istreameast.app';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// --- LOGO INDEXING ---
// Updated paths to look in the root directory
const LOGO_DIRS = [
    path.join(__dirname, '..', 'team-logos-master'),
    path.join(__dirname, '..', 'Sports-Logos-main', 'Sports-Logos-main'),
    path.join(__dirname, '..', 'football-logos-master')
];

const logoIndex = {}; // normalized_name -> relative_path

function normalizeName(name) {
    // Replace separators with spaces, remove special chars, trim
    return name.toLowerCase()
        .replace(/[-_.]/g, ' ')
        .replace(/[^a-z0-9 ]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function indexLogos(dir) {
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir);
    for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            indexLogos(fullPath);
        } else if (/\.(png|jpg|jpeg|svg|webp)$/i.test(file)) {
            // Store path relative to root for web access
            // fullPath is absolute here because we used path.join(__dirname, ...)
            // We need to convert it to a web-accessible relative path
            const rootDir = path.join(__dirname, '..');
            const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, '/');

            const name = path.parse(file).name;
            const normalized = normalizeName(name);
            logoIndex[normalized] = relativePath;
        }
    }
}

// Build index on startup
console.log('Indexing logos...');
LOGO_DIRS.forEach(dir => indexLogos(dir));
console.log(`Indexed ${Object.keys(logoIndex).length} logos.`);

// --- HELPER: Levenshtein Distance ---
function levenshtein(a, b) {
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;

    const matrix = [];
    for (let i = 0; i <= b.length; i++) {
        matrix[i] = [i];
    }
    for (let j = 0; j <= a.length; j++) {
        matrix[0][j] = j;
    }
    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            if (b.charAt(i - 1) === a.charAt(j - 1)) {
                matrix[i][j] = matrix[i - 1][j - 1];
            } else {
                matrix[i][j] = Math.min(
                    matrix[i - 1][j - 1] + 1,
                    Math.min(matrix[i][j - 1] + 1, matrix[i - 1][j] + 1)
                );
            }
        }
    }
    return matrix[b.length][a.length];
}

function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getTeamLogo(teamName, sport) {
    if (sport === 'boxing') {
        return 'https://placehold.co/200x200/1a1a1a/ffffff?text=BOXING';
    }
    if (sport === 'motorsport' || sport === 'formula-1') {
        return 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/F1.svg/2560px-F1.svg.png';
    }
    if (sport === 'ufc' || sport === 'mma') {
        return 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/92/UFC_Logo.svg/1200px-UFC_Logo.svg.png';
    }
    if (sport === 'ice-hockey' || sport === 'nhl') {
        return 'https://upload.wikimedia.org/wikipedia/en/3/3a/05_NHL_Shield.svg';
    }

    // 2. Hardcoded Overrides (High Priority)
    const overrides = {
        'Man Utd': 'team-logos-master/Premier_League/manchesterUnited.png',
        'Man City': 'team-logos-master/Premier_League/manchesterCity.png',
    };
    if (overrides[teamName]) return `/${overrides[teamName]}`; // Relative URL

    // 3. Fuzzy Search (Best Match)
    const normalizedInput = normalizeName(teamName);
    let bestMatch = null;
    let bestScore = 0; // 0 to 1

    for (const [key, filePath] of Object.entries(logoIndex)) {
        // A. Exact Match
        if (key === normalizedInput) return `/${filePath}`;

        // B. Word Boundary Match
        const pKey = escapeRegExp(key);
        const pInput = escapeRegExp(normalizedInput);

        const keyInInput = new RegExp(`(^|\\s)${pKey}(\\s|$)`).test(normalizedInput);
        const inputInKey = new RegExp(`(^|\\s)${pInput}(\\s|$)`).test(key);

        if (keyInInput || inputInKey) {
            if (key.length > 2 && normalizedInput.length > 2) {
                const score = 0.9;
                if (score > bestScore) {
                    bestScore = score;
                    bestMatch = filePath;
                }
            }
        }

        // C. Levenshtein Similarity
        const dist = levenshtein(normalizedInput, key);
        const maxLength = Math.max(normalizedInput.length, key.length);
        const similarity = 1 - (dist / maxLength);

        if (similarity > bestScore) {
            bestScore = similarity;
            bestMatch = filePath;
        }
    }

    // Threshold: 0.8
    if (bestMatch && bestScore >= 0.8) {
        return `/${bestMatch}`;
    }

    // 4. Fallback
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(teamName)}&background=random&color=fff&size=128`;
}

// --- API: Get Schedule ---
app.get('/api/schedule', async (req, res) => {
    try {
        console.log('Fetching schedule from istreameast.app...');
        const { data } = await axios.get(BASE_URL, {
            headers: { 'User-Agent': USER_AGENT }
        });
        const $ = cheerio.load(data);
        const matches = [];

        const items = $('.f1-podium--item a');
        console.log(`Found ${items.length} match items.`);

        items.each((i, el) => {
            const $el = $(el);
            const href = $el.attr('href');

            const sportRaw = $el.find('.f1-podium--rank').text().trim();
            const titleRaw = $el.find('.f1-podium--driver').text().trim();
            const timeRaw = $el.find('.f1-podium--time').text().trim();

            if (href && titleRaw) {
                let sport = 'other';
                const s = sportRaw.toLowerCase();
                if (s.includes('nba') || s.includes('basketball')) sport = 'basketball';
                else if (s.includes('nfl') || s.includes('cfb')) sport = 'nfl';
                else if (s.includes('nhl')) sport = 'ice-hockey';
                else if (s.includes('mlb')) sport = 'baseball';
                else if (s.includes('ufc') || s.includes('mma')) sport = 'ufc';
                else if (s.includes('boxing')) sport = 'boxing';
                else if (s.includes('formula') || s.includes('f1')) sport = 'motorsport';
                else if (s.includes('soccer') || s.includes('premier')) sport = 'football';
                else if (s.includes('cricket')) sport = 'cricket';

                let status = 'UPCOMING';
                if (timeRaw.includes('LIVE')) status = 'LIVE';

                let teamA = 'TBA';
                let teamB = 'TBA';
                let cleanTitle = titleRaw.replace(/\s+/g, ' ').trim();
                cleanTitle = cleanTitle.replace(/^Formula 1 \d+ - /i, '');

                const vsSplit = cleanTitle.split(/\s+v\s+|\s+vs\.?\s+|\s+-\s+/i);
                if (vsSplit.length >= 2) {
                    teamA = vsSplit[0].trim();
                    teamB = vsSplit[1].trim();
                } else {
                    teamA = cleanTitle;
                    teamB = '';
                }

                const fullLink = href.startsWith('http') ? href : `${BASE_URL}${href}`;

                matches.push({
                    sport,
                    league: sportRaw || sport.toUpperCase(),
                    teamA,
                    teamB,
                    teamA_logo: getTeamLogo(teamA, sport),
                    teamB_logo: getTeamLogo(teamB, sport),
                    title: cleanTitle,
                    watchLink: fullLink,
                    status,
                    date: 'Today',
                    time: status === 'LIVE' ? 'NOW' : timeRaw
                });
            }
        });

        console.log(`Found ${matches.length} matches.`);
        res.json({ status: 'success', data: matches });

    } catch (error) {
        console.error('Schedule Error:', error.message);
        res.status(500).json({ status: 'error', message: 'Failed to fetch schedule' });
    }
});

// --- API: Get Stream ---
app.get('/api/stream', async (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).json({ error: 'Missing URL' });

    try {
        console.log(`Fetching stream page: ${url}`);
        const { data: matchPage } = await axios.get(url, {
            headers: { 'User-Agent': USER_AGENT }
        });

        const iframeMatch = matchPage.match(/<iframe[^>]+src="([^"]+)"[^>]*>/i);
        if (!iframeMatch) return res.status(404).json({ status: 'error', message: 'Iframe not found' });

        const iframeUrl = iframeMatch[1];
        console.log(`Found iframe: ${iframeUrl}`);

        const { data: iframeContent } = await axios.get(iframeUrl, {
            headers: {
                'User-Agent': USER_AGENT,
                'Referer': 'https://istreameast.app/'
            }
        });

        const base64Match = iframeContent.match(/source:\s*window\.atob\('([^']+)'\)/);

        if (base64Match) {
            const streamUrl = Buffer.from(base64Match[1], 'base64').toString('utf-8');
            console.log(`Extracted Stream URL: ${streamUrl}`);

            res.json({
                status: 'success',
                streamUrl: streamUrl,
                isIframe: false
            });
        } else {
            console.log('Stream URL not found in iframe, falling back to embed.');
            const embedCode = `<iframe src="${iframeUrl}" width="100%" height="100%" frameborder="0" allowfullscreen allow="autoplay; encrypted-media"></iframe>`;
            res.json({
                status: 'success',
                embed: embedCode,
                streamUrl: iframeUrl,
                isIframe: true
            });
        }

    } catch (error) {
        console.error('Stream Error:', error.message);
        res.status(500).json({ status: 'error', message: 'Failed to extract stream' });
    }
});

// --- API: Proxy Stream (Bypass CORS/Referer) ---
app.get('/api/proxy', (req, res) => {
    const { url } = req.query;
    if (!url) return res.status(400).send('Missing URL');

    const isPlaylist = url.includes('.m3u8') || url.includes('load-playlist');
    const targetUrl = new URL(url);

    const options = {
        hostname: targetUrl.hostname,
        path: targetUrl.pathname + targetUrl.search,
        headers: {
            'User-Agent': USER_AGENT,
            'Referer': 'https://gooz.aapmains.net/',
            'Origin': 'https://gooz.aapmains.net'
        }
    };

    const proxyReq = https.get(options, (proxyRes) => {
        if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
            const redirectUrl = new URL(proxyRes.headers.location, url).toString();
            console.log(`Proxy Redirect: ${url} -> ${redirectUrl}`);
            return res.redirect(`/api/proxy?url=${encodeURIComponent(redirectUrl)}`);
        }

        const headers = { ...proxyRes.headers };
        headers['access-control-allow-origin'] = '*';

        if (!isPlaylist && !headers['content-type']?.includes('mpegurl')) {
            res.writeHead(proxyRes.statusCode, headers);
            proxyRes.pipe(res);
            return;
        }

        let data = '';
        proxyRes.on('data', (chunk) => data += chunk);
        proxyRes.on('end', () => {
            const baseUrl = url.substring(0, url.lastIndexOf('/') + 1);

            // Dynamic Host for Vercel
            const host = req.headers['x-forwarded-host'] || req.headers.host;
            const proto = req.headers['x-forwarded-proto'] || 'http'; // Default to http if not provided (local), Vercel sends https
            const proxyBase = `${proto}://${host}/api/proxy`;

            const modified = data.replace(/^(?!#)(.+)$/gm, (match) => {
                let segment = match.trim();
                if (!segment) return match;

                if (!segment.startsWith('http')) {
                    if (segment.startsWith('/')) {
                        segment = targetUrl.origin + segment;
                    } else {
                        segment = baseUrl + segment;
                    }
                }
                return `${proxyBase}?url=${encodeURIComponent(segment)}`;
            });

            delete headers['content-length'];

            res.writeHead(proxyRes.statusCode, headers);
            res.end(modified);
        });
    });

    proxyReq.on('error', (e) => {
        console.error(`Proxy Error: ${e.message}`);
        if (!res.headersSent) res.status(500).end();
    });
});

// Export the app for Vercel
module.exports = app;
