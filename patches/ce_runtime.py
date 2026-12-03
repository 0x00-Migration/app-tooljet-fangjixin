"""Changes applied to the pinned Community Edition runtime before packaging."""
import re

PATCHES = {
    # Seed only an untouched sample database, under the upstream transaction lock.
    # A restart or upgrade must preserve edits, including intentionally empty tables.
    "server/dist/scripts/populate-sample-db.js": [
        ("const files = await fs.promises.readdir(folderPath);", """await client.query('CREATE SCHEMA IF NOT EXISTS dopame_bootstrap');
        const seeded = await client.query("SELECT to_regclass('dopame_bootstrap.sample_seeded') IS NOT NULL AS done");
        if (seeded.rows[0].done) { await client.query('COMMIT'); return; }
        const existing = await client.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' LIMIT 1");
        await client.query('CREATE TABLE dopame_bootstrap.sample_seeded ()');
        if (existing.rowCount) { await client.query('COMMIT'); return; }
        const files = await fs.promises.readdir(folderPath);"""),
        ("console.error('Error populating sample data:', error);", "throw error;"),
    ],
    # The V8-only Workflow path is reached only with an enterprise Workflow isolate.
    # Keep the original isolated evaluation there and defer loading it for ordinary CE queries.
    "server/dist/lib/utils.js": [
        ('const ivm = require("isolated-vm");', ''),
        ('const isolate = providedIsolate ||', 'const ivm = require("isolated-vm");\n        const isolate = providedIsolate ||'),
    ],
    "server/dist/src/main.js": [
        ("app.listen(port, listen_addr,", "app.listen(process.env.TOOLJET_HTTP_SOCKET,"),
    ],
    "server/dist/src/modules/app/loader.js": [
        ("host: process.env.REDIS_HOST || 'localhost',", "path: process.env.TOOLJET_REDIS_SOCKET,"),
    ],
    "server/dist/src/modules/redis/service.js": [
        ("host: process.env.REDIS_HOST || 'localhost',", "path: process.env.TOOLJET_REDIS_SOCKET,"),
    ],
    "server/dist/src/modules/tooljet-db/services/postgrest-proxy.service.js": [
        ("proxyReqPathResolver: function (req)", "proxyReqOptDecorator: (opts) => ({ ...opts, socketPath: process.env.TOOLJET_POSTGREST_SOCKET }),\n            proxyReqPathResolver: function (req)"),
        ("(postgrestUrl, {\n                method,", "(postgrestUrl, {\n                request: (url, options, cb) => require('node:http').request(url, { ...options, socketPath: process.env.TOOLJET_POSTGREST_SOCKET }, cb),\n                method,"),
    ],
    "frontend/build/index.html": [
        ("<head>", '<head><script defer src="/dopame-window.js"></script>'),
    ],
    "frontend/build/runtime.81ede8ad.js": [
        ('__webpack_require__.p=""', '__webpack_require__.p="/"'),
    ],
}


def absolute_page_assets(html):
    # Dopame resolves dynamic chunks and styles against the current app route.
    # Resolve release asset paths at the application root, including on a fresh deep link.
    return re.sub(r'\b(src|href)="(?!/|[a-z]+:|#)([^"]+)"', r'\1="/\2"', html)


def plugin_registry(content):
    # The upstream index eagerly loads all 49 drivers just to import QueryError.
    # Leave optional drivers unloaded until an actual query selects one.
    imports = dict(re.findall(r'const (lib_\d+) = __importDefault\(require\("\./packages/([^/]+)/lib"\)\);', content))
    if len(imports) != 49:
        raise ValueError("Unexpected upstream plug-in registry")
    def entry(match):
        key, binding = match.groups()
        package = imports[binding]
        if package in ("ibmdb", "saphana"):
            return f'    get {key}() {{ throw new Error("{package} requires a separately licensed database client and is unavailable in this distribution"); }},'
        return f'    get {key}() {{ return __importDefault(require("./packages/{package}/lib")).default; }},'
    content, count = re.subn(r"^    (\w+): (lib_\d+)\.default,$", entry, content, flags=re.M)
    if count != len(imports):
        raise ValueError("Unexpected upstream plug-in exports")
    return re.sub(r'^const lib_\d+ = __importDefault\(require\("\./packages/[^/]+/lib"\)\);\n', "", content, flags=re.M)
