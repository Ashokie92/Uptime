import { appOrigin } from './config';

export const otpRequestHeader='X-Uptime-Account-Challenge';
export const inboxRequestParam='request';
export const inboxRequestId=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const loopback=['localhost','127.0.0.1','[::1]'];

export function localOtpInboxUrl(challengeId: string) {
  const setting=process.env.LOCAL_INBOX_ORIGIN;
  if (!setting || !URL.canParse(setting) || !loopback.includes(new URL(appOrigin()).hostname)) return undefined;
  const inbox=new URL(setting);
  if (inbox.protocol!=='http:' || !loopback.includes(inbox.hostname) || inbox.username || inbox.password) return undefined;
  const url=new URL('/',inbox);
  url.searchParams.set(inboxRequestParam,challengeId);
  return url.href;
}

function escapeHtml(text:string) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}

export function renderLocalInbox(messages:readonly string[], app:string, request?:string) {
  const items=messages.flatMap((message) => {
    const [head,...body]=message.split(/\r?\n\r?\n/);
    const headers=head.replace(/\r?\n[ \t]+/g,' ');
    const field=(name:string) => headers.match(new RegExp(`^${name}:[ \\t]*([^\\r\\n]+)`,'im'))?.[1].trim();
    if (request && request.toLowerCase()!==field(otpRequestHeader)?.toLowerCase()) return [];
    const text=body.join('\n\n').replace(/=\r?\n/g,'');
    const token=text.match(/http:\/\/localhost:3000\/verify#([\w-]{43})(?![\w-])/)?.[1];
    const content=text.replace(/http:\/\/localhost:3000\/verify#[\w-]{43}/g,'[Verification link]');
    return [`<article><h2>${escapeHtml(field('Subject') ?? 'Email')}</h2><p>${escapeHtml(field('To') ?? '')}</p>${token?`<p><a href="${app}/verify#${token}">Open verification link</a></p>`:''}<pre>${escapeHtml(content)}</pre></article>`];
  }).join('');
  const heading=request?'Verification email':'Uptime Desk local inbox';
  const help=request?'Use the code below on the screen that opened this inbox.':'Verification emails and alerts for the local app appear here.';
  const refresh=request?`/?${new URLSearchParams({[inboxRequestParam]:request})}`:'/';
  const empty=request?'This verification email has not arrived yet. Refresh in a moment.':'No messages yet.';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${heading}</title>
    <style>body{font:1rem/1.5 system-ui,sans-serif;color:#132b2a;max-width:47rem;margin:2rem auto;padding:0 1rem}article{border-top:1px solid #dbe7e4;padding-bottom:.8rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}a{color:#086a59}</style>
    <h1>${heading}</h1><p>${help}</p><p><a href="${refresh}">Refresh inbox</a></p>
    ${items || `<p>${empty}</p>`}</html>`;
}
