const CACHE_NAME = "worldcall-v94";
const APP_SHELL = ["/", "/style.css?v=77", "/app.js?v=89", "/productivity.js?v=2", "/desktop-overlay.js?v=2", "/reset-password.html", "/manifest.webmanifest", "/icon.svg", "/assets/worldcall-gaming-backdrop.jpg"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  // Never intercept API, Socket.IO, or third-party requests.
  if (request.method !== "GET" || url.origin !== self.location.origin ||
      url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io/") ||
      url.pathname.startsWith("/voice/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).then(response => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put("/", copy));
        return response;
      }).catch(() => caches.match("/"))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
      }
      return response;
    }))
  );
});
self.addEventListener("push",event=>{
 let data={};
 try{data=event.data?event.data.json():{};}catch(_){data={body:event.data?.text()||"You have a WorldCall notification."};}
 event.waitUntil(self.registration.showNotification(String(data.title||"WorldCall"),{
  body:String(data.body||"You have a new WorldCall notification."),
  tag:String(data.tag||"worldcall-notification"),renotify:true,requireInteraction:true,
  actions:[
   {action:"accept",title:"Accept"},
   {action:"decline",title:"Decline"}
  ],
  data:{url:String(data.url||"/"),inviteId:data.inviteId||null}
 }));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||"/",self.location.origin);
 if(event.action==="accept"||event.action==="decline"){
  target.searchParams.set("wcAction",event.action);
  if(event.notification.data?.inviteId)target.searchParams.set("inviteId",String(event.notification.data.inviteId));
 }
 const url=target.href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){
   if(new URL(client.url).origin===self.location.origin){
    try{await client.navigate(url);}catch(_){}
    await client.focus();
    return;
   }
  }
  await self.clients.openWindow(url);
 })());
});
