// STeP Desktop's Vault page scripts (harness/desktop/electron/browser-agent.ts prepareVault/fillVault/fillProtected and
// vault-browser-fields.ts), for the web's sidecar. A saved password or a code reaches the page only as a structured
// argument of Runtime.callFunctionOn in an isolated world, never inside script text, and only after the page and its
// form are checked to be the very ones the Gateway saw a moment before. Keep in step with Desktop's text.

const VISIBLE = `const visible = el => el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';`;
// A login form whose username box has no telling name (a plain text box beside the password) still has one username:
// the only visible text, email or phone box in the password's form.
const PLAIN_USERNAME = `if (!identifiers.length && passwords.length === 1 && passwords[0].form) {
  const plain = [...passwords[0].form.querySelectorAll('input')].filter(el => visible(el) && ['text','email','tel'].includes(el.type));
  if (plain.length === 1) identifiers = plain;
}`;
const PASSWORD_TARGETS = `const allPasswords=[...document.querySelectorAll('input[type=password]')].filter(visible);
const passwords=allPasswords.filter(el=>!/(?:^|\\s)(?:new-password|one-time-code)(?:\\s|$)/i.test(el.autocomplete||'')&&!/\\b(?:new|confirm|create|repeat)[ _-]*password\\b/i.test([el.name,el.id,el.getAttribute('aria-label'),...[...(el.labels||[])].map(label=>label.textContent)].join(' ')));
const excludedPassword=allPasswords.length!==passwords.length;`;
const IDENTIFIERS = `let identifiers = [...document.querySelectorAll('input')].filter(el => visible(el) && (el.type === 'email' || el.autocomplete === 'username' || /^(username|email|login|identifier)$/i.test(el.name || el.id)));`;

/** The page's one sign-in form, or null when there is none or more than one (Desktop's prepareVault). */
export const loginFormScript = `(() => { ${VISIBLE}
  ${PASSWORD_TARGETS}
  if (excludedPassword) return null;
  ${IDENTIFIERS}
  ${PLAIN_USERNAME}
  if (passwords.length > 1 || identifiers.length > 1 || !passwords.length && !identifiers.length) return null;
  const username = identifiers[0], password = passwords[0], form = password?.form || username?.form;
  if (!form || username && username.form !== form || password && password.form !== form || form.method.toLowerCase() !== 'post' || new URL(form.action || location.href, location.href).origin !== location.origin || [username, password].some(el => el && (el.disabled || el.readOnly))) return null;
  return { fingerprint: JSON.stringify([location.href, form.outerHTML]), fields: [username ? 'username' : '', password ? 'password' : ''].filter(Boolean) };
})()`;

/** Fills the checked form with the arguments (username, password, expected, submit) and may press its sign-in. */
export const loginFillFunction = `function(username,password,expected,submit) {
  const visible = el => el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && !el.disabled && !el.readOnly;
  ${PASSWORD_TARGETS}
  if(excludedPassword)return {status:'changed',filledFields:[]};
  ${IDENTIFIERS}
  ${PLAIN_USERNAME}
  const user=identifiers[0], pass=passwords[0], form=pass?.form||user?.form;
  const valid=()=>location.origin===expected.origin && location.href===expected.url && form?.isConnected && form.method.toLowerCase()==='post' && new URL(form.action||location.href,location.href).origin===expected.origin && JSON.stringify([location.href,form.outerHTML])===expected.fingerprint;
  if(passwords.length>1||identifiers.length>1||!form||user&&user.form!==form||pass&&pass.form!==form||!valid()) return {status:'changed',filledFields:[]};
  const same=()=>location.origin===expected.origin&&location.href===expected.url&&form.isConnected&&new URL(form.action||location.href,location.href).origin===expected.origin;
  const filled=[];
  const fill=(el,value,name)=>{if(!visible(el)||!same())return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));filled.push(name);return true;};
  if(user&&!fill(user,username,'username'))return {status:'changed',filledFields:filled};
  if(pass&&!fill(pass,password,'password'))return {status:'partial',filledFields:filled};
  if(!submit)return {status:'filled',filledFields:filled};
  return new Promise(done=>setTimeout(done,400)).then(()=>{
    const words=el=>[el.innerText||'',el.value||'',el.getAttribute('aria-label')||'',el.getAttribute('title')||''].join(' ');
    const named=el=>/\\b(log ?in|sign ?in)\\b|เข้าสู่ระบบ|ลงชื่อเข้าใช้|เข้าระบบ|ล็อกอิน|ล็อคอิน/i.test(words(el));
    const submits=[...form.elements].filter(el=>visible(el)&&(el.tagName==='BUTTON'&&el.type==='submit'||el.tagName==='INPUT'&&['submit','image'].includes(el.type)));
    let target=submits.length===1?submits[0]:null;
    if(!target){
      const signIn=[...new Set([...form.querySelectorAll('button,input[type=button],input[type=submit],a[role=button]'),...document.querySelectorAll('button,input[type=button],input[type=submit]')])].filter(el=>visible(el)&&named(el));
      if(signIn.length===1)target=signIn[0];
    }
    if(!same()||!target&&submits.length)return {status:'filled',filledFields:filled,submitted:false};
    if(target)target.click();else form.requestSubmit();
    return {status:'filled',filledFields:filled,submitted:true};
  });
}`;

// Desktop's vault-browser-fields.ts for a one-time code: one code box, or 6–8 one-character boxes in a row.
const CODE_FIELDS = `
const visibleField = el => el.isConnected && !el.disabled && !el.readOnly && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
const candidates = [...document.querySelectorAll('input,textarea,select')].filter(visibleField);
const pattern = /one-time-code|otp|totp|verification.?code|security.?code|(^|[ _-])code($|[ _-])|รหัสยืนยัน|รหัส otp/i;
const fields = [];
const matches = candidates.filter(el => pattern.test([el.autocomplete,el.name,el.id,el.getAttribute('aria-label'),el.getAttribute('placeholder'),...[...(el.labels||[])].map(label=>label.textContent)].join(' ')));
if (matches.length > 1) {
  const form = matches[0].form;
  if (![6,7,8].includes(matches.length) || matches.some((el,index) => el.maxLength !== 1 || el.form !== form || candidates.indexOf(el)!==candidates.indexOf(matches[0])+index)) throw new Error('VAULT_FORM_UNSUPPORTED');
  matches.forEach((el,index) => fields.push({el,index}));
} else if (matches.length === 1) fields.push({el:matches[0]});
if (!fields.length || fields.some(({el}) => el.form && new URL(el.form.action || location.href,location.href).origin !== location.origin)) throw new Error('VAULT_FORM_UNSUPPORTED');
const fingerprint = JSON.stringify(fields.map(({el,index}) => ['code',index,el.outerHTML,el.form?.action]));
`;

/** The page's code box(es), or an error when there is none or it is unclear. */
export const codeFormScript = `(() => { try { ${CODE_FIELDS} return { fingerprint, fields: fields.length }; } catch { return null; } })()`;

/** Types the code argument into the checked box(es). */
export const codeFillFunction = `function(expected, code) {
  if(location.origin!==expected.origin || location.href!==expected.url) return {status:'changed'};
  let found;
  try { found = (() => { ${CODE_FIELDS} return {fields, fingerprint}; })(); } catch { return {status:'changed'}; }
  const {fields, fingerprint} = found;
  if(fingerprint!==expected.fingerprint) return {status:'changed'};
  if(fields.length>1 && fields.length!==code.length) return {status:'changed'};
  for(const {el,index} of fields){
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,index===undefined?code:code[index]);
    el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  return {status:'filled'};
}`;

/** True when no visible password box still holds a value (the sign-in went on, or the page cleared it). */
export const passwordsClearScript = `![...document.querySelectorAll('input[type=password]')].some(el => el.isConnected && el.value && el.getBoundingClientRect().width > 0)`;
