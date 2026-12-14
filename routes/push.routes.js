import {Router} from 'express';
import {rateLimit} from 'express-rate-limit';
import {asyncHandler} from '../lib/http.js';
import requireCsrf from '../middleware/require-csrf.js';
import {pushConfig,validPushEndpoint,validPushSubscription,sendPush,testPayload} from '../services/push.service.js';

export default function createPushRouter({db,requireAuth,validateOrigin}){
 const r=Router();
 r.use(requireAuth,(req,res,next)=>req.user.role==='OWNER'?next():res.status(403).json({success:false,message:'Уведомления магазина доступны владельцу.'}));
 const fail=(res,status,message)=>res.status(status).json({success:false,message});
 const json=(req,res,next)=>req.is('application/json')&&req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?next():fail(res,415,'Ожидаются данные JSON.');
 const limit=rateLimit({windowMs:60000,limit:30,standardHeaders:'draft-7',legacyHeaders:false,keyGenerator:req=>String(req.user.id),message:{success:false,message:'Слишком много запросов. Повторите через минуту.'}});
 const testLimit=rateLimit({windowMs:60000,limit:3,standardHeaders:'draft-7',legacyHeaders:false,keyGenerator:req=>String(req.user.id),message:{success:false,message:'Повторите тест через минуту.'}});
 const mutations=[validateOrigin,requireCsrf,json,limit];
 const endpointOf=(req,res)=>{const endpoint=req.body.endpoint;if(!validPushEndpoint(endpoint)){fail(res,422,'Некорректный адрес подписки.');return null;}return endpoint;};
 r.get('/status',asyncHandler(async(req,res)=>{
  const config=pushConfig();res.json({configured:!!config,publicKey:config?.publicKey||null,subscriptions:await db.pushSubscription.count({where:{adminId:req.user.id}})});
 }));
 r.post('/check',...mutations,asyncHandler(async(req,res)=>{
  const endpoint=endpointOf(req,res);if(!endpoint)return;
  const s=await db.pushSubscription.findUnique({where:{endpoint},select:{adminId:true}});
  res.json({subscribed:s?.adminId===req.user.id});
 }));
 r.post('/subscribe',...mutations,asyncHandler(async(req,res)=>{
  if(!pushConfig())return fail(res,503,'Web Push ещё не настроен на сервере.');
  if(!validPushSubscription(req.body))return fail(res,422,'Некорректная подписка или неподдерживаемый сервис уведомлений.');
  const {endpoint,keys}=req.body,adminId=req.user.id;
  await db.$transaction(async tx=>{
   const previous=await tx.pushSubscription.findUnique({where:{endpoint}});
   const count=await tx.pushSubscription.count({where:{adminId}});
   if(count>=30&&previous?.adminId!==adminId){const error=new Error('Достигнут лимит устройств. Отключите ненужные подписки.');error.status=409;throw error;}
   if(previous&&(previous.adminId!==adminId||previous.p256dh!==keys.p256dh||previous.auth!==keys.auth))await tx.pushDelivery.deleteMany({where:{subscriptionId:previous.id}});
   await tx.pushSubscription.upsert({where:{endpoint},create:{adminId,endpoint,p256dh:keys.p256dh,auth:keys.auth},update:{adminId,p256dh:keys.p256dh,auth:keys.auth}});
  });
  res.status(201).json({success:true});
 }));
 r.delete('/subscribe',...mutations,asyncHandler(async(req,res)=>{
  const endpoint=endpointOf(req,res);if(!endpoint)return;
  await db.pushSubscription.deleteMany({where:{endpoint,adminId:req.user.id}});res.json({success:true});
 }));
 r.post('/test',...mutations,testLimit,asyncHandler(async(req,res)=>{
  const config=pushConfig();if(!config)return fail(res,503,'Добавьте VAPID-ключи в .env сервера.');
  const endpoint=endpointOf(req,res);if(!endpoint)return;
  const s=await db.pushSubscription.findFirst({where:{endpoint,adminId:req.user.id,admin:{is:{isActive:true,role:'OWNER'}}}});
  if(!s)return fail(res,409,'Подключите уведомления на этом устройстве.');
  const result=await sendPush(db,s,testPayload(),{config});
  if(result.status!=='sent')return fail(res,409,'Не удалось доставить тест. Проверьте подписку и настройки устройства.');
  res.json({success:true,sent:1});
 }));
 return r;
}
