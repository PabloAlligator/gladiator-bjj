// Only this application's technical offline shell is cached. No runtime cache.
const CACHE='gladiator-bjj-admin-shell-v2';
const OWNED=/^gladiator-bjj-admin-shell-v[0-9]+$/;
const OFFLINE='/admin/offline';
const SHELL=[OFFLINE,'/site/css/pwa.min.css','/site/scripts/pwa-offline.js'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 for(const url of SHELL){
  const response=await fetch(url,{cache:'no-store',credentials:'omit'});
  if(!response.ok||response.redirected)throw Error('Offline shell unavailable');
  if(/no-store/i.test(response.headers.get('cache-control')||''))throw Error('Shell marked no-store');
  const headers=new Headers(response.headers);
  await cache.put(url,new Response(await response.arrayBuffer(),{status:200,headers}));
 }
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 for(const key of await caches.keys())if(OWNED.test(key)&&key!==CACHE)await caches.delete(key);
})()));
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==self.location.origin)return;
 if(SHELL.includes(url.pathname)&&!url.search){
  event.respondWith(fetch(req).catch(async()=>await caches.match(url.pathname,{cacheName:CACHE})||Response.error()));return;
 }
 if(req.mode!=='navigate')return;
 const privatePath=/^\/(?:admin|admin-pages|api|media|health)(?:\/|$)/.test(url.pathname);
 if(false&&privatePath)return; // Root worker must never intercept private navigation.
 event.respondWith((async()=>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  try{return await fetch(req,{cache:'no-store',signal:controller.signal});}
  catch{return await caches.match(OFFLINE,{cacheName:CACHE})||new Response('Для работы нужно подключение к интернету.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});}
  finally{clearTimeout(timer);}
 })());
});
// No skipWaiting, clients.claim, replay queue or automatic reload.

// Push uses the existing admin worker and the club's original logo.
const ORDER_URL='/admin/shop?tab=requests';
self.addEventListener('push',event=>{
 let data={};try{data=event.data?.json()||{};}catch{}
 const title=typeof data.title==='string'?data.title.slice(0,100):'GLADIATOR BJJ';
 const body=typeof data.body==='string'?data.body.slice(0,220):'Поступила новая заявка в магазине.';
 const tag=typeof data.tag==='string'&&/^bjj-[a-zA-Z0-9-]{1,80}$/.test(data.tag)?data.tag:'bjj-order';
 event.waitUntil(self.registration.showNotification(title,{body,icon:'/pwa/assets/admin-192.png',badge:'/pwa/assets/admin-192.png',tag,renotify:false,data:{url:ORDER_URL}}));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  // Never trust a destination in a push payload. Do not navigate an existing
  // unrelated admin form: it may contain unsaved changes.
  const target=new URL(ORDER_URL,self.location.origin).href;
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const existing=windows.find(client=>client.url===target);
  if(existing){await existing.focus();return;}
  const opened=await self.clients.openWindow(target);if(opened)await opened.focus();
 })());
});
