// The page scripts STeP Desktop runs in its agent browser (harness/desktop/electron/browser-agent.ts), for the web's
// Chromium sidecar. They run in an isolated world made through the DevTools protocol, so a page cannot replace the
// helpers or forge a reference; the AI never sends script of its own. Kept close to Desktop's text on purpose: a fix
// there (what counts as a final step, how a tile is named) should be copied here too.

export const HELPERS = `
const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
const sensitive = el => /password|hidden|file/i.test(el.type || '') || /password|passwd|otp|one.time|verification|credit.card|cc-number|cc-csc|token|secret/i.test([el.name,el.id,el.autocomplete,el.getAttribute('aria-label')].join(' '));
const native = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="menuitem"],[role="tab"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[onclick],[tabindex]:not([tabindex="-1"])';
const inner = el => el.matches(native) ? '' : (el.querySelector('[aria-label]')?.getAttribute('aria-label') || el.querySelector('img[alt]')?.alt || '');
const label = el => (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || inner(el) || el.innerText || el.getAttribute('placeholder') || el.name || el.tagName).trim().slice(0,160);
const near = el => { const box = el.closest('li,article,section,tr,[role="listitem"],[role="row"]'); const h = box?.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]'); const text = (h && !el.contains(h) ? h.innerText : '').replace(/\\s+/g,' ').trim().slice(0,120); return text && !label(el).includes(text) ? text : ''; };
const FINAL = /\\b(submit|send|pay|payment|checkout|check out|place order|order now|buy|purchase|confirm|book now|reserve|register|sign up|subscribe|delete|transfer|donate|approve|sign(?! ?in)|publish|post)\\b|ส่ง|ยืนยัน|ชำระ|จ่าย|สั่งซื้อ|ซื้อ|จอง|ลงทะเบียน|สมัคร|ลบ|โอน|บริจาค|อนุมัติ|ลงนาม|เผยแพร่|โพสต์|บันทึก/i;
const final = el => ((el.tagName === 'BUTTON' || el.tagName === 'INPUT') && el.type === 'submit' && Boolean(el.form)) || el.type === 'image' || FINAL.test([label(el), el.value || '', el.getAttribute('title') || ''].join(' '));
const fingerprint = el => JSON.stringify([el.outerHTML,el.getBoundingClientRect().x,el.getBoundingClientRect().y,el.getBoundingClientRect().width,el.getBoundingClientRect().height]);
const editable = el => el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text','search','email','url','tel','number'].includes(el.type));
`;

/** Waits until the page stops changing (Desktop's settle), at most `limitMs`. */
export const settleScript = (quietMs: number, limitMs: number) => `new Promise(resolve => {
  let quiet; const done = () => { observer.disconnect(); clearTimeout(quiet); clearTimeout(limit); resolve(true); };
  const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(done, ${quietMs}); });
  observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, characterData:true});
  quiet = setTimeout(done, ${quietMs}); const limit = setTimeout(done, ${limitMs});
})`;

export type SnapshotElement = {
  ref: string;
  role: string;
  label: string;
  context?: string;
  editable: boolean;
};
export type PageSnapshot = {
  snapshot: string;
  url: string;
  title: string;
  text: string;
  elements: SnapshotElement[];
  requiresManualLogin: boolean;
};

/** Desktop's snapshot: visible controls with refs, page text, and whether a sign-in form is showing. */
export const snapshotScript = (snapshot: string) => `(() => { ${HELPERS}
  const hovered = new Set();
  let budget = 3000;
  const rules = list => { for (const rule of Array.from(list || [])) { if (--budget < 0) return; if (rule.cssRules) rules(rule.cssRules);
    if (rule.selectorText && rule.style?.cursor === 'pointer') for (const part of rule.selectorText.split(',')) {
      const plain = part.replace(/:(hover|focus|focus-visible|focus-within|active)\\b/g, '').trim();
      if (plain) try { for (const el of Array.from(document.querySelectorAll(plain)).slice(0, 200)) hovered.add(el); } catch {} } } };
  for (const sheet of Array.from(document.styleSheets)) { try { rules(sheet.cssRules); } catch {} }
  const pointer = el => hovered.has(el) || getComputedStyle(el).cursor === 'pointer';
  const found = new Set(document.querySelectorAll(native));
  for (const el of Array.from(document.body?.querySelectorAll('*') || []).slice(0, 4000))
    if (!found.has(el) && pointer(el) && !(el.parentElement && pointer(el.parentElement)) && !el.closest(native) && ![...found].some(f => f !== el && !f.matches(native) && f.contains(el))) found.add(el);
  const all = Array.from(found).filter(visible).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const login = all.some(el => sensitive(el) && el.type !== 'hidden' && el.type !== 'file');
  const controls = all.slice(0,150);
  const refs = new Map();
  const elements = login ? [] : controls.filter(el => !sensitive(el) && !el.disabled).map((el,i) => {
    const ref = 'e'+(i+1); refs.set(ref,{el, fingerprint:fingerprint(el)});
    const context = near(el);
    return {ref, role:el.getAttribute('role') || el.tagName.toLowerCase(), label:label(el), ...(context ? {context} : {}), editable:editable(el)};
  });
  globalThis.__stepBrowser?.observer.disconnect();
  globalThis.__stepBrowser?.controller.abort();
  const state = {snapshot:${JSON.stringify(snapshot)},url:location.href,refs,dirty:false,controller:new AbortController()};
  state.observer = new MutationObserver(() => {state.dirty=true;});
  state.observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
  document.addEventListener('input',()=>{state.dirty=true;},{capture:true,signal:state.controller.signal});
  document.addEventListener('change',()=>{state.dirty=true;},{capture:true,signal:state.controller.signal});
  globalThis.__stepBrowser = state;
  return {snapshot:${JSON.stringify(snapshot)},url:location.href,title:document.title.slice(0,200),text:login ? '' : (document.body?.innerText || '').slice(0,20000),elements,requiresManualLogin:login};
})()`;

export type FillField = { ref: string; value: string };

// The targets of one action, checked against the latest snapshot: a page that changed since (or a ref that now points
// at a different element) is a stale target, and the AI reads again.
const selection = (snapshot: string, refs: string[]) => `const state=globalThis.__stepBrowser;
  if(!state || state.dirty || state.snapshot!==${JSON.stringify(snapshot)} || state.url!==location.href) return {error:'BROWSER_STALE_TARGET'};
  const targets=[];
  for (const ref of ${JSON.stringify(refs)}) {
    const target=state.refs.get(ref); const el=target?.el;
    if(!el || !el.isConnected || !visible(el) || sensitive(el) || el.disabled || fingerprint(el)!==target.fingerprint) return {error:'BROWSER_STALE_TARGET'};
    targets.push(el);
  }`;

/** What an action would touch, for the approval card: labels and whether a click is a final step. */
export const describeScript = (
  snapshot: string,
  refs: string[],
) => `(() => { ${HELPERS} ${selection(snapshot, refs)}
  return {url:location.href, labels:targets.map(el => label(el)), final:targets.length === 1 && final(targets[0]), editable:targets.map(el => editable(el) && !el.readOnly)};
})()`;

export const clickScript = (
  snapshot: string,
  ref: string,
) => `(() => { ${HELPERS} ${selection(snapshot, [ref])}
  const el = targets[0]; const isFinal = final(el);
  state.observer.disconnect(); state.controller.abort(); globalThis.__stepBrowser=null;
  el.click();
  return {performed:true,action:'click',readAgain:true,...(isFinal?{final:true}:{})};
})()`;

export const fillScript = (snapshot: string, fields: FillField[]) => `(() => { ${HELPERS} ${selection(
  snapshot,
  fields.map((f) => f.ref),
)}
  const values = ${JSON.stringify(fields.map((f) => f.value))};
  for (const el of targets) if (!editable(el) || el.readOnly) return {error:'BROWSER_NOT_EDITABLE'};
  state.observer.disconnect(); state.controller.abort(); globalThis.__stepBrowser=null;
  targets.forEach((el, i) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el, values[i]);
    el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  return {performed:true,action:'fill',count:targets.length,readAgain:true};
})()`;
