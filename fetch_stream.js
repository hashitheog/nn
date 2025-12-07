const axios = require('axios');
const fs = require('fs');

const URL = 'https://gooz.aapmains.net/new-stream-embed/40629?3newa=111';
const REFERER = 'https://istreameast.app/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function fetchStream() {
    try {
        console.log(`Fetching ${URL}...`);
        const response = await axios.get(URL, {
            headers: {
                'Referer': REFERER,
                'User-Agent': USER_AGENT
            },
            timeout: 5000
        });

        fs.writeFileSync('iframe_source.html', response.data);
        console.log('Saved content to iframe_source.html');

    } catch (error) {
        console.error('Error:', error.message);
        if (error.response) {
            console.error('Response Status:', error.response.status);
        }
    }
}

fetchStream();
