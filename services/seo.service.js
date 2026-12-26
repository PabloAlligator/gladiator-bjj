import {teamRole} from './people.service.js';

export const SEO_ORIGIN = 'https://gladiator-abakan.ru';
// Галерея пока является заглушкой, юридические и служебные страницы не продвигаем.
export const INDEX_PAGES = ['/', '/about', '/training', '/team', '/competitions', '/news', '/shop', '/contacts'];
const detailPattern = /^\/(news|competitions|people|shop)\/([a-z0-9-]+)$/;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const unescape = value => value.replace(/&(amp|lt|gt|quot|#39);/g, (_, key) => ({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"}[key]));
export const seoEnabled = config => config.seoIndexable === true && config.production === true && config.origin === SEO_ORIGIN;
export const indexablePath = pathname => INDEX_PAGES.includes(pathname) || detailPattern.test(pathname);

export function robotsText(config) {
 return seoEnabled(config)
  ? 'User-agent: *\nDisallow: /admin\nDisallow: /admin-pages\nDisallow: /api/\nDisallow: /health\nDisallow: /pwa/\nSitemap: '+SEO_ORIGIN+'/sitemap.xml\n'
  : 'User-agent: *\nDisallow: /\n';
}

export async function renderSitemap(db) {
 const where = {status:'published', publishedPayload:{not:null}, slug:{not:null}};
 const select = {slug:true, publishedOn:true};
 const [news, competitions, people, products] = await Promise.all([
  db.news.findMany({where,select}),
  db.competition.findMany({where,select}),
  db.person.findMany({where,select:{...select,publishedPayload:true}}),
  db.shopProduct.findMany({where:{published:true},select:{slug:true,updatedAt:true}})
 ]);
 const entries = new Map(INDEX_PAGES.map(path => [path,null]));
 const add = (section, row, lastmod) => {
  const path = '/'+section+'/'+row.slug;
  if (typeof row.slug === 'string' && detailPattern.test(path)) entries.set(path,lastmod);
 };
 for (const row of news) add('news',row,row.publishedOn);
 for (const row of competitions) add('competitions',row,row.publishedOn);
 for (const row of people) if (teamRole(JSON.parse(row.publishedPayload))) add('people',row,row.publishedOn);
 for (const row of products) add('shop',row,row.updatedAt);
 const urls = [...entries].map(([path,date]) => {
  const timestamp = date && new Date(date);
  return '  <url><loc>'+escape(SEO_ORIGIN+path)+'</loc>'+(timestamp && Number.isFinite(timestamp.getTime())?'<lastmod>'+timestamp.toISOString()+'</lastmod>':'')+'</url>';
 });
 return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+urls.join('\n')+'\n</urlset>\n';
}

const jsonLd = data => JSON.stringify(data).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026');
const readAttribute = (tag,name) => tag?.match(new RegExp('\\b'+name+'=["\']([^"\']*)["\']','i'))?.[1] || '';
const tags = (head,type) => [...head.matchAll(new RegExp('<'+type+'\\b[^>]*>','gi'))].map(m=>m[0]);

export function renderSeoHead(html, {config, pathname, status=200, image}) {
 const enabled = seoEnabled(config) && status===200 && indexablePath(pathname);
 const robots = enabled ? 'index, follow' : 'noindex, nofollow';
 return html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, head => {
  const descriptionTag = tags(head,'meta').find(tag=>readAttribute(tag,'name').toLowerCase()==='description');
  const description = unescape(readAttribute(descriptionTag,'content')).replace(/\s+/g,' ').trim().slice(0,200);
  const title = unescape(head.match(/<title>([^<]*)<\/title>/i)?.[1] || 'GLADIATOR BJJ');
  head = head.replace(/<meta\b[^>]*>/gi, tag => /^(robots|description|og:.*|twitter:.*)$/i.test(readAttribute(tag,'name')||readAttribute(tag,'property'))?'':tag)
   .replace(/<link\b[^>]*>/gi,tag=>readAttribute(tag,'rel').toLowerCase()==='canonical'?'':tag);
  let extra = '<meta name="robots" content="'+robots+'">';
  if (description) extra += '\n<meta name="description" content="'+escape(description)+'">';
  if (enabled) {
   const url=SEO_ORIGIN+pathname;
   let shareImage = SEO_ORIGIN+'/site/img/logo/gladiator.webp';
   // Используем только локальные публичные фотографии, не внешние ссылки.
   if (typeof image==='string' && /^\/(?:media|site)\/[a-zA-Z0-9/_\-.]+\.(?:png|webp|jpe?g)$/i.test(image) && !image.includes('..')) shareImage=SEO_ORIGIN+image;
   extra += '\n<link rel="canonical" href="'+escape(url)+'">';
   for (const [key,value] of Object.entries({'og:type':pathname.startsWith('/news/')?'article':'website','og:locale':'ru_RU','og:site_name':'GLADIATOR BJJ','og:title':title,'og:description':description,'og:url':url,'og:image':shareImage})) {
    if(value) extra+='\n<meta property="'+key+'" content="'+escape(value)+'">';
   }
   for (const [key,value] of Object.entries({'twitter:card':'summary','twitter:title':title,'twitter:description':description,'twitter:image':shareImage})) {
    if(value) extra+='\n<meta name="'+key+'" content="'+escape(value)+'">';
   }
   if(pathname==='/'){
    for(const name of ['google-site-verification','yandex-verification','msvalidate.01']){
     if(config.seoVerification?.[name]&&!tags(head,'meta').some(tag=>readAttribute(tag,'name')===name)) extra+='\n<meta name="'+name+'" content="'+escape(config.seoVerification[name])+'">';
    }
    const graph={'@context':'https://schema.org','@graph':[
     {'@type':'SportsOrganization','@id':SEO_ORIGIN+'/#club',name:'Клуб джиу-джитсу «Гладиатор»',alternateName:'GLADIATOR BJJ',url:SEO_ORIGIN+'/',logo:SEO_ORIGIN+'/site/img/logo/gladiator.webp',telephone:'+79130599000',areaServed:{'@type':'AdministrativeArea',name:'Республика Хакасия'}},
     {'@type':'WebSite','@id':SEO_ORIGIN+'/#website',url:SEO_ORIGIN+'/',name:'GLADIATOR BJJ',inLanguage:'ru',publisher:{'@id':SEO_ORIGIN+'/#club'}}
    ]};
    extra+='\n<script type="application/ld+json">'+jsonLd(graph)+'</script>';
   }
  }
  return head.replace(/<\/head>/i,()=>extra+'\n</head>');
 });
}
