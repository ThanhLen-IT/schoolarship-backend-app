// Run on a DIFFERENT always-on host to detect an unavailable API/EC2.
require('dotenv').config({quiet:true});
const fs=require('node:fs/promises');
const path=require('node:path');
const axios=require('axios');
async function checkHealth({url=process.env.MONITORING_HEALTH_URL,webhook=process.env.MONITORING_ALERT_WEBHOOK_URL,
  stateFile=process.env.MONITORING_WATCHDOG_STATE||path.join(__dirname,'../.monitoring-watchdog.json'),
  notify=false,now=Date.now,get=target=>axios.get(target,{timeout:10000,maxRedirects:0}),
  send=(target,payload)=>axios.post(target,payload,{timeout:5000,maxRedirects:0})}={}){
  if(!url||new URL(url).protocol!=='https:')throw new Error('Cấu hình MONITORING_HEALTH_URL HTTPS trước khi chạy watchdog.');
  if(notify&&(!webhook||new URL(webhook).protocol!=='https:'))throw new Error('Cấu hình webhook HTTPS trước khi bật --notify.');
  let previous={};try{previous=JSON.parse(await fs.readFile(stateFile,'utf8'))}catch{}
  let healthy=false;
  try{const response=await get(url);healthy=response.status===200&&response.data?.success===true&&response.data?.status==='ready'}catch{}
  const at=now(),changed=previous.healthy!==healthy;
  const due=changed||!healthy&&at-(previous.lastSent||0)>=30*60000;
  let lastSent=previous.lastSent||0,notified=false;
  if(notify&&due&&(!healthy||previous.healthy===false)){
    await send(webhook,{text:healthy?'Global Success: API đã hoạt động trở lại.':'Global Success: API không sẵn sàng hoặc không phản hồi.',healthy,at:new Date(at).toISOString()});
    notified=true;lastSent=at;
  }
  await fs.mkdir(path.dirname(stateFile),{recursive:true});
  await fs.writeFile(stateFile,JSON.stringify({healthy,lastSent,checkedAt:at}),{mode:0o600});
  return{healthy,notified,checked_at:new Date(at).toISOString()};
}
if(require.main===module)checkHealth({notify:process.argv.includes('--notify')})
  .then(result=>{console.log(JSON.stringify(result));if(!result.healthy)process.exitCode=1})
  .catch(()=>{console.error('Không thể kiểm tra hoặc gửi cảnh báo. Kiểm tra URL HTTPS, webhook và quyền ghi file trạng thái.');process.exitCode=2});
module.exports={checkHealth};
