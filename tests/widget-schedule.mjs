// Run from the project directory with playwright-core available to Node and Chrome installed.
import {createRequire} from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const root=path.resolve(process.argv[2]||'.');
const browser=await chromium.launch({channel:'chrome',headless:true});
const errors=[];
try {
 const p=await browser.newPage({locale:'ru-RU',timezoneId:'Europe/Moscow',reducedMotion:'reduce',viewport:{width:622,height:570}});
 p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{
   const url=new URL(r.request().url());
   if(url.host==='widget.marketapp.local'){
     let file=path.join(root,'ui',path.basename(url.pathname));
     if(url.pathname==='/lottie_light.min.js'&&!fs.existsSync(file))return r.fulfill({contentType:'text/javascript',body:''});
     if(fs.existsSync(file))return r.fulfill({path:file});
   }
   return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>'});
 });
 await p.addInitScript(()=>{
   window.chrome ||= {};
   const host=window.chrome.webview=new EventTarget();
   window.sent=[];
   host.postMessage=data=>{
     if(typeof data==='string'){sent.push(data);return;}
     host.dispatchEvent(new MessageEvent('message',{data}));
   };
   window.now=Date.parse('2026-12-28T15:40:00Z');
   Date.now=()=>now;
   const start=now/1000;
   window.listing=(id,price,days=1)=>'<div class="tm-grid-item"><a class="tm-grid-item-link"></a><div data-cart-type="for_rent" data-nft-address="'+id.repeat(48)+'" data-nft-name="Sample #100" data-nft-image="https://i2.anton.market/thumb" data-price-per-day="'+price+'" data-price-per-day-nano="'+Math.round(price*1e9)+'" data-min-days="'+days+'" data-max-days="30"></div><div class="tm-grid-item-values"><span class="tm-grid-item-value">'+price+'</span><span class="tm-grid-item-value">'+(price*days).toFixed(2)+'</span></div></div>';
   window.market=listing('A',.15)+listing('B',.077,2)+listing('C',.151);
   window.data={D:18,E:25,F:27,G:29,H:31,I:38,J:42,K:51};
   const history=Object.entries(data).map(([id,t])=>'<tr class="table-row-thumbed"><td><a href="/nft/'+id.repeat(48)+'/?to=rent"></a></td><td><time timestamp="'+(start-86400+t)+'"></time></td><td></td><td>Дни: 1</td></tr>').join('');
   window.calls=[];
   window.fetch=async input=>{
     const url=new URL(input,location.origin);
     calls.push(url.href);
     if(url.pathname==='/rent/'){
       if(url.searchParams.get('tab')==='history')return Response.json({h:history,has_more:false});
       if(window.offline)throw Error('offline');
       return Response.json({h:market,has_more:false});
     }
     const id=url.pathname.split('/')[2][0];
     const price=id==='E'?'.151':id==='H'?'.077':'.075';
     const auto=id==='F'||!data[id]?'':'bi-recycle';
     const backdrop=id==='G'?'Black Hole':'Black';
     return new Response('<meta property="og:image" content="https://i2.anton.market/'+id+'"><div class="mp-nft-single-info"><h2><i data-copy="Winter Wreath #123456"></i></h2><span class="tm-section-header-status tm-status-unavail"></span><table><tfoot><tr><td><i class="'+auto+'"></i></td></tr></tfoot><tbody><tr><td><div class="icon-ton">'+price+'</div></td><td>'+(id==='H'?2:1)+' – 30</td></tr></tbody></table><div id="countdown"><time timestamp="'+(start+data[id])+'"></time></div></div><div class="attribute-item"><a href="?attrs=Backdrop~Black">'+backdrop+'</a></div>');
   };
 });
 await p.goto('https://widget.marketapp.local/index.html');
 await p.evaluate(fs.readFileSync(path.join(root,'source/feed.js'),'utf8'));
 const tick=async seconds=>{await p.evaluate(async sec=>{window.now+=sec*1000;await window.marketWidgetFeed.poll();await new Promise(r=>setTimeout(r,5))},seconds)};
 const check=(ok,message)=>{if(!ok)errors.push(message)};
 const timer=p.locator('.return-row time').first();
 await tick(0);
 for(let i=0;i<11;i++)await tick(1);
 const rows=p.locator('.return-row');
 const ids=await rows.evaluateAll(nodes=>nodes.map(a=>a.href.split('/')[4][0]).join(''));
 check(ids==='DIJK','Filter/order '+ids);
 check(await p.locator('.gift').count()===1,'Rounded minimum > 0.15 passed the cap');
 check(await p.locator('.gift .art .prices strong').count()===1 && !(await p.locator('body').innerText()).includes('Минимум'),'Image price only');
 check(await p.locator('.return-row:visible').count()===3,'Collapsed row count');
 check(await p.locator('.return-thumb').first().evaluate(n=>n.clientWidth>=100),'Small return artwork');
 for(let i=0;i<4;i++)await p.keyboard.press('Tab');
 check(await p.evaluate(()=>document.activeElement.id==='show-returns'),'Tab order');
 await p.keyboard.press('Enter');
 check(await p.locator('.return-row:visible').count()===4,'Expand');
 await p.keyboard.press('Tab');await p.keyboard.press('Enter');
 for(const width of [292,320,430,480,540,622,904,1024]){
   await p.setViewportSize({width,height:580});
   check(await p.evaluate(()=>{
     const bounds=sel=>document.querySelector(sel)?.getBoundingClientRect();
     const price=bounds('.gift .art .prices'),art=bounds('.gift .art');
     return price && price.top>=art.top && price.bottom<=art.bottom && price.right<=art.right && price.left>=art.left &&
       document.documentElement.scrollWidth===document.documentElement.clientWidth;
   }),'Price overlay bounds '+width);
 }
 check(await p.evaluate(()=>sent.includes('open https://marketapp.org/nft/'+'D'.repeat(48)+'/?to=rent')),'Gift keyboard activation');
 await p.evaluate(()=>{data.D=78});
 await tick(5);
 check(await rows.last().evaluate(a=>a.href.split('/')[4][0]==='D'),'Extension order');
 await p.evaluate(()=>{data.I=0});
 await tick(23);await p.waitForTimeout(1100);
 check(await timer.textContent()==='Проверяем…','Premature confirmation');
 await p.evaluate(()=>{market+=listing('I',.15)});
 await tick(1);
 check(await timer.textContent()==='Доступен','Missing confirmation');
 await p.evaluate(()=>{window.offline=true});
 await tick(1);
 check(await timer.textContent()!=='Доступен','Stale green status when offline');
 check(await p.locator('.market-heading').textContent()!=='Доступны сейчас','Stale heading');
 await p.evaluate(()=>{window.offline=false});
 await tick(3);
 check(await timer.textContent()==='Доступен','Recovery');
 await p.evaluate(()=>{market=listing('A',.15)});
 await tick(1);
 check(await p.locator('a[href*="'+('I'.repeat(48))+'"]').count()===0,'Re-rented item still marked available');
 await tick(200);
 check(await rows.count()===0,'Expired row not retired');
 await p.evaluate(()=>{
   const base=now/1000;
   const examples=[['L','Light Sword #101',.024,84.86],['R','Eternal Rose #102',.1,251.19],
     ['P','Lol Pop #103',.15,44.43],['T','Test Gift #1',.0837,null],['S','Sample Gift #2',.005,null],
     ['B','Plain Gift #3',.003,null],['X','Side Gift #4',.03,80]];
   const logs=examples.flatMap(([id,name,price,ref])=>Array.from({length:6},(_,i)=>{
     const key=(id+i).repeat(24);
     const value=ref?'<span class=&quot;icon-ton&quot;>'+ref+'</span>':'';
     const tooltip='<dl><dt>Backdrop</dt><dd><span>Black\n<span>1%</span>'+value+'</span></dd></dl>';
     return '<tr class="table-row-thumbed"><td><a href="/nft/'+key+'/"></a><time timestamp="'+(base-90000-i)+'"></time></td><td><span class="tm-value">'+name+'</span></td><td><span class="icon-ton">'+(id==='X'?.031:.1)+'</span></td><td>1</td><td><i data-bs-title="'+tooltip+'"></i></td></tr>';
   })).join('');
   window.fetch=async input=>{
     const url=new URL(input,location.origin);
     return Response.json({h:url.searchParams.get('tab')==='history'?logs:market,has_more:false});
   };
   window.market=examples.map(([id,name,price])=>listing(id,price).replace('Sample #100',name)).join('');
   window.mockReturns=()=>chrome.webview.postMessage({type:'returns',list:examples.slice(0,3).map(([id,name,price])=>({
     id:id.toLowerCase().repeat(48),name,price,image:'https://i2.anton.market/thumb',end:now+120000
   }))});
 });
 await tick(61);await tick(1);
 await p.evaluate(()=>mockReturns());
 check((await p.locator('.gift .price-amount').allTextContents()).join(',')==='0.02,0.10,0.15,0.08,0.01,<0.01,0.03','Rounded daily display');
 check((await p.locator('.return-price span').allTextContents()).join(',')==='0.02,0.10,0.15','Rounded upcoming display');
 check((await p.locator('.gift strong').first().getAttribute('title'))==='0.024 TON','Exact price tooltip');
 check(await p.locator('.gift[data-deal="hot"]').count()===1 && await p.locator('.return-row[data-deal="hot"]').count()===1,'Deal recognition or median guard');
 check(await p.locator('.gift[data-deal="high"] .name').allTextContents().then(x=>x.join(',')==='Lol Pop #103'),'High price detection');
 if(await p.locator('#deals-only').count()){
   await p.locator('#deals-only').click();
   check(await p.locator('.gift:visible').count()===1 && await p.locator('.return-row:visible').count()===1,'Filter both sections');
   await p.evaluate(()=>{window.market=listing('L',.12).replace('Sample #100','Light Sword #101')});
   await tick(1);
   check(await p.locator('.gift:visible').count()===0 && await p.locator('#empty').isVisible(),'Price increase clears deal');
   await p.locator('#deals-only').click();
   check(await p.locator('.gift:visible').count()===1,'Restore unfiltered listings');
 }else errors.push('No deals filter');
 for(const width of [292,320,430,480,520,622,930]){
   await p.setViewportSize({width,height:580});
   check(await p.evaluate(()=>document.documentElement.scrollWidth===document.documentElement.clientWidth),'Overflow '+width);
 }
 assert.deepEqual(errors,[]);
 console.log('PASS price, backdrop, auto-relisting, countdown, extension, expiry, delay, confirmation, network, keyboard, layout, rounding, deals');
}finally{await browser.close()}
