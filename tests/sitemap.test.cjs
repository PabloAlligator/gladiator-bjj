const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {PrismaClient}=require('@prisma/client');
const {JSDOM}=require('jsdom');
const ROOT=path.resolve(__dirname,'..');
const ORIGIN='https://gladiator-abakan.ru';

const parse=html=>new JSDOM(html).window;
const links=xml=>[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]);

test('Статический снимок карты соответствует индексируемым основным страницам',async()=>{
 const {INDEX_PAGES}=await import('../services/seo.service.js');
 const xml=await fs.readFile(path.join(ROOT,'config/sitemap.xml'),'utf8');
 assert.deepEqual(new Set(links(xml)),new Set(INDEX_PAGES.map(p=>ORIGIN+p)));
});

test('SEO: реальные HTTP-страницы, опубликованные карточки, canonical, sitemap и закрытие служебных URL',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'bjj-seo-'));
 const url='file:'+path.join(dir,'seo.db').replaceAll('\\','/');
 let db,server;
 t.after(async()=>{if(server)await new Promise(r=>server.close(r));if(db)await db.$disconnect();await fs.rm(dir,{recursive:true,force:true});});
 execFileSync(process.execPath,[path.join(ROOT,'node_modules/prisma/build/index.js'),'migrate','deploy'],{cwd:ROOT,env:{...process.env,DATABASE_URL:url,RUST_LOG:'info'},stdio:'pipe'});
 db=new PrismaClient({datasources:{db:{url}}});
 const publishedOn=new Date('2026-11-10T00:00:00Z');
 const news={title:'Открытая новость <script>',category:'Клуб',publishedAt:'2026-11-10',lead:'Анонс & описание',text:'Текст новости',gallery:[],cover:''};
 const competition={title:'Турнир клуба',startDate:'2026-11-20',endDate:'2026-11-21',location:'Абакан',description:'Соревнования клуба',lead:'Анонс турнира',eventStatus:'upcoming',disciplines:['Джиу-джитсу'],program:[],documents:[],photos:[],participants:[]};
 const person={name:'Тренер клуба',isCoach:true,isAthlete:false,primaryRole:'coach',summary:'Биография тренера',gallery:[],coachAwards:[],timeline:[]};
 const row=await db.news.create({data:{title:'PRIVATE_DRAFT',slug:'public-news',status:'published',payload:'{}',publishedPayload:JSON.stringify(news),publishedOn}});
 await db.news.create({data:{title:'PRIVATE_DRAFT',slug:'private-news',status:'draft',payload:'{}',publishedPayload:JSON.stringify(news)}});
 await db.competition.create({data:{title:'PRIVATE_DRAFT',slug:'public-event',status:'published',payload:'{}',publishedPayload:JSON.stringify(competition),publishedOn}});
 await db.person.create({data:{name:'PRIVATE_DRAFT',slug:'public-person',status:'published',payload:'{}',publishedPayload:JSON.stringify(person),publishedOn}});
 await db.person.create({data:{name:'PRIVATE_DRAFT',slug:'no-role',status:'published',payload:'{}',publishedPayload:JSON.stringify({...person,isCoach:false}),publishedOn}});
 const product={slug:'kimono',title:'Кимоно',category:'Экипировка',description:'Кимоно для тренировок',variants:JSON.stringify([{code:'a1',label:'A1',price:10000,available:true}]),published:true};
 await db.shopProduct.create({data:product});
 await db.shopProduct.create({data:{...product,slug:'private-product',published:false}});
 const {createApp}=await import('../lib/app.js');
 const {INDEX_PAGES}=await import('../services/seo.service.js');
 const config={ROOT,production:true,origin:ORIGIN,origins:[ORIGIN],seoIndexable:true,seoVerification:{'yandex-verification':'test-verification'}};
 server=await new Promise(resolve=>{const s=createApp(db,config).listen(0,'127.0.0.1',()=>resolve(s));});
 const base='http://127.0.0.1:'+server.address().port;
 const get=(route,options={})=>fetch(base+route,{redirect:'manual',...options});
 const expected=[...INDEX_PAGES,'/news/public-news','/competitions/public-event','/people/public-person','/shop/kimono'];
 await t.test('Каждый URL карты имеет 200, один canonical, title, description и совпадающий robots',async()=>{
  const sitemap=await get('/sitemap.xml');
  assert.equal(sitemap.status,200);assert.match(sitemap.headers.get('content-type'),/application\/xml/);
  const xml=await sitemap.text();
  assert.deepEqual(new Set(links(xml)),new Set(expected.map(p=>ORIGIN+p)));
  assert.equal(links(xml).length,expected.length);
  assert.match(xml,/2026-11-10T00:00:00.000Z/);
  for(const p of expected){
   const response=await get(p+'?utm_source=check');
   assert.equal(response.status,200,p);
   assert.equal(response.headers.get('x-robots-tag'),'index, follow',p);
   const html=await response.text();
   assert.ok(!html.includes('PRIVATE_DRAFT'),p);
   const w=parse(html),d=w.document;
   try{
    assert.equal(d.querySelectorAll('link[rel=canonical]').length,1,p);
    assert.equal(d.querySelector('link[rel=canonical]').href,ORIGIN+p,p);
    assert.equal(d.querySelector('meta[name=robots]').content,'index, follow',p);
    assert.equal(d.querySelectorAll('meta[name=description]').length,1,p);
    assert.ok(d.querySelector('meta[name=description]').content.length,p);
    assert.ok(d.title.length,p);
    assert.equal(d.querySelector('meta[property="og:url"]').content,ORIGIN+p,p);
    assert.equal(d.querySelector('meta[property="og:title"]').content,d.title,p);
    if(p==='/'){
     assert.equal(d.querySelector('meta[name="yandex-verification"]').content,'test-verification');
     const graph=JSON.parse(d.querySelector('script[type="application/ld+json"]').textContent)['@graph'];
     assert.ok(graph.some(g=>g['@type']==='SportsOrganization'));
    }
   }finally{w.close();}
  }
  assert.equal((await get('/sitemap.xml',{method:'HEAD'})).status,200);
  assert.equal((await get('/config/sitemap.xml')).status,404);
  assert.match(await(await get('/robots.txt')).text(),/^Sitemap: https:\/\/gladiator-abakan\.ru\/sitemap\.xml$/m);
 });
 await t.test('Редиректы дублей, 404, закрытые и пустые страницы',async()=>{
  for(const [alias,canonical] of [['/index.html','/'],['/public/about.html','/about'],['/Training/','/training'],['/news/public-news/','/news/public-news'],['/Competitions/public-event/','/competitions/public-event'],['/people/public-person/','/people/public-person'],['/shop/kimono/','/shop/kimono']]){
   const r=await get(alias+'?utm_source=test');assert.equal(r.status,301,alias);assert.equal(r.headers.get('location'),canonical+'?utm_source=test');
  }
  for(const [route,status] of [['/404',404],['/unknown',404],['/news/private-news',404],['/shop/private-product',404],['/people/no-role',404],['/history/detail.html',404],['/gallery',200],['/cart',200],['/privacy',200],['/shop-policy',200],['/shop-consent',200],['/admin/login',200],['/pwa/offline',200]]){
   const r=await get(route);assert.equal(r.status,status,route);
   assert.match(r.headers.get('x-robots-tag'),/noindex/i,route);
   const html=await r.text();assert.doesNotMatch(html,/<link[^>]+rel="canonical"/i,route);
  }
  assert.match((await get('/components/header.html')).headers.get('x-robots-tag'),/noindex/);
  assert.equal((await get('/api/admin/students')).status,401);
 });
 await t.test('Редактирование черновика не меняет карту, снятие публикации удаляет URL',async()=>{
  const before=await(await get('/sitemap.xml')).text();
  await db.news.update({where:{id:row.id},data:{payload:'{"title":"PRIVATE_DRAFT_2"}'}});
  assert.equal(await(await get('/sitemap.xml')).text(),before);
  await db.news.update({where:{id:row.id},data:{status:'draft',publishedPayload:null}});
  assert.ok(!links(await(await get('/sitemap.xml')).text()).includes(ORIGIN+'/news/public-news'));
  assert.equal((await get('/news/public-news')).status,404);
 });
 await t.test('SEO выключен, демо-домен или dev: запрет индексации не снимается',async()=>{
  for(const settings of [{seoIndexable:false},{seoIndexable:true,origin:'https://demo.example.test'},{seoIndexable:true,origin:ORIGIN,production:false}]){
   Object.assign(config,settings);
   assert.equal(await(await get('/robots.txt')).text(),'User-agent: *\nDisallow: /\n');
   assert.equal((await get('/sitemap.xml')).status,404);
   const r=await get('/about');assert.equal(r.status,200);assert.match(r.headers.get('x-robots-tag'),/noindex/);
   assert.doesNotMatch(await r.text(),/rel="canonical"/i);
  }
 });
});
