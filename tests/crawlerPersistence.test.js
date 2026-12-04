const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const file = require.resolve('../src/services/crawlerService');
const realRequire = createRequire(file);
const url = id => `https://ybox.vn/hoc-bong/${id}`;
const timeout = () => Object.assign(new Error('fixture timeout'), { name: 'TimeoutError' });

function fixture({ ids = ['a', 'b'], existing = [], gotoError, selectorError, checkpointError, failNewPage } = {}) {
  const rows = [], calls = [], progress = [], handlers = {};
  let current = 'about:blank', closed = 0, pagesCreated = 0;
  const page = {
    setRequestInterception: async value => assert.equal(value, true),
    on: (event, fn) => { handlers[event] = fn; },
    url: () => current,
    async goto(target) {
      calls.push(target);
      if (target === url('b')) assert.ok(rows.some(row => row[1] === url('a')), 'a saved before navigating to b');
      current = target;
      if (gotoError) await gotoError(target, calls, pagesCreated);
      return { status: () => 200 };
    },
    async waitForSelector() { if (selectorError) await selectorError(current); },
    evaluate: async () => '<div id="post-content">Real article body</div>',
  };
  const pool = { async query(sql, args) {
    if (sql.includes('INSERT INTO scholarship_crawl_logs')) return { rows: [{ id: 77 }] };
    if (sql.startsWith('SELECT source_url')) return { rows: existing.map(id => ({source_url:url(id)})) };
    if (sql.includes('INSERT INTO scholarships')) { rows.push(args); return { rowCount: 1 }; }
    if (sql.includes('SET found_count')) {
      progress.push([...args]);
      if (checkpointError && rows.length) throw new Error('checkpoint unavailable');
    }
    return { rows: [] };
  } };
  const mocks = {
    dotenv: { config() {} },
    puppeteer: { launch: async () => ({ newPage: async () => { pagesCreated++; if(failNewPage && pagesCreated>1) throw new Error("Browser disconnected"); return {...page, close: async () => {}}; }, close: async () => { closed++; } }) },
    '../config/db': pool,
    './yboxListCrawler': { collectYboxItems: async () => ({items:ids.map(id => ({title:id,detailUrl:url(id)}))}) },
  };
  const context = { module:{exports:{}}, require: name => mocks[name] || realRequire(name),
    process:{env:{}}, console:{log(){},warn(){},error(){}}, URL,
    setTimeout: fn => { fn(); } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const run = () => context.module.exports.crawlScholarships({
    key:'ybox-all',sourceName:'YBOX',sourceUrl:'https://ybox.vn/list',baseUrl:'https://ybox.vn',
    initialWait:0,steps:[],selectors:{item:'.post',link:'a',detailContent:'#post-content'},
  });
  return {run,rows,calls,progress,handlers,closed:()=>closed,pagesCreated:()=>pagesCreated};
}

test('save each article before the next navigation; skip existing URLs and checkpoint progress', async () => {
  const f = fixture({ids:['old','a','b'],existing:['old']});
  const r = await f.run();
  assert.equal(r.saved,2); assert.equal(r.skipped,1); assert.equal(r.status,'completed');
  assert.equal(f.calls.includes(url('old')),false); assert.equal(f.closed(),1);
  assert.ok(f.progress.some(p=>p[1]===1)); assert.equal(f.rows[0][7].includes('Real article body'),true);
  for (const type of ['image','media','font','script','xhr','document']) {
    let action;
    f.handlers.request({resourceType:()=>type,abort:async()=>{action='abort';},continue:async()=>{action='continue';}});
    assert.equal(action,['image','media','font'].includes(type)?'abort':'continue');
  }
});

test('completed article is salvaged after navigation timeout without a second navigation',async()=>{
  const f=fixture({ids:['a'],gotoError:async target=>{if(target===url('a'))throw timeout();}});
  assert.equal((await f.run()).saved,1);
  assert.equal(f.calls.filter(u=>u===url('a')).length,1);
});

test('missing content retries only once, saves no empty row, and continues to the next article',async()=>{
  const f=fixture({ids:['broken','a'],selectorError:async target=>{if(target===url('broken'))throw timeout();}});
  const r=await f.run();
  assert.equal(r.saved,1); assert.equal(r.failed,1); assert.equal(r.status,'completed_with_errors');
  assert.equal(f.calls.filter(u=>u===url('broken')).length,2);
  assert.equal(f.rows.length,1); assert.equal(f.rows[0][1],url('a'));
});

test('already committed articles survive a later run failure and the browser is closed',async()=>{
  const f=fixture({checkpointError:true});
  const r=await f.run();
  assert.equal(r.status,'failed'); assert.equal(r.saved,1); assert.equal(f.rows.length,1);
  assert.equal(f.calls.includes(url('b')),false); assert.equal(f.closed(),1);
});

test('a transient selector timeout can recover on the single retry',async()=>{
  let attempts=0;
  const f=fixture({ids:['a'],selectorError:async()=>{if(++attempts===1)throw timeout();}});
  const r=await f.run();
  assert.equal(r.saved,1); assert.equal(r.failed,0); assert.equal(attempts,2);
});

test('non-timeout failures are skipped without retries',async()=>{
  const f=fixture({ids:['broken','a'],gotoError:async target=>{
    if(target===url('broken'))throw new Error('net::ERR_CONNECTION_RESET');
  }});
  const r=await f.run();
  assert.equal(r.saved,1); assert.equal(r.failed,1);
  assert.equal(f.calls.filter(u=>u===url('broken')).length,1);
});

test('detached frame retries on a new tab and does not poison subsequent articles',async()=>{
  const f=fixture({gotoError:async(target,calls,pageNumber)=>{
    if(target===url('a')&&pageNumber===1)throw new Error('Navigating frame was detached');
  }});
  const r=await f.run();assert.equal(r.saved,2);assert.equal(r.failed,0);assert.equal(f.pagesCreated(),2);
});
test('two broken frames skip one article; a new tab is used for the next article',async()=>{
  const f=fixture({ids:['broken','a'],gotoError:async target=>{
    if(target===url('broken'))throw new Error("Attempted to use detached Frame 'fixture'");
  }});
  const r=await f.run();assert.equal(r.failed,1);assert.equal(r.saved,1);assert.equal(f.pagesCreated(),3);
});
test('failed browser recovery stops the source while keeping previous saves',async()=>{
  const f=fixture({failNewPage:true,gotoError:async target=>{
    if(target===url('b'))throw new Error('Target closed');
  }});
  const r=await f.run();assert.equal(r.status,'failed');assert.equal(r.saved,1);assert.equal(f.closed(),1);
});
