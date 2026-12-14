import {mount} from './common.js';
const path='/api/admin/push';
const toBytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
const matchesKey=(subscription,key)=>{
 const current=subscription?.options?.applicationServerKey;
 if(!current||!key)return false;
 const a=new Uint8Array(current),b=toBytes(key);
 return a.length===b.length&&a.every((v,i)=>v===b[i]);
};
const ios=()=>/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
const request=(api,method,endpoint,body)=>api(path+endpoint,{method,body:JSON.stringify(body)});

async function getRegistration(){
 const scope=new URL('/admin/',location.origin).href;
 const registrations=await navigator.serviceWorker.getRegistrations();
 const existing=registrations.find(r=>r.scope===scope);
 if(existing&&[existing.active,existing.waiting,existing.installing].some(w=>w&&new URL(w.scriptURL).pathname!=='/admin/sw.js'))throw Error('Обнаружен другой service worker. Обновите приложение.');
 const reg=await navigator.serviceWorker.register('/admin/sw.js',{scope:'/admin/',updateViaCache:'none'});
 if(reg.active)return reg;
 // A root worker can resolve navigator.serviceWorker.ready first; wait for
 // the explicit admin registration, not a worker for the public website.
 await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{clearInterval(timer);reject(Error('Не удалось активировать приложение. Обновите страницу.'));},12000);
  const timer=setInterval(()=>{if(reg.active){clearInterval(timer);clearTimeout(timeout);resolve();}},100);
 });return reg;
}
mount('notifications',ctx=>{
 const {root,api,feedback,setSaving}=ctx;
 let config=null,reg=null,subscription=null,connected=false,busy=false,disposed=false,supported=false;
 const el=sel=>root.querySelector(sel);
 const render=()=>`<section class="panel"><h2>Push-уведомления о новых заказах</h2><p>Уведомления приходят на подписанные устройства владельца, даже когда сайт закрыт, если доставка разрешена операционной системой.</p><p><strong>Текущее устройство:</strong> <span data-push-state role="status">Проверяем настройки…</span></p><p data-push-hint></p><p data-push-count></p><div class="actions"><button class="btn btn--primary" type="button" data-push-enable disabled>Включить уведомления</button><button class="btn" type="button" data-push-test disabled>Отправить тест</button><button class="btn" type="button" data-push-disable disabled>Отключить на этом устройстве</button></div><p>На iPhone и iPad (iOS/iPadOS 16.4+) добавьте административное приложение на экран «Домой» через Safari и откройте его оттуда. Для доставки нужен интернет. Публичный сайт не запрашивает разрешение на уведомления магазина. Подписка сохраняется после закрытия приложения и выхода из аккаунта; на общем устройстве отключите её перед выходом.</p></section>`;
 function paint(message){
  if(disposed)return;
  const hint=el('[data-push-hint]'),count=el('[data-push-count]');
  el('[data-push-state]').textContent=message||(connected?'Подключено':subscription?'Требуется повторное подключение':'Не подключено');
  hint.textContent=!window.isSecureContext?'Для уведомлений нужен HTTPS или localhost.':ios()&&!standalone()?'Сначала установите админку на экран «Домой».':!supported?'Этот браузер не поддерживает Web Push.':config&&!config.configured?'На сервере ещё не настроены VAPID-ключи.':supported&&Notification.permission==='denied'?'Разрешите уведомления в настройках браузера или приложения.':'';
  count.textContent=config?`Подключённых подписок вашей учётной записи: ${config.subscriptions}.`:'';
  el('[data-push-enable]').disabled=busy||!supported||!config?.configured||!reg||connected||Notification.permission==='denied';
  el('[data-push-test]').disabled=busy||!connected||!config?.configured;
  el('[data-push-disable]').disabled=busy||!subscription;
 }
 async function refresh(){
  config=await api(path+'/status');
  supported=window.isSecureContext&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&(!ios()||standalone());
  connected=false;subscription=null;
  if(supported){
   reg=await getRegistration();subscription=await reg.pushManager.getSubscription();
   if(subscription){const status=await request(api,'POST','/check',{endpoint:subscription.endpoint});connected=status.subscribed&&matchesKey(subscription,config.publicKey)&&Notification.permission==='granted';}
  }
  paint();
 }
 async function run(action){
  if(busy||disposed)return;busy=true;setSaving(true);paint();
  try{await action();if(!disposed)await refresh();}
  catch(error){if(!disposed){feedback(error.message||'Не удалось выполнить действие.',true);try{await refresh();}catch{}}}
  finally{busy=false;setSaving(false);paint();}
 }
 async function enable(){
  // Call requestPermission from the direct button interaction, before any
  // asynchronous network or service-worker work (required by iOS/Safari).
  const permission=await Notification.requestPermission();if(permission!=='granted')throw Error('Разрешение на уведомления не получено.');
  if(subscription&&!matchesKey(subscription,config.publicKey)){
   await request(api,'DELETE','/subscribe',{endpoint:subscription.endpoint});await subscription.unsubscribe();subscription=null;
  }
  subscription=subscription||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:toBytes(config.publicKey)});
  await request(api,'POST','/subscribe',subscription.toJSON());feedback('Уведомления подключены.');
 }
 async function disable(){
  await request(api,'DELETE','/subscribe',{endpoint:subscription.endpoint});
  await subscription.unsubscribe();subscription=null;feedback('Уведомления на этом устройстве отключены.');
 }
 async function test(){await request(api,'POST','/test',{endpoint:subscription.endpoint});feedback('Тестовое уведомление передано сервису доставки.');}
 return {render,bind(){
  el('[data-push-enable]').onclick=()=>void run(enable);
  el('[data-push-disable]').onclick=()=>void run(disable);
  el('[data-push-test]').onclick=()=>void run(test);
  // Do not block SPA navigation while a registration installs.
  void refresh().catch(error=>{if(!disposed){paint('Не удалось проверить подписку');feedback(error.message,true);}});
 },dispose(){disposed=true;}};
});
