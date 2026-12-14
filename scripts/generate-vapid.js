import {createECDH} from 'node:crypto';
import {pushConfig} from '../services/push.service.js';
const subject=process.argv[2];
if(!subject){console.error('Укажите реальный контакт: npm run push:keys -- mailto:адрес');process.exitCode=1;}
else{
 const key=createECDH('prime256v1');key.generateKeys();
 const publicKey=key.getPublicKey().toString('base64url'),privateKey=Buffer.from(key.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url');
 const env={VAPID_SUBJECT:subject,VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey};
 if(!pushConfig(env)){console.error('Некорректный контакт VAPID. Используйте mailto: с действующим адресом или HTTPS-URL.');process.exitCode=1;}
 else for(const [name,value] of Object.entries(env))console.log(`${name}=${value}`);
}
