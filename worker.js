const PAGES = [
  'https://zoloto-md.ru/bullion-coins/i-rossiya-i-sssr',
  'https://zoloto-md.ru/bullion-coins/i-rossiya-i-sssr?page=2'
];
const HEADERS = {'content-type':'application/json; charset=utf-8','cache-control':'no-store'};
const clean = s => (s || '').toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/[^\p{L}\p{N}.]+/gu,' ').trim();
const num = s => { const m=(s||'').replace(/[\s\u00a0]/g,'').replace(',','.').match(/\d+(?:\.\d+)?/); return m?Number(m[0]):null; };

function parseProducts(markdown) {
  let text=markdown; const start=text.indexOf('# Монеты Россия и СССР'); if(start>=0) text=text.slice(start);
  const stop=text.indexOf('Показывать на странице'); if(stop>=0) text=text.slice(0,stop);
  const links=[...text.matchAll(/【\d+†([^】]+)】|\[([^\]]+)\]\(https?:\/\/[^)]+\)/gu)];
  const products=[];
  for(let i=0;i<links.length;i++){
    const hit=links[i], chunk=text.slice(hit.index+hit[0].length,links[i+1]?.index??text.length);
    const saleText=(chunk.match(/Стандартная\s+цена[\s\S]{0,160}?([\d\s\u00a0]+)\s*Руб\.?/iu)||[])[1];
    if(!saleText) continue;
    const buyChunk=(chunk.match(/Цена\s+выкупа([\s\S]{0,160})/iu)||[])[1]||'';
    const buyText=(buyChunk.match(/([\d\s\u00a0]+)\s*Руб\.?/iu)||[])[1];
    const title=(hit[1]||hit[2]||'').replace(/\s+/g,' ').trim();
    const weightMatch=title.match(/(\d+(?:[.,]\d+)?)\s*г(?:\s|$)/iu);
    const yearMatch=title.match(/(20\d{2})(?:\s*[-–]\s*(20\d{2}))?/u);
    const sale=num(saleText), buyback=num(buyText);
    if(!title||!Number.isFinite(sale)||sale<=0) continue;
    if(!clean(title).includes('георгий победоносец')) continue;
    products.push({title,sale,buyback:Number.isFinite(buyback)?buyback:null,
      metal:/серебр/i.test(title)?'silver':/золот/i.test(title)?'gold':null,
      weight:weightMatch?num(weightMatch[1]):null,year:yearMatch?yearMatch[0]:''});
  }
  return products;
}
async function getPage(url){
  const reader='https://r.jina.ai/http://'+url.replace(/^https?:\/\//,'');
  const r=await fetch(reader,{headers:{Accept:'text/plain','User-Agent':'Mozilla/5.0 (compatible; CoinCatalogUpdater/1.0)'},signal:AbortSignal.timeout(45000)});
  if(!r.ok) throw new Error(`Источник вернул HTTP ${r.status}`);
  const body=await r.text();
  if(body.length<1000||!/Стандартная\s+цена/i.test(body)||!/Цена\s+выкупа/i.test(body)) throw new Error('Формат страницы изменился или каталог неполный');
  return body;
}
async function update(env) {
  const pages = [];

  for (let i = 0; i < PAGES.length; i++) {
    if (i > 0) {
      await new Promise(resolve => setTimeout(resolve, 3000));
    }

    pages.push(await getPage(PAGES[i]));
  }

  const unique = new Map();

  for (const p of pages.flatMap(parseProducts)) {
    const k = `${clean(p.title)}|${p.sale}|${p.buyback ?? ''}`;
    unique.set(k, p);
  }

  const products = [...unique.values()];

  if (products.length < 5) {
    throw new Error(
      `Получено слишком мало подходящих товаров: ${products.length}`
    );
  }

  const updatedAt = new Date().toISOString();
  const data = {
    ok: true,
    source: PAGES,
    updatedAt,
    products
  };

  await env.DB.prepare(
    'INSERT INTO snapshots (updated_at, payload) VALUES (?, ?)'
  ).bind(updatedAt, JSON.stringify(data)).run();

  return data;
}
}
async function latest(env){
  const row=await env.DB.prepare('SELECT payload FROM snapshots ORDER BY id DESC LIMIT 1').first();
  return row?JSON.parse(row.payload):null;
}
export default {
 async fetch(request,env){
  const url=new URL(request.url);
  if(url.pathname==='/api/prices'){
   try{const data=await latest(env); if(!data)return Response.json({ok:false,error:'Первое обновление ещё не выполнено',products:[]},{status:503,headers:HEADERS}); return Response.json(data,{headers:HEADERS});}
   catch(e){return Response.json({ok:false,error:e.message,products:[]},{status:500,headers:HEADERS});}
  }
  if(url.pathname==='/api/update'){
   if(request.method!=='POST'&&request.method!=='GET')return Response.json({ok:false,error:'Method not allowed'},{status:405,headers:HEADERS});
   try{const data=await update(env);return Response.json({ok:true,updatedAt:data.updatedAt,products:data.products.length},{headers:HEADERS});}
   catch(e){console.error(e);return Response.json({ok:false,error:e.message},{status:502,headers:HEADERS});}
  }
  return env.ASSETS.fetch(request);
 },
 async scheduled(controller,env,ctx){ctx.waitUntil(update(env));}
};
