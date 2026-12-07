import { INTERACTIVE_SELECTOR, PLAIN_TEXT_CLICK_SOURCE } from './recorder';

/**
 * Script injected at the start of <head> of every proxied HTML page. Plain ES2017 in a string so
 * no bundler helper can leak into it. Messages to the parent follow CONTRACT: source 'liveshot-shim'.
 */
const BODY = `
var S=C.sid,P='/api/sessions/'+S+'/proxy',T='/api/sessions/'+S+'/telemetry',W=window,D=document,par=W.parent!==W?W.parent:null;
var plain=(${PLAIN_TEXT_CLICK_SOURCE});
function rw(u){return typeof u==='string'&&u.charAt(0)==='/'&&u.charAt(1)!=='/'&&u.indexOf('/api/sessions/')!==0?P+u:u}
function post(m){m.source='liveshot-shim';try{par&&par.postMessage(m,'*')}catch(e){}}
var OF=W.fetch.bind(W),q=[],tm=0,restoring=!!C.checkout;
function flush(b){clearTimeout(tm);while(q.length){var body=JSON.stringify({events:q.splice(0,100)});if(b&&navigator.sendBeacon)navigator.sendBeacon(T,body);else OF(T,{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true}).catch(function(){})}}
function send(ev){ev.t=Date.now();q.push(ev);clearTimeout(tm);tm=setTimeout(flush,300)}
var stateDone=false,drawerDone=!C.checkout,ready=false;
function fire(){if(ready)return;ready=true;restoring=false;post({type:'ready'})}
function check(){if(ready||!stateDone||!drawerDone)return;(D.fonts&&D.fonts.ready||Promise.resolve()).then(fire,fire)}
setTimeout(fire,2500);
W.fetch=function(i,o){var u=typeof i==='string'?i:i instanceof URL?i.href:i&&i.url,m=String(o&&o.method||i&&i.method||'GET').toUpperCase();
if(typeof i==='string')i=rw(i);else if(i instanceof URL){if(i.origin===location.origin)i=rw(i.pathname+i.search)}
else if(i&&i.url){var x=new URL(i.url);if(x.origin===location.origin&&x.pathname.indexOf('/api/sessions/')!==0)i=new Request(P+x.pathname+x.search,i)}
var isState=/\\/api\\/state(\\?|$)/.test(String(u)),done=function(){if(isState&&!stateDone){stateDone=true;check()}};
var p=OF(i,o);p.then(function(r){post({type:'network',method:m,url:String(u),status:r.status});done()},done);return p};
var XO=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){var a=[].slice.call(arguments);a[1]=rw(String(a[1]));return XO.apply(this,a)};
var ID=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
if(ID&&ID.set)Object.defineProperty(HTMLImageElement.prototype,'src',{configurable:true,enumerable:ID.enumerable,get:ID.get,set:function(v){ID.set.call(this,rw(String(v)))}});
var SA=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){if((n==='src'||n==='href')&&typeof v==='string')v=rw(v);return SA.call(this,n,v)};
function fix(el){if(!el||el.nodeType!==1)return;['src','href'].forEach(function(a){var v=el.getAttribute(a);if(v&&rw(v)!==v&&/^(IMG|LINK|SCRIPT|SOURCE|A)$/.test(el.tagName))SA.call(el,a,rw(v))});if(el.querySelectorAll)[].forEach.call(el.querySelectorAll('img[src^="/"],link[href^="/"],script[src^="/"],source[src^="/"],a[href^="/"]'),function(c){if(c!==el)fix(c)})}
new MutationObserver(function(ms){ms.forEach(function(r){if(r.type==='attributes')fix(r.target);else[].forEach.call(r.addedNodes,fix)})}).observe(D.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src','href']});
function str(a){if(a instanceof Error)return a.stack||String(a);if(typeof a==='object'){try{return JSON.stringify(a)}catch(e){}}return String(a)}
['log','info','warn','error','debug'].forEach(function(l){var o=console[l];console[l]=function(){var t=[].map.call(arguments,str).join(' ').slice(0,4000);post({type:'console',level:l,text:t});send({type:'console',level:l,text:t});return o.apply(console,arguments)}});
W.addEventListener('error',function(e){var t='Uncaught '+(e.error&&e.error.name?e.error.name+': ':'')+(e.error&&e.error.message||e.message||'error'),s=e.error&&e.error.stack?String(e.error.stack).slice(0,4000):undefined;post({type:'console',level:'error',text:t});send({type:'console',level:'error',text:t,stack:s})});
W.addEventListener('unhandledrejection',function(e){var r=e.reason,t='Uncaught (in promise) '+(r&&r.message?(r.name?r.name+': ':'')+r.message:str(r));post({type:'console',level:'error',text:t});send({type:'console',level:'error',text:t,stack:r&&r.stack?String(r.stack).slice(0,4000):undefined})});
D.addEventListener('click',function(e){var raw=e.target;if(restoring||!raw||raw.nodeType!==1||plain(raw))return;var el=raw.closest(${JSON.stringify(INTERACTIVE_SELECTOR)})||raw,tid=el.closest('[data-testid]'),tag=el.tagName.toLowerCase();
var text=String(el.innerText||el.value||'').trim().replace(/\\s+/g,' ').slice(0,60),aria=el.getAttribute('aria-label')||el.placeholder||'';
var role=el.getAttribute('role')||(tag==='button'?'button':tag==='a'?'link':tag==='input'||tag==='textarea'?'textbox':undefined);
var target={label:aria||text||(tid&&tid.getAttribute('data-testid'))||tag,tag:tag};if(tid)target.testId=tid.getAttribute('data-testid');if(role)target.role=role;if(text)target.text=text;
var x=Math.round(e.clientX),y=Math.round(e.clientY);post({type:'step',action:'click',x:x,y:y,target:target});send({type:'step',action:'click',x:x,y:y,target:target})},true);
W.addEventListener('pagehide',function(){flush(true)});
W.addEventListener('message',function(e){var d=e.data;if(!d||d.source!=='liveshot-parent'||d.type!=='click')return;var el=D.elementFromPoint(d.x,d.y);if(!el)return;
var o={bubbles:true,cancelable:true,view:W,clientX:d.x,clientY:d.y};el.dispatchEvent(new MouseEvent('mousedown',o));if(el.focus)el.focus();el.dispatchEvent(new MouseEvent('mouseup',o));el.dispatchEvent(new MouseEvent('click',o))});
if(C.checkout){var st=Date.now(),iv=setInterval(function(){var open=D.querySelector('[data-testid="continue-shopping"]');
if(open||Date.now()-st>2000){clearInterval(iv);drawerDone=true;restoring=false;check();return}
var bag=D.querySelector('[data-testid="bag-button"]');if(bag&&stateDone&&!bag.__ls){bag.__ls=1;bag.click()}},40)}
`;

/** Self-contained IIFE for a proxied page of `sessionId`; `checkout` restores the checkout screen. */
export function proxyShim({ sessionId, checkout }: { sessionId: string; checkout: boolean }): string {
  const cfg = JSON.stringify({ sid: sessionId, checkout: !!checkout }).replace(/</g, '\\u003c');
  return `(function(){if(window.__liveshotShim)return;window.__liveshotShim=1;var C=${cfg};${BODY.replace(/\n/g, '')}})();`;
}
