/**
 * Local preview of the WeTrack web app WITHOUT Google.
 *   node tests/dev-server.js        then open http://localhost:8080   (sign in as demo / demo12345)
 *
 * It serves Index.html and answers google.script.run calls by running the real code.gs inside the harness
 * (an in-memory spreadsheet). Data is lost when you stop it. Only the functions a web visitor can really call on
 * Google are reachable here: publicBoot, publicRegister, signIn and api.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createBackend } = require('./gas-harness.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = ['publicBoot', 'publicRegister', 'signIn', 'api'];

const STUB = `<script>
window.google = { script: { run: (function () {
  function make(ok, bad) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return make(f, bad); };
      if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
      return function () {
        var args = Array.prototype.slice.call(arguments);
        fetch('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: name, args: args }) })
          .then(function (r) { return r.json(); })
          .then(function (r) { if (r.error) throw new Error(r.error); if (ok) ok(r.result); })
          .catch(function (e) { if (bad) bad(e); });
      };
    } });
  }
  return make(null, null);
})() } };
</script>`;

function start(options) {
  options = options || {};
  const backend = createBackend({ now: options.now || new Date().toISOString(), live: !options.fixedClock });
  backend.call('setup');
  if (options.demo !== false) backend.call('seedDemo');

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
      let html = fs.readFileSync(path.join(ROOT, 'apps-script', 'Index.html'), 'utf8').replace('<?= app ?>', 'WeTrack').replace('</head>', STUB + '</head>');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'POST' && req.url === '/rpc') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        try {
          const msg = JSON.parse(body);
          if (!PUBLIC.includes(msg.fn)) throw new Error('Not a public function: ' + msg.fn);
          const result = backend.call(msg.fn, ...msg.args);
          res.end(JSON.stringify({ result: result === undefined ? null : result }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }
    res.writeHead(404); res.end('Not found');
  });
  return new Promise(resolve => server.listen(options.port || 8080, () => resolve({ server, backend })));
}

module.exports = { start };

if (require.main === module) {
  const port = Number(process.env.PORT || 8080);
  start({ port }).then(() => console.log('WeTrack preview: http://localhost:' + port + '   (demo / demo12345)'));
}
