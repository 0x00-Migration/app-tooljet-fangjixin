"""Changes applied to the pinned Community Edition runtime before packaging."""
import re

UPSTREAM_LOGO_ERROR = 'onError:function onError(o){o.currentTarget.onerror=null,o.currentTarget.src="assets/images/logo-fallback.svg"}'
ROOT_LOGO_ERROR = '''onError:function onError(event) {
    const image = event.currentTarget;
    const fallback = "/assets/images/logo-fallback.svg";
    if (image.getAttribute("src") !== fallback) image.src = fallback;
}'''

PATCHES = {
    # During a cold boot the local PostgreSQL handshake can outlast ToolJet's
    # five-second production deadline while its migrations are still running.
    "server/dist/ormconfig.js": [
        (f"host: data.{host},\n        connectTimeoutMS: data.NODE_ENV === 'test' ? 30000 : 5000,",
         f"host: data.{host},\n        connectTimeoutMS: data.NODE_ENV === 'test' ? 30000 : 45000,")
        for host in ("PG_HOST", "TOOLJET_DB_HOST")
    ],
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
        # ServeStaticModule answers "/" with the client, but every other route falls through
        # to Nest's JSON 404. A reload, a deep link or a published link opened as a document
        # therefore replaces the app with {"message":"Not Found"}. Serve the shell for
        # document requests; backend routes and static files keep their own handlers.
        ("appLogger.log(`Starting server on ${listen_addr}:${port}...`);",
         r"""app.use((req, res, next) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') return next();
            if (!(req.headers.accept || '').includes('text/html')) return next();
            const route = req.path.replace(/\/+$/, '');
            if (!route || /^\/(api|assets|health|jobs|\.well-known)(\/|$)/i.test(route)) return next();
            if (route.slice(route.lastIndexOf('/') + 1).includes('.')) return next();
            // Express treats hidden segments of an absolute file path as dotfiles.
            // Dopame installs under .local, so resolve the fixed document relative to its root.
            const root = require('node:path').join(__dirname, '../../../frontend/build');
            res.sendFile('index.html', { root, cacheControl: false, headers: { 'Cache-Control': 'no-store' } }, error => {
                if (error) next(error);
            });
        });
        appLogger.log(`Starting server on ${listen_addr}:${port}...`);"""),
    ],
    # Organization also imports the credit history entity. Export the shared enum
    # before entering this cycle so TypeORM sees every value in either load order.
    "server/dist/src/entities/organizations_ai_feature.entity.js": [
        ('const organization_entity_1 = require("./organization.entity");\n', ''),
        ('let OrganizationsAiFeature = class',
         'const organization_entity_1 = require("./organization.entity");\nlet OrganizationsAiFeature = class'),
    ],
    "server/dist/src/modules/app/loader.js": [
        # Leave deep document routes to the filtered middleware. The default '*' render
        # path also returns the app shell for unknown API and missing asset requests.
        ("rootPath: (0, path_1.join)(__dirname, '../../../../../', 'frontend/build'),",
         "renderPath: '/',\n                rootPath: (0, path_1.join)(__dirname, '../../../../../', 'frontend/build'),"),
        ("host: process.env.REDIS_HOST || 'localhost',", "path: process.env.TOOLJET_REDIS_SOCKET,"),
    ],
    "server/dist/src/modules/redis/service.js": [
        ("host: process.env.REDIS_HOST || 'localhost',", "path: process.env.TOOLJET_REDIS_SOCKET,"),
    ],
    # Onboarding is local. Respect the same telemetry opt-out for the installer
    # subscription while keeping the upstream onboarding database update.
    "server/dist/src/modules/meta/util.service.js": [
        ("async finishInstallation(params) {",
         "async finishInstallation(params) {\n        if (this.configService.get('DISABLE_TOOLJET_TELEMETRY') === 'true') return;"),
    ],
    "server/dist/src/modules/tooljet-db/services/postgrest-proxy.service.js": [
        ("proxyReqPathResolver: function (req)", "proxyReqOptDecorator: (opts) => ({ ...opts, socketPath: process.env.TOOLJET_POSTGREST_SOCKET }),\n            proxyReqPathResolver: function (req)"),
        ("(postgrestUrl, {\n                method,", "(postgrestUrl, {\n                request: (url, options, cb) => require('node:http').request(url, { ...options, socketPath: process.env.TOOLJET_POSTGREST_SOCKET }, cb),\n                method,"),
    ],
    "frontend/build/index.html": [
        ("<head>", '<head><script defer src="/dopame-window.js"></script>'),
    ],
    # CE returns these defaults from its branding API after the frontend mounts.
    # Published pages can be opened directly at /applications/<id>.
    "server/dist/src/modules/white-labelling/constant/index.js": [
        ("white_label_logo: 'assets/images/tj-logo.svg'", "white_label_logo: '/assets/images/tj-logo.svg'"),
        ("white_label_favicon: 'assets/images/logo.svg'", "white_label_favicon: '/assets/images/logo.svg'"),
    ],
    "frontend/build/runtime.81ede8ad.js": [
        ('__webpack_require__.p=""', '__webpack_require__.p="/"'),
    ],
    # AppCanvas/appCanvasUtils.js normally measures the painted drag preview.
    # Dopame can dispatch a complete drop between frames, before that preview exists.
    # Its drop event uses the same viewport coordinates as the upstream frozen rectangle.
    "frontend/build/main.49dec6af.js": [
        ('whiteLabelLogo:"assets/images/tj-logo.svg"', 'whiteLabelLogo:"/assets/images/tj-logo.svg"'),
        ('WHITE_LABEL_LOGO:"assets/images/tj-logo.svg",WHITE_LABEL_TEXT:"ToolJet",WHITE_LABEL_FAVICON:"assets/images/logo.svg"',
         'WHITE_LABEL_LOGO:"/assets/images/tj-logo.svg",WHITE_LABEL_TEXT:"ToolJet",WHITE_LABEL_FAVICON:"/assets/images/logo.svg"'),
        # The pinned CE controller has no workspace CSS implementation. Its viewers
        # always use the bundled stylesheet, including on public published links.
        ('function getForAppViewerEditor(){var e=!(arguments.length>0)||void 0===arguments[0]||arguments[0],'
         't={method:"GET",headers:(0,i.eT)(),credentials:"include"},a=e?i.sT:i.hz;'
         'return fetch("".concat(o().apiUrl,"/custom-styles/app"),t).then(a)}',
         'function getForAppViewerEditor(){return Promise.resolve({css:""})}'),
        ('function getForPublicApp(e){var t={method:"GET",headers:(0,i.eT)(),credentials:"include"};'
         'return fetch("".concat(o().apiUrl,"/custom-styles/").concat(e),t).then(i.hz)}',
         'function getForPublicApp(){return Promise.resolve({css:""})}'),
        ("var addNewWidgetToTheEditor=function", """let dopameCanvasDrop;
        document.addEventListener('dragstart', () => { dopameCanvasDrop = null; }, true);
        document.addEventListener('drop', event => {
          dopameCanvasDrop = event.target.closest?.('#real-canvas')
            ? { frozenTargetRect: { left: event.clientX, top: event.clientY } }
            : null;
        }, true);
        var addNewWidgetToTheEditor=function"""),
        ("q=u.H1.getState().getGhostDragPosition(),z=q.e",
         "q=u.H1.getState().getGhostDragPosition() || dopameCanvasDrop,z=q.e"),
    ],
    "frontend/build/2567.c490630f.chunk.js": [
        # WorkspaceNameForm suggests a name after two asynchronous uniqueness checks.
        # Only suggest it while the field is untouched. Later edits also own their validation.
        ('ew=_sliced_to_array((0,et.useState)(!0),2),eO=ew[0],eE=ew[1],eS=',
         'ew=_sliced_to_array((0,et.useState)(!!ep),2),eO=ew[0],eE=ew[1],eS='),
        ('ek=ej[0],eI=ej[1];(0,et.useEffect)(function(){ey.workspaceName',
         'ek=ej[0],eI=ej[1];const workspaceRevision=et.useRef(0);'
         '(0,et.useEffect)(function(){let active=true;ey.workspaceName'),
        ('case 1:return o=W.sent(),eb({workspaceName:o}),eE(!0),[2]}})})()},[eu.email,V]);',
         '''case 1:
              o=W.sent();
              if (active && workspaceRevision.current === 0) { eb({workspaceName:o}); eE(true); }
              return [2];
          }})})();return () => { active=false; };},[eu.email,V]);'''),
        ('isWorkspaceNameUnique=function isWorkspaceNameUnique(o){return _async_to_generator(function(){var V,W;'
         'return _ts_generator(this,function(Y){switch(Y.label){case 0:return Y.trys.push([0,2,,3]),[4,(0,es.fC)(o)];'
         'case 1:return Y.sent(),ev(""),[2,!0];case 2:return V=Y.sent(),W={status:!1,errorMsg:(null==V?void 0:V.error)||'
         '"An unknown error occurred"},ev(W.errorMsg),[2,!1];case 3:return[2]}})})()}',
         '''isWorkspaceNameUnique=async function(name, revision) {
             try {
                 await (0,es.fC)(name);
                 return true;
             } catch (error) {
                 if (revision === workspaceRevision.current) ev(error?.error || "An unknown error occurred");
                 return false;
             }
         }'''),
        ('onChange:function onChange(o){var V;return V=o.target.value,_async_to_generator(function(){var o;'
         'return _ts_generator(this,function(W){switch(W.label){case 0:if(eb(function(o){return _object_spread_props('
         '_object_spread({},o),_define_property({},"workspaceName",V))}),eI(!0),""!==V.trim())return[3,1];'
         'return ev("Workspace name is required"),eE(!1),[3,3];case 1:return[4,isWorkspaceNameUnique(V)];'
         'case 2:o=W.sent(),eE(o),W.label=3;case 3:return[2]}})})()},name:"workspaceName"',
         '''onChange:async function(event) {
             const name=event.target.value;
             const revision=++workspaceRevision.current;
             eb({workspaceName:name});
             eI(true);
             eE(false);
             if (!name.trim()) { ev("Workspace name is required"); return; }
             ev("");
             const valid=await isWorkspaceNameUnique(name, revision);
             if (revision === workspaceRevision.current) eE(valid);
         },name:"workspaceName"'''),
        ('eo.createElement("img",{src:"assets/images/tj-logo.svg"})',
         'eo.createElement("img",{src:"/assets/images/tj-logo.svg"})'),
        ('et.createElement("img",{src:"assets/images/tj-logo.svg",style:{padding:"0px"}})',
         'et.createElement("img",{src:"/assets/images/tj-logo.svg",style:{padding:"0px"}})'),
        ('id:"canvas"===Y?"real-canvas":"canvas-".concat(Y),"data-cy":"real-canvas"',
         'role:"canvas"===Y?"region":void 0,"aria-label":"canvas"===Y?"Page canvas":void 0,'
         'id:"canvas"===Y?"real-canvas":"canvas-".concat(Y),"data-cy":"real-canvas"'),
        # These workspace tools are Router Links. A blank target hands them to
        # Dopame's document navigation and can replace the running window.
        ('target:"_blank",to:(0,eo.XC)("database"),className:"dropdown-item tj-text tj-text-xsm","data-cy":"database-option"',
         'to:(0,eo.XC)("database"),className:"dropdown-item tj-text tj-text-xsm","data-cy":"database-option"'),
        ('target:"_blank","data-cy":"data-source-option"', '"data-cy":"data-source-option"'),
        ('target:"_blank","data-cy":"workspace-constants-option"', '"data-cy":"workspace-constants-option"'),
        # Reuse ToolJet's workspace authorization before navigating within the existing window.
        # The anonymous setup page still has its previous authentication status in memory.
        ('el=W(70595),es=o([en,ei,ea,el,eo]);',
         'el=W(70595),dopameWorkspaceAuth=W(760790),es=o([en,ei,ea,el,eo,dopameWorkspaceAuth]);'),
        ('[en,ei,ea,el,eo]=es.then?(await es)():es,V.A=(0,et.Ay)',
         '[en,ei,ea,el,eo,dopameWorkspaceAuth]=es.then?(await es)():es,V.A=(0,et.Ay)'),
        ('"/apps/").concat(W),window.location.href=Y,[2]',
         '"/apps/").concat(W),'
         '(0,dopameWorkspaceAuth.DA)({authentication_status:null,authentication_failed:null,isOrgSwitchingFailed:null}),'
         '(0,dopameWorkspaceAuth.Bc)(o.current_organization_id,o.current_organization_slug,function(){'
         '(0,dopameWorkspaceAuth.DA)({authentication_status:true});'
         'window.history.replaceState(window.history.state,"",Y);'
         'window.dispatchEvent(new PopStateEvent("popstate"))},Y),[2]'),
        # Both upstream logo components install React error handlers. Reassigning an
        # unavailable fallback repeatedly can flood a restarting backend from an open window.
        ('alt:"App Logo",' + UPSTREAM_LOGO_ERROR, 'alt:"App Logo",' + ROOT_LOGO_ERROR),
        ('src:ej,' + UPSTREAM_LOGO_ERROR, 'src:ej,' + ROOT_LOGO_ERROR),
    ],
    "frontend/build/5683.8b064f2a.chunk.js": [
        ('src:"assets/images/tj-logo.svg"', 'src:"/assets/images/tj-logo.svg"'),
    ],
    # Keep the original React DnD source. Keyboard activation uses the same
    # drop handler and widget defaults as a pointer drop into the main canvas.
    "frontend/build/3719.a091bdfa.chunk.js": [
        ('onClick:o,disabled:m,"data-cy":"version-switcher-button"',
         'onClick:o,disabled:m,"aria-label":"App versions","aria-expanded":u,"data-cy":"version-switcher-button"'),
        ('return i.createElement("div",{ref:j,className:"text-center align-items-center clearfix draggable-box-wrapper","data-cy":"custom-component-".concat(r.toLowerCase())}',
         '''return i.createElement("button",{ref:j,type:"button","aria-label":"Add "+x+" to canvas",
           style:{border:0,background:"transparent",padding:0,color:"inherit",font:"inherit"},
           onClick:function(){
             const canvas=document.getElementById("real-canvas");
             if(!canvas)return;
             const bounds=canvas.getBoundingClientRect();
             const bottom=Array.from(canvas.querySelectorAll("[data-cy^=draggable-widget-]"))
               .reduce((edge,widget)=>Math.max(edge,widget.getBoundingClientRect().bottom),bounds.top);
             const actions=m.H1.getState().actions;
             const old=m.H1.getState().getGhostDragPosition();
             actions.setGhostDragPosition({frozenTargetRect:{left:bounds.left+12,top:bottom+20}});
             try{g({componentType:t,component:n},"canvas");if(f)f()}finally{actions.setGhostDragPosition(old)}
           },className:"text-center align-items-center clearfix draggable-box-wrapper","data-cy":"custom-component-".concat(r.toLowerCase())}'''),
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
