// Server lokal untuk mencoba aplikasi:  npm run dev  ->  http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const handler = require('../api/rpc.js');

http.createServer((req, res) => {
  if (req.url.startsWith('/api/rpc')) return handler(req, res);
  const f = path.join(__dirname, '../public/index.html');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(fs.readFileSync(f));
}).listen(process.env.PORT || 3000, () => console.log('Buka http://localhost:' + (process.env.PORT || 3000)));
