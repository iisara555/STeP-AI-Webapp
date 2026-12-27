// Web pages and small apps the AI writes (artifact_save, a .html file in the Workspace), opened in the chat to try
// (docs/web-apps.md). The page is the AI's code, so it never runs as this site: the Gateway sends it with a
// Content-Security-Policy `sandbox` (an origin of its own, opaque, whatever frames it), no network at all
// (connect-src 'none', no outside scripts, pictures or fonts, no forms), and only inside this app's own frame.
// Libraries a page needs for 3D and charts come from this server (three.js, Chart.js), never from a CDN.
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import type { ServerResponse } from 'node:http';

/** STEP_WEB_APPS=on turns pages on; off by default because the reverse proxy must pass their headers (docs). */
export function webAppsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.STEP_WEB_APPS ?? 'off').trim().toLowerCase();
  if (value !== 'on' && value !== 'off') throw new Error('STEP_WEB_APPS ต้องเป็น off หรือ on');
  return value === 'on';
}

/** Largest page the Gateway opens: artifact_save keeps a page under 500 KB. */
export const MAX_APP_PAGE_BYTES = 1_000_000;

/** Where a page's libraries are, from the page's own address `<gateway>/apps/<workspace>/<name>`. */
const LIB = '../lib/';

/** Library folders a page may load, by the name in its address, and which of their files. */
const LIBRARIES: Record<string, { pkg: string; dirs: string[] }> = {
  three: { pkg: 'three', dirs: ['build', 'examples/jsm'] },
  'chart.js': { pkg: 'chart.js', dirs: ['dist', 'auto'] },
  'kurkle-color': { pkg: '@kurkle/color', dirs: ['dist'] },
};

/** The import map a page gets when it has none: `import * as THREE from 'three'` and Chart.js modules work. */
export const APP_IMPORT_MAP = {
  imports: {
    three: `${LIB}three/build/three.module.js`,
    'three/addons/': `${LIB}three/examples/jsm/`,
    'three/examples/jsm/': `${LIB}three/examples/jsm/`,
    'chart.js': `${LIB}chart.js/dist/chart.js`,
    'chart.js/auto': `${LIB}chart.js/auto/auto.js`,
    '@kurkle/color': `${LIB}kurkle-color/dist/color.esm.js`,
  },
};

/**
 * Runs before the page's own code: storage that lasts while the page is open (the sandbox has none and a page
 * that touches localStorage would stop), alert() shown inside the page (the sandbox blocks dialogs), and errors
 * told to the chat so the employee can ask the AI to fix them. Messages carry the error text only.
 */
const PRELUDE = `<script>(function(){
var m=function(){var s=new Map();return{getItem:function(k){k=String(k);return s.has(k)?s.get(k):null},setItem:function(k,v){s.set(String(k),String(v))},removeItem:function(k){s.delete(String(k))},clear:function(){s.clear()},key:function(i){return Array.from(s.keys())[i]||null},get length(){return s.size}}};
["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}});
var tell=function(t){try{parent.postMessage({type:"step-app-error",message:String(t||"").slice(0,300)},"*")}catch(_){}};
window.addEventListener("error",function(e){tell(e.message||(e.target&&e.target.src?"โหลดไม่ได้: "+e.target.src:""))},true);
window.addEventListener("unhandledrejection",function(e){tell(e.reason&&e.reason.message||e.reason)});
window.alert=function(t){var d=document.createElement("div");d.textContent=String(t);d.setAttribute("role","status");d.style.cssText="position:fixed;left:50%;bottom:16px;transform:translateX(-50%);max-width:90%;padding:10px 14px;border-radius:10px;background:#222;color:#fff;font:14px/1.4 system-ui,sans-serif;z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,.25)";(document.body||document.documentElement).appendChild(d);setTimeout(function(){d.remove()},4000)};
})();</script>`;

const CDN = String.raw`https?:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com|esm\.sh|cdn\.skypack\.dev)\/`;
/** three.js from a CDN: `…/three@0.160.0/build/three.module.js`, `…/three@x/examples/jsm/…`, or the bare package. */
const THREE_CDN = new RegExp(
  String.raw`${CDN}three(?:@[\w.^~-]+)?((?:\/[\w./-]*)?)(?:\?[\w=&.-]*)?(?=["'\s)])`,
  'g',
);
/** Chart.js from a CDN (jsDelivr, unpkg, cdnjs): always this server's UMD build unless a module path is named. */
const CHART_CDN = new RegExp(
  String.raw`(?:${CDN}chart\.js(?:@[\w.^~-]+)?|https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/Chart\.js\/[\w.-]+)((?:\/[\w./-]*)?)(?=["'\s)])`,
  'g',
);

function threePath(path: string) {
  const p = path.replace(/^\/+/, '');
  if (!p || p === 'build/three.module.min.js' || p === 'build/three.min.js' || p === 'build/three.js')
    return 'build/three.module.js';
  if (p === 'build/three.core.min.js') return 'build/three.core.js';
  return p;
}

function chartPath(path: string) {
  const p = path.replace(/^\/+/, '');
  if (/^(?:dist\/)?chart\.umd(?:\.min)?\.js$/.test(p)) return 'dist/chart.umd.min.js';
  if (p === 'auto' || p === 'auto/auto.js' || p === '+esm')
    return p === '+esm' ? 'dist/chart.js' : 'auto/auto.js';
  if (p === 'dist/chart.js' || p === 'dist/chart.esm.js') return 'dist/chart.js';
  return 'dist/chart.umd.min.js';
}

/** The page as the frame gets it: CDN links point at this server's copies, the prelude (and an import map) first. */
export function prepareAppPage(html: string): string {
  let page = html
    .replace(THREE_CDN, (_m, path: string) => `${LIB}three/${threePath(path)}`)
    .replace(CHART_CDN, (_m, path: string) => `${LIB}chart.js/${chartPath(path)}`);
  const head =
    PRELUDE +
    (/<script\b[^>]*\btype\s*=\s*["']?importmap/i.test(page)
      ? ''
      : `<script type="importmap">${JSON.stringify(APP_IMPORT_MAP)}</script>`);
  // As early as the document allows: an import map must come before the page's first module script.
  const at = /<head\b[^>]*>/i.exec(page) ?? /<html\b[^>]*>/i.exec(page) ?? /<!doctype[^>]*>/i.exec(page);
  if (at) {
    const end = at.index + at[0].length;
    page = page.slice(0, end) + head + page.slice(end);
  } else page = head + page;
  return /<meta\b[^>]*charset/i.test(page) ? page : '<meta charset="utf-8">' + page;
}

/**
 * Headers of a page: its own opaque origin (CSP sandbox, even if opened outside the frame), scripts inline or from
 * this server only, no network, no forms, no permissions, framed only by the app (`appOrigin`).
 */
export function appPageHeaders(appOrigin: string | undefined, bytes: number): Record<string, string> {
  const ancestors = appOrigin ? `'self' ${appOrigin}` : "'self'";
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': String(bytes),
    'Content-Security-Policy': [
      'sandbox allow-scripts allow-pointer-lock allow-downloads',
      "default-src 'none'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
      "style-src 'self' 'unsafe-inline'",
      'img-src data: blob:',
      'font-src data:',
      'media-src data: blob:',
      "connect-src 'none'",
      'worker-src blob:',
      "frame-src 'none'",
      "object-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      `frame-ancestors ${ancestors}`,
    ].join('; '),
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), display-capture=(), clipboard-read=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  };
}

/** A page opens only inside a frame of this app: not as a tab of this site, not from another site's page. */
export function appFrameRequestAllowed(headers: Record<string, string | string[] | undefined>): boolean {
  const dest = headers['sec-fetch-dest'];
  const site = headers['sec-fetch-site'];
  if (dest !== undefined && dest !== 'iframe') return false;
  if (site !== undefined && site !== 'same-origin' && site !== 'same-site') return false;
  return true;
}

const require = createRequire(import.meta.url);
const roots = new Map<string, Promise<string>>();
const cache = new Map<string, Promise<Buffer>>();

/** A package's folder, found from its entry (some packages do not export package.json). */
function packageRoot(pkg: string): Promise<string> {
  let found = roots.get(pkg);
  if (!found) {
    found = (async () => {
      let dir = dirname(require.resolve(pkg));
      for (let i = 0; i < 6; i++) {
        try {
          const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: string };
          if (meta.name === pkg) return await realpath(dir);
        } catch {
          // Not this folder; go up.
        }
        dir = dirname(dir);
      }
      throw new Error(`ไม่พบ ${pkg}`);
    })();
    roots.set(pkg, found);
  }
  return found;
}

/** The file behind `/apps/lib/<library>/<path>`, or null when it is not one a page may load. */
export async function appLibraryFile(pathname: string): Promise<Buffer | null> {
  const match = /^\/apps\/lib\/([a-z.-]+)\/(.+)$/.exec(pathname);
  if (!match) return null;
  const library = LIBRARIES[match[1]];
  let rest: string;
  try {
    rest = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (
    !library ||
    !/^[\w./-]+\.m?js$/.test(rest) ||
    rest.split('/').some((part) => part === '..' || part === '.')
  )
    return null;
  if (!library.dirs.some((dir) => rest.startsWith(dir + '/'))) return null;
  const key = `${library.pkg}/${rest}`;
  let file = cache.get(key);
  if (!file) {
    file = (async () => {
      const root = await packageRoot(library.pkg);
      const real = await realpath(join(root, rest));
      if (!real.startsWith(root + sep)) throw new Error('OUTSIDE');
      return readFile(real);
    })();
    cache.set(key, file);
    file.catch(() => cache.delete(key));
  }
  try {
    return await file;
  } catch {
    return null;
  }
}

/** Sends a library file to a page's frame: any origin may load it (the page's own is opaque), cached a day. */
export function sendAppLibrary(res: ServerResponse, body: Buffer | null) {
  res.removeHeader('X-Frame-Options');
  if (!body) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end('not found');
  }
  res.writeHead(200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Content-Length': String(body.length),
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Cache-Control': 'public, max-age=86400',
  });
  res.end(body);
}
