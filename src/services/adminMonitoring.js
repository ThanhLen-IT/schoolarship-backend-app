const os = require('node:os');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const axios = require('axios');
const { p95, LATENCY_BOUNDS_MS } = require('./requestMetrics');

function createResourceSampler() {
  let previous, cached, sampledAt = 0;
  return async () => {
    if (cached && Date.now() - sampledAt < 5000) return cached;
    const cpu = os.cpus().reduce((sum, core) => {
      sum.idle += core.times.idle;
      sum.total += Object.values(core.times).reduce((a,b) => a+b,0);
      return sum;
    }, { idle: 0, total: 0 });
    const cpuPercent = previous && cpu.total > previous.total
      ? Math.max(0,Math.min(100,100*(1-(cpu.idle-previous.idle)/(cpu.total-previous.total)))) : null;
    previous = cpu;
    let disk = null;
    try {
      const stats = await fs.statfs(process.env.MONITORING_DISK_PATH || '/');
      const total = stats.blocks * stats.bsize, available = stats.bavail * stats.bsize;
      disk = { total, available, usedPercent: total ? 100*(total-available)/total : 0 };
    } catch { /* Some operating systems do not expose disk usage. */ }
    const total = os.totalmem();
    let free = os.freemem();
    try {
      const text = await fs.readFile('/proc/meminfo','utf8');
      const available = /^MemAvailable:\s+(\d+) kB/m.exec(text);
      if(available) free = Number(available[1])*1024;
    } catch { /* Fall back to the portable OS value. */ }
    cached = { cpuPercent, cpuCount: os.cpus().length, memory: { total, free, usedPercent: 100*(total-free)/total },
      disk, process: { rss: process.memoryUsage().rss, heapUsed: process.memoryUsage().heapUsed }, uptimeSeconds: os.uptime() };
    sampledAt = Date.now();
    return cached;
  };
}

function aggregate(buckets, from, to) {
  const grouped = new Map();
  const empty = hour => ({ hour, requests:0, clientErrors:0, serverErrors:0, maxDuration:0, latency:Array(LATENCY_BOUNDS_MS.length+1).fill(0) });
  for (const bucket of buckets) {
    if (bucket.hour < from || bucket.hour > to) continue;
    const row = grouped.get(bucket.hour) || empty(bucket.hour);
    for (const key of ['requests','clientErrors','serverErrors']) row[key] += bucket[key];
    row.maxDuration = Math.max(row.maxDuration,bucket.maxDuration);
    bucket.latency.forEach((value,index) => { row.latency[index] += value; });
    grouped.set(bucket.hour,row);
  }
  const total = empty(from), series = [];
  for (let hour=from; hour<=to; hour++) {
    const row=grouped.get(hour)||empty(hour);
    for (const key of ['requests','clientErrors','serverErrors']) total[key]+=row[key];
    total.maxDuration=Math.max(total.maxDuration,row.maxDuration);
    row.latency.forEach((value,index)=>{total.latency[index]+=value;});
    series.push({from:new Date(hour*3600000).toISOString(),requests:row.requests,clientErrors:row.clientErrors,serverErrors:row.serverErrors,p95Ms:p95(row)});
  }
  return { summary:{requests:total.requests,clientErrors:total.clientErrors,serverErrors:total.serverErrors,p95Ms:p95(total)},series };
}

function createAdminMonitoring({ db, metrics, now=Date.now, resources=createResourceSampler(), send=payload=>axios.post(process.env.MONITORING_ALERT_WEBHOOK_URL,payload,{timeout:5000,maxRedirects:0}) }) {
  const instanceId=randomUUID(), sent=new Map();
  let flushing, delivery = { state:'idle', at:null };
  const webhookConfigured = () => { try { return new URL(process.env.MONITORING_ALERT_WEBHOOK_URL).protocol === 'https:' } catch { return false } };
  function flush() {
    if (flushing) return flushing;
    flushing=(async()=>{
      const buckets=metrics.exportBuckets();
      if(buckets.length) await db.query(`INSERT INTO monitoring_hourly(instance_id,hour,data)
        SELECT $1,to_timestamp((value->>'hour')::double precision*3600),value FROM jsonb_array_elements($2::jsonb)
        ON CONFLICT(instance_id,hour) DO UPDATE SET data=EXCLUDED.data`,[instanceId,JSON.stringify(buckets)]);
      const errors=metrics.snapshot().recentErrors;
      if(errors.length) await db.query(`INSERT INTO monitoring_errors(request_id,recorded_at,data)
        SELECT value->>'request_id',(value->>'timestamp')::timestamptz,value FROM jsonb_array_elements($1::jsonb)
        ON CONFLICT(request_id) DO NOTHING`,[JSON.stringify(errors)]);
      const cutoff=new Date((Math.floor(now()/3600000)-167)*3600000).toISOString();
      await db.query('DELETE FROM monitoring_hourly WHERE hour<$1',[cutoff]);
      await db.query('DELETE FROM monitoring_errors WHERE recorded_at<$1',[cutoff]);
      await db.query('DELETE FROM monitoring_host_samples WHERE recorded_at<$1',[cutoff]);
    })().finally(()=>{flushing=null;});
    return flushing;
  }
  async function snapshot(hours=24) {
    if(!Number.isSafeInteger(hours)||hours<1||hours>168) throw Object.assign(new Error('Khoảng giám sát phải từ 1 đến 168 giờ.'),{status:400});
    const current=Math.floor(now()/3600000), from=current-hours+1;
    await flush();
    const [history,errors,host]=await Promise.all([
      db.query('SELECT data FROM monitoring_hourly WHERE hour >= $1',[new Date(from*3600000).toISOString()]),
      db.query('SELECT data FROM monitoring_errors WHERE recorded_at >= $1 ORDER BY recorded_at DESC LIMIT 30',[new Date(from*3600000).toISOString()]),resources(),
    ]);
    await db.query(`INSERT INTO monitoring_host_samples(recorded_at,data) VALUES($1,$2::jsonb)
      ON CONFLICT(recorded_at) DO UPDATE SET data=EXCLUDED.data`,[new Date(Math.floor(now()/60000)*60000).toISOString(),JSON.stringify(host)]);
    const hostHistory=await db.query(`SELECT date_trunc('hour',recorded_at) AS "from",
      AVG((data->>'cpuPercent')::double precision) AS cpu,
      AVG((data->'memory'->>'usedPercent')::double precision) AS memory,
      AVG((data->'disk'->>'usedPercent')::double precision) AS disk
      FROM monitoring_host_samples WHERE recorded_at >= $1 GROUP BY 1 ORDER BY 1`,[new Date(from*3600000).toISOString()]);
    const result=aggregate(history.rows.map(row=>row.data),from,current);
    const alerts=[];
    const add=(key,value,label)=>{if(value!=null&&value>=90) alerts.push({key,level:'warning',message:`${label}: ${value.toFixed(1)}% (ngưỡng 90%).`});};
    add('cpu',host.cpuPercent,'CPU');add('memory',host.memory.usedPercent,'RAM');add('disk',host.disk?.usedPercent,'Ổ đĩa');
    // Alert on the current hour, not a week's cumulative history.
    const recent=result.series.at(-1);
    if(recent.requests>=20&&recent.serverErrors/recent.requests>=0.05) alerts.push({key:'api_errors',level:'danger',message:'Tỷ lệ lỗi 5xx từ 5% trong giờ hiện tại.'});
    return {...result,startedAt:metrics.snapshot().startedAt,collectedAt:new Date(now()).toISOString(),recentErrors:errors.rows.map(row=>row.data),host,alerts,
      hostSeries:hostHistory.rows,hours,retentionHours:168,persistent:true,externalAlertsConfigured:webhookConfigured(),externalAlertDelivery:delivery};
  }
  async function tick() {
    const data=await snapshot();
    if(!webhookConfigured()) return;
    const alerts=data.alerts.filter(alert=>now()-(sent.get(alert.key)||0)>=30*60000);
    if(!alerts.length) return;
    // No account data, tokens, source content or request bodies in notifications.
    try {
      await send({text:'Global Success: '+alerts.map(alert=>alert.message).join(' '),alerts,at:data.collectedAt});
      delivery = { state:'sent', at:new Date(now()).toISOString() };
    } catch(error) {
      delivery = { state:'failed', at:new Date(now()).toISOString() };
      throw error;
    }
    for(const alert of alerts) sent.set(alert.key,now());
  }
  function start() {
    const timer=setInterval(()=>tick().catch(()=>{}),60000);timer.unref();
    return ()=>clearInterval(timer);
  }
  return {snapshot,flush,tick,start};
}
module.exports={createAdminMonitoring,createResourceSampler,aggregate};
