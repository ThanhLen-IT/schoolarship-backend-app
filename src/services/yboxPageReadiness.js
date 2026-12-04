// Readiness is about list content, not the optional infinite-scroll marker.
async function waitForYboxList(page, config, {timeout=15000,httpStatus=null}={}) {
 try {
  const handle=await page.waitForFunction(({item,link,total})=>{
   const rows=[...document.querySelectorAll(item)];
   if(rows.some(row=>{
    const anchor=row.matches(link)?row:row.querySelector(link);
    return anchor?.getAttribute('href') && anchor.textContent.trim();
   }))return true;
   const count=total?document.querySelector(total):null;
   return count?.textContent.trim()==='0' && !!document.querySelector('.col-md-9');
  },{timeout,polling:250},{item:config.selectors.item,link:config.selectors.link,total:config.pagination?.totalSelector});
  await handle.dispose();
 }catch(error){
  let title='không đọc được',current='không đọc được';
  try{title=(await page.title()).replace(/[\r\n\t]/g,' ').slice(0,160);}catch{}
  try{const url=new URL(page.url());current=url.origin+url.pathname;}catch{}
  throw new Error(`Danh sách YBOX chưa sẵn sàng (HTTP=${httpStatus??'unknown'}; URL=${current}; title=${title}). ${error.message}`);
 }
}
module.exports={waitForYboxList};
