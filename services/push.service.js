import {createECDH} from 'node:crypto';

const ORDER_URL='/admin/shop?tab=requests';
const MAX_AGE=24*60*60*1000;
const LEASE=120000;
const eligible={admin:{is:{isActive:true,role:'OWNER'}}};

// Only browser push providers are accepted. A subscription must never become
// an arbitrary server-side HTTP request (including localhost/private networks).
export function validPushEndpoint(value){
 if(typeof value!=='string'||value.length>3000)return false;
 try{
  const u=new URL(value),host=u.hostname.toLowerCase();
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&u.pathname!=='/'&&
   (host==='fcm.googleapis.com'||host==='android.googleapis.com'||host==='updates.push.services.mozilla.com'||host==='push.services.mozilla.com'||host==='web.push.apple.com'||host.endsWith('.push.apple.com')||host.endsWith('.notify.windows.com')||host.endsWith('.wns.windows.com'));
 }catch{return false;}
}
function keyBytes(value,size){
 if(typeof value!=='string'||! /^[A-Za-z0-9_-]+$/.test(value)||value.length>100)return null;
 const bytes=Buffer.from(value,'base64url');
 return bytes.length===size&&bytes.toString('base64url')===value?bytes:null;
}
export function validPushSubscription(value){
 if(!value||typeof value!=='object'||!validPushEndpoint(value.endpoint))return false;
 const publicKey=keyBytes(value.keys?.p256dh,65),auth=keyBytes(value.keys?.auth,16);
 if(!publicKey||!auth||publicKey[0]!==4)return false;
 try{const ecdh=createECDH('prime256v1');ecdh.generateKeys();ecdh.computeSecret(publicKey);return true;}catch{return false;}
}
export function pushConfig(env=process.env){
 const subject=env.VAPID_SUBJECT,publicKey=env.VAPID_PUBLIC_KEY,privateKey=env.VAPID_PRIVATE_KEY;
 if(!keyBytes(publicKey,65)||!keyBytes(privateKey,32)||typeof subject!=='string')return null;
 try{
  const url=new URL(subject);
  if(!['mailto:','https:'].includes(url.protocol)||url.username||url.password||url.hash||!url.pathname||subject.length>300)return null;
  if(url.protocol==='mailto:'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url.pathname))return null;
  if(url.protocol==='https:'&&(!url.hostname||url.hostname==='localhost'))return null;
  const ecdh=createECDH('prime256v1');ecdh.setPrivateKey(Buffer.from(privateKey,'base64url'));
  if(ecdh.getPublicKey().toString('base64url')!==publicKey)return null;
  return {subject,publicKey,privateKey};
 }catch{return null;}
}
export function orderPayload(number){return {title:'GLADIATOR BJJ · Новый заказ',body:'Поступила новая заявка в магазине. Нажмите, чтобы открыть заказы.',url:ORDER_URL,tag:'bjj-order-'+number};}
export function testPayload(){return {title:'GLADIATOR BJJ · Проверка уведомлений',body:'Уведомления работают. Новые заказы будут приходить на это устройство.',url:ORDER_URL,tag:'bjj-test-'+Date.now()};}

// The order and its delivery records commit together. Replayed checkout keys do not
// reach this function; the unique constraint is a second line of defense.
export async function enqueueOrderPush(tx,orderNumber){
 const subscriptions=await tx.pushSubscription.findMany({where:eligible,select:{id:true}});
 if(subscriptions.length)await tx.pushDelivery.createMany({data:subscriptions.map(({id})=>({subscriptionId:id,orderNumber}))});
}
export async function sendPush(db,subscription,payload,{config=pushConfig(),transport}={}){
 if(!config)return {status:'disabled'};
 if(!validPushSubscription({endpoint:subscription.endpoint,keys:{p256dh:subscription.p256dh,auth:subscription.auth}})){
  await db.pushSubscription.deleteMany({where:{id:subscription.id,endpoint:subscription.endpoint,p256dh:subscription.p256dh,auth:subscription.auth}});
  return {status:'gone'};
 }
 try{
  const sender=transport||((...args)=>import('web-push').then(module=>module.default.sendNotification(...args)));
  await sender({endpoint:subscription.endpoint,keys:{p256dh:subscription.p256dh,auth:subscription.auth}},JSON.stringify(payload),{vapidDetails:config,TTL:3600,timeout:7000});
  return {status:'sent'};
 }catch(error){
  if([404,410].includes(error.statusCode)){
   await db.pushSubscription.deleteMany({where:{id:subscription.id,endpoint:subscription.endpoint,p256dh:subscription.p256dh,auth:subscription.auth}});
   return {status:'gone'};
  }
  // No endpoint, credentials, payload or exception body in logs.
  console.warn('Web Push delivery failed:',Number.isInteger(error.statusCode)?error.statusCode:'transport');
  return {status:'retry'};
 }
}

export async function drainPushQueue(db,{config=pushConfig(),transport,now=()=>Date.now()}={}){
 if(!config)return 0;
 const cutoff=new Date(now()-MAX_AGE);
 await db.pushDelivery.deleteMany({where:{createdAt:{lt:cutoff}}});
 const jobs=await db.pushDelivery.findMany({where:{nextAttemptAt:{lte:new Date(now())}},orderBy:[{nextAttemptAt:'asc'},{id:'asc'}],take:10});
 let sent=0;
 for(const job of jobs){
  const lease=new Date(now()+LEASE);
  const claim=await db.pushDelivery.updateMany({where:{id:job.id,nextAttemptAt:{lte:new Date(now())}},data:{nextAttemptAt:lease,attempts:{increment:1}}});
  if(!claim.count)continue;
  const current=await db.pushDelivery.findUnique({where:{id:job.id},include:{subscription:{include:{admin:{select:{role:true,isActive:true}}}}}});
  if(!current)continue;
  const s=current.subscription;
  const where={id:job.id,nextAttemptAt:lease};
  if(!s.admin.isActive||s.admin.role!=='OWNER'){
   await db.pushDelivery.deleteMany({where});continue;
  }
  const result=await sendPush(db,s,orderPayload(job.orderNumber),{config,transport});
  if(result.status==='sent')sent++;
  if(['sent','gone'].includes(result.status)||current.attempts>=8||current.createdAt.getTime()<now()-MAX_AGE){
   await db.pushDelivery.deleteMany({where});
  }else{
   const delay=Math.min(3600000,15000*2**Math.min(current.attempts,8));
   await db.pushDelivery.updateMany({where,data:{nextAttemptAt:new Date(now()+delay)}});
  }
 }
 return sent;
}
export function startPushWorker(db){
 let running=null,stopped=false;
 const config=pushConfig();
 if(!config){console.info('Web Push отключён: задайте корректные VAPID-параметры.');return async()=>{};}
 const tick=()=>{
  if(stopped||running)return;
  running=drainPushQueue(db,{config}).catch(()=>console.error('Web Push: не удалось обработать очередь.')).finally(()=>{running=null;});
 };
 const timer=setInterval(tick,5000);timer.unref();tick();
 return async()=>{stopped=true;clearInterval(timer);await running;};
}
