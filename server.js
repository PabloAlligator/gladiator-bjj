import 'dotenv/config';
import prisma from './lib/prisma.js';
import {readConfig} from './config/env.js';
import {createApp} from './lib/app.js';
import {startPushWorker} from './services/push.service.js';
async function main(){
 const config=readConfig();await prisma.$connect();await prisma.admin.count();await prisma.adminSession.count();
 const app=createApp(prisma,config);
 const server=app.listen(config.port,config.host,()=>console.log(`GLADIATOR BJJ: ${config.origin}\nАдминка: ${config.origin}/admin`));
 const stopWorker=startPushWorker(prisma);
 const stop=()=>server.close(async()=>{await stopWorker();await prisma.$disconnect();process.exit(0);});
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
main().catch(error=>{console.error('Запуск остановлен:',error.message);process.exitCode=1;});
