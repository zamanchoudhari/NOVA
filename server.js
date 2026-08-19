const http = require('http');
const fs = require('fs');
const path = require('path');

let PORT = parseInt(process.env.PORT, 10) || 3000;

const MIME_TYPES = {
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.png': 'image/png',
    '.mp4': 'video/mp4',
    '.json': 'application/json',
    '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
    // Safely parse request path
    let urlPath = req.url.split('?')[0];
    let filePath = path.join(__dirname, decodeURIComponent(urlPath));
    
    if (urlPath === '/' || urlPath === '') {
        filePath = path.join(__dirname, 'index.html');
    }

    const logPrefix = `[${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`;

    fs.stat(filePath, (err, stats) => {
        if (err || !stats.isFile()) {
            console.log(`${logPrefix} -> 404 Not Found`);
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('404 Not Found');
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';

        // Range support for videos (crucial for seek and play compatibility on Chrome/Safari/Edge)
        const range = req.headers.range;
        if (range && ext === '.mp4') {
            const positions = range.replace(/bytes=/, "").split("-");
            const start = parseInt(positions[0], 10);
            const total = stats.size;
            const end = positions[1] ? parseInt(positions[1], 10) : total - 1;
            const chunksize = (end - start) + 1;

            console.log(`${logPrefix} -> 206 Partial Content (Range: ${range}, Size: ${chunksize} bytes)`);

            res.writeHead(206, {
                "Content-Range": "bytes " + start + "-" + end + "/" + total,
                "Accept-Ranges": "bytes",
                "Content-Length": chunksize,
                "Content-Type": contentType
            });

            const stream = fs.createReadStream(filePath, { start: start, end: end })
                .on("open", () => {
                    stream.pipe(res);
                })
                .on("error", (err) => {
                    console.error(`${logPrefix} -> Stream Error:`, err.message);
                    res.writeHead(500, { 'Content-Type': 'text/plain' });
                    res.end(err.message);
                });
        } else {
            console.log(`${logPrefix} -> 200 OK (${stats.size} bytes)`);
            res.writeHead(200, {
                'Content-Type': contentType,
                'Content-Length': stats.size,
                'Cache-Control': 'no-cache'
            });
            fs.createReadStream(filePath).pipe(res);
        }
    });
});

function startServer(portToTry) {
    server.removeAllListeners('error');
    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.log(`Port ${portToTry} is in use, trying ${portToTry + 1}...`);
            startServer(portToTry + 1);
        } else {
            console.error('Server error:', err);
        }
    });

    server.listen(portToTry, () => {
        console.log(`\n==================================================`);
        console.log(` NOVA WebGL Fluid Reveal Server is running!`);
        console.log(` URL: http://localhost:${portToTry}/`);
        console.log(`==================================================\n`);
    });
}

startServer(PORT);
