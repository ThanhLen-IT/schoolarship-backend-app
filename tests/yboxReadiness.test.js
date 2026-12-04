const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),cheerio=require('cheerio');
const {waitForYboxList}=require('../src/services/yboxPageReadiness');
const config=require('../src/config/crawlerConfig').find(c=>c.key==='ybox-exchange');
function page(html){
 const $=cheerio.load(html);
 const wrap=el=>!el?null:({textContent:$(el).text(),matches:sel=>$(el).is(sel),getAttribute:key=>$(el).attr(key),querySelector:sel=>wrap($(el).find(sel)[0])});
 let disposed=false;
 return {url:()=>config.sourceUrl+'?secret=never-log',title:async()=> 'Trang nguồn\nYBOX',
  async waitForFunction(fn,options,args){
   const document={querySelector:sel=>wrap($(sel)[0]),querySelectorAll:sel=>$(sel).toArray().map(wrap)};
   const ready=vm.runInNewContext(`(${fn.toString()})(args)`,{document,args});
   if(!ready)throw Object.assign(new Error('fixture timeout'),{name:'TimeoutError'});
   return {dispose:async()=>{disposed=true;}};
  },disposed:()=>disposed};
}
test('exchange list can be ready without the optional tmp-check scroll marker',async()=>{
 const p=page('<div class="col-md-9"><div class="post--article"><h2 class="post-title"><a href="/hoc-bong/real">Real</a></h2></div></div>');
 await waitForYboxList(p,config);assert.equal(p.disposed(),true);
});
test('only explicit zero-result count confirms an empty list',async()=>{
 const p=page('<div class="col-md-9"><h6 class="panel-title"><a class="text-primary">0</a></h6></div>');
 await waitForYboxList(p,config);assert.equal(p.disposed(),true);
});
test('marker alone, loading skeletons and unexpected markup fail with useful bounded diagnostics',async()=>{
 for(const html of ['<div id="tmp-check"></div>','<div class="col-md-9"><div class="post--article loading-articles"><h2 class="post-title"><a href="/fake">Loading</a></h2></div></div>','<h1>Access denied</h1>']){
  await assert.rejects(waitForYboxList(page(html),config,{httpStatus:403}),error=>{
   assert.match(error.message,/HTTP=403/);assert.match(error.message,/title=Trang nguồn YBOX/);assert.doesNotMatch(error.message,/secret=never-log/);return true;
  });
 }
});
