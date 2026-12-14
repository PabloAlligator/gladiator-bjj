const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createECDH,randomBytes,randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..');
const source=file=>readFileSync(path.join(root,file),'utf8');
const keypair=()=>{const e=createECDH('prime256v1');e.generateKeys();return {publicKey:e.getPublicKey().toString('base64url'),privateKey:Buffer.from(e.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url')};};
const subscription=(id='sub1')=>({id,endpoint:'https://fcm.googleapis.com/fcm/send/'+id,p256dh:keypair().publicKey,auth:randomBytes(16).toString('base64url')});
const config=()=>({subject:'mailto:test@example.test',...keypair()});

test('VAPID: validated matching pair; malformed keys, unsafe subjects and SSRF endpoints rejected',async()=>{
 const {pushConfig,validPushEndpoint,validPushSubscription}=await import('../services/push.service.js');
 const c=config(),env={VAPID_SUBJECT:c.subject,VAPID_PUBLIC_KEY:c.publicKey,VAPID_PRIVATE_KEY:c.privateKey};
 assert.deepEqual(pushConfig(env),c);assert.equal(pushConfig({...env,VAPID_PRIVATE_KEY:keypair().privateKey}),null);assert.equal(pushConfig({...env,VAPID_SUBJECT:'http://localhost'}),null);
 for(const endpoint of ['https://localhost/a','https://127.0.0.1/a','https://169.254.169.254/a','https://fcm.googleapis.com.evil.test/a','https://fcm.googleapis.com:444/a','https://user@fcm.googleapis.com/a','http://fcm.googleapis.com/a'])assert.equal(validPushEndpoint(endpoint),false,endpoint);
 for(const endpoint of ['https://fcm.googleapis.com/fcm/send/abc','https://updates.push.services.mozilla.com/wpush/v2/a','https://web.push.apple.com/Qabc','https://wns2-par.notify.windows.com/w/?token=abc'])assert.equal(validPushEndpoint(endpoint),true,endpoint);
 const s=subscription();assert.ok(validPushSubscription({endpoint:s.endpoint,keys:{p256dh:s.p256dh,auth:s.auth}}));assert.equal(validPushSubscription({endpoint:s.endpoint,keys:{p256dh:s.p256dh,auth:'abc'}}),false);
});

test('New order creates exactly one queue row per active OWNER device; replay and failed validation do not enqueue',async()=>{
 const {createShopRequest,consentVersion}=await import('../services/shop.service.js');const {enqueueOrderPush}=await import('../services/push.service.js');
 const saved=[],deliveries=[],settings={operator:'Тест',address:'Адрес',inn:'123',contact:'Контакт',policy:'Политика',consent:'Согласие',enabled:true};
 const db={shopSettings:{findUnique:async()=>settings},shopProduct:{findMany:async()=>[{id:'product',title:'Товар',variants:JSON.stringify([{code:'m',label:'M',price:10000,available:true}]),photos:'[]',published:true}]},shopRequest:{findUnique:async({where})=>saved.find(x=>x.key===where.key),create:async({data})=>{saved.push(data);return {number:data.number};}},pushSubscription:{findMany:async({where})=>{assert.deepEqual(where,{admin:{is:{isActive:true,role:'OWNER'}}});return [{id:'a'},{id:'b'}];}},pushDelivery:{createMany:async({data})=>deliveries.push(...data)},$transaction:async fn=>fn(db)};
 const body={key:randomUUID(),name:'Тест',phone:'+79000000000',consent:true,consentVersion:consentVersion(settings),items:[{id:'product',code:'m',price:10000,quantity:1}]};
 const result=await createShopRequest(db,body,enqueueOrderPush);assert.deepEqual(await createShopRequest(db,body,enqueueOrderPush),result);assert.equal(saved.length,1);assert.deepEqual(deliveries,[{subscriptionId:'a',orderNumber:result.number},{subscriptionId:'b',orderNumber:result.number}]);
 await assert.rejects(createShopRequest(db,{...body,key:randomUUID(),consent:false},enqueueOrderPush));assert.equal(deliveries.length,2);
});

test('Delivery payload contains no customer details, uses own logo in SW; 404/410 remove expired subscription, transport failures retry',async()=>{
 const {sendPush,orderPayload}=await import('../services/push.service.js');const s=subscription(),c=config(),deletions=[];
 const db={pushSubscription:{deleteMany:async args=>{deletions.push(args);return {count:1};}}};
 const payload=orderPayload('ABCD');assert.equal(payload.url,'/admin/shop?tab=requests');assert.equal(payload.tag,'bjj-order-ABCD');assert.doesNotMatch(JSON.stringify(payload),/phone|customer|7900/);
 assert.deepEqual(await sendPush(db,s,payload,{config:c,transport:async(sub,raw,options)=>{assert.equal(sub.endpoint,s.endpoint);assert.deepEqual(JSON.parse(raw),payload);assert.equal(options.timeout,7000);assert.deepEqual(options.vapidDetails,c);}}),{status:'sent'});
 for(const statusCode of [404,410])assert.deepEqual(await sendPush(db,s,payload,{config:c,transport:async()=>{throw {statusCode};}}),{status:'gone'});
 assert.equal(deletions.length,2);assert.equal(deletions[0].where.id,s.id);
 assert.deepEqual(await sendPush(db,s,payload,{config:c,transport:async()=>{throw {statusCode:503};}}),{status:'retry'});assert.equal(deletions.length,2);
 assert.deepEqual(await sendPush(db,s,payload,{config:null,transport:async()=>assert.fail()}),{status:'disabled'});
});

test('Queue claims due rows, skips inactive owners, retries independently, and does not resend successful devices',async()=>{
 const {drainPushQueue}=await import('../services/push.service.js');const c=config();let clock=Date.now();const subs=[{...subscription('ok'),admin:{isActive:true,role:'OWNER'}},{...subscription('retry'),admin:{isActive:true,role:'OWNER'}},{...subscription('inactive'),admin:{isActive:false,role:'OWNER'}},{...subscription('trainer'),admin:{isActive:true,role:'TRAINER'}}];
 const rows=new Map(subs.map((s,i)=>[String(i),{id:String(i),orderNumber:'ABC',createdAt:new Date(clock),nextAttemptAt:new Date(clock),attempts:0,subscription:s}]));
 const db={pushDelivery:{deleteMany:async({where})=>{for(const [id,row] of rows){if(where.id===id&&(!where.nextAttemptAt||+where.nextAttemptAt===+row.nextAttemptAt)||where.createdAt&&row.createdAt<where.createdAt.lt)rows.delete(id);}return {count:1};},findMany:async({where})=>[...rows.values()].filter(r=>r.nextAttemptAt<=where.nextAttemptAt.lte).map(r=>({...r})),updateMany:async({where,data})=>{const r=rows.get(where.id);if(!r||where.nextAttemptAt?.lte&&r.nextAttemptAt>where.nextAttemptAt.lte||where.nextAttemptAt instanceof Date&&+r.nextAttemptAt!==+where.nextAttemptAt)return {count:0};r.nextAttemptAt=data.nextAttemptAt;if(data.attempts)r.attempts+=data.attempts.increment;return {count:1};},findUnique:async({where})=>rows.get(where.id)},pushSubscription:{deleteMany:async()=>({count:0})}};
 const calls=[];const transport=async sub=>{calls.push(sub.endpoint);if(sub.endpoint.endsWith('/retry')&&calls.filter(x=>x.endsWith('/retry')).length===1)throw {statusCode:503};};
 assert.equal(await drainPushQueue(db,{config:c,transport,now:()=>clock}),1);assert.equal(rows.size,1);assert.equal(calls.length,2);assert.ok(rows.has('1'));assert.equal(await drainPushQueue(db,{config:c,transport,now:()=>clock}),0);clock+=60000;assert.equal(await drainPushQueue(db,{config:c,transport,now:()=>clock}),1);assert.equal(rows.size,0);assert.equal(calls.filter(x=>x.endsWith('/ok')).length,1);
});

test('Additive SQLite migration preserves users, protects queue uniqueness and cascades invalid subscriptions',()=>{
 const db=new DatabaseSync(':memory:');try{
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE "User" (id TEXT PRIMARY KEY); INSERT INTO "User" VALUES (\'owner\');');
  db.exec(source('prisma/migrations/202612140001_push_notifications/migration.sql'));
  db.exec(`INSERT INTO "PushSubscription" (id,adminId,endpoint,p256dh,auth,updatedAt) VALUES ('s','owner','https://fcm.googleapis.com/a','key','auth',CURRENT_TIMESTAMP); INSERT INTO "PushDelivery" (id,subscriptionId,orderNumber) VALUES ('d','s','order');`);
  assert.throws(()=>db.exec(`INSERT INTO "PushDelivery" (id,subscriptionId,orderNumber) VALUES ('d2','s','order');`));
  db.exec(`DELETE FROM "PushSubscription" WHERE id='s'`);assert.equal(db.prepare('SELECT count(*) AS n FROM "PushDelivery"').get().n,0);assert.equal(db.prepare('SELECT count(*) AS n FROM "User"').get().n,1);assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{db.close();}
});

test('Admin worker shows original Gladiator icon and opens only the exact authorized requests URL',async()=>{
 const handlers={},notifications=[],opened=[];let focused=0,job;
 const self={location:{origin:'https://club.example.test'},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>notifications.push(args)},clients:{matchAll:async()=>[{url:'https://club.example.test/admin/student?id=1',focus:async()=>assert.fail('Must not replace unsaved form')}],openWindow:async url=>{opened.push(url);return {focus:async()=>focused++};}}};
 vm.runInNewContext(source('pwa/admin-sw.js'),{self,URL});
 handlers.push({data:{json:()=>({title:'GLADIATOR BJJ',body:'Новый заказ',url:'https://evil.test/',tag:'bjj-order-ABC'})},waitUntil:p=>job=p});await job;
 assert.equal(notifications[0][1].icon,'/pwa/assets/admin-192.png');assert.equal(notifications[0][1].data.url,'/admin/shop?tab=requests');assert.ok(readFileSync(path.join(root,'public/pwa/assets/admin-192.png')).length>0);
 handlers.notificationclick({notification:{close(){},data:{url:'https://evil.test/'}},waitUntil:p=>job=p});await job;assert.deepEqual(opened,['https://club.example.test/admin/shop?tab=requests']);assert.equal(focused,1);
});
