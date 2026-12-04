const {countries}=require('../data/country-continents.json');
const fold=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').replace(/[đĐ]/g,'d').trim().replace(/\s+/g,' ').toLowerCase();
const funding=[
 ['full','Toàn phần',['fully funded','toàn phần','full scholarship']],
 ['partial','Bán phần',['partially funded','bán phần','partial scholarship']],
 ['tuition','Toàn bộ học phí',['full tuition','tuition only','tuition-only','toàn bộ học phí','học phí']],
 ['other','Khác',['khác']],['unknown','Chưa xác định',['chưa xác định','chưa rõ']]
];
const programs=[
 ['degree','Học lấy bằng',['degree scholarship','học lấy bằng']],
 ['exchange','Trao đổi ngắn hạn',['short exchange','short-term exchange','trao đổi','trao đổi ngắn hạn']],
 ['short_course','Khóa học ngắn hạn',['short course','short-term course','khóa học ngắn hạn']],
 ['research','Nghiên cứu / fellowship',['research fellowship','fellowship','nghiên cứu']],
 ['other','Khác',['khác']],['unknown','Chưa xác định',['chưa xác định','chưa rõ']]
];
const aliases=[],maps={};
function put(field,raw,canonical){
 maps[field]??=new Map();const alias=fold(raw);if(!alias)return;
 if(maps[field].has(alias))return;maps[field].set(alias,canonical);aliases.push({field,alias,canonical});
}
for(const [field,rows] of [['type',funding],['program_type',programs]])for(const [code,label,names] of rows)for(const name of [code,label,...names])put(field,name,code);
const extra={US:['USA','U.S.','U.S.A.','Mỹ','Hoa Kỳ'],GB:['UK','U.K.','Anh','Vương quốc Anh','England','Britain'],AU:['Úc'],VN:['Viet Nam'],KR:['Hàn Quốc','South Korea','Republic of Korea'],KP:['Triều Tiên']};
const countryOptions=[];const countryCodes=new Map();
const vi=new Intl.DisplayNames(['vi'],{type:'region'});
for(const c of countries){const canonical=c.names[0];countryCodes.set(c.code,canonical);aliases.push({field:'country',alias:'#iso:'+c.code,canonical});countryOptions.push({value:canonical,label:vi.of(c.code)});for(const name of [...c.names,...(extra[c.code]||[])])put('country',name,canonical);}
for(const [canonical,names] of Object.entries({Asia:['Châu Á'],Europe:['Châu Âu'],Africa:['Châu Phi'],Oceania:['Châu Đại Dương'],'North America':['Bắc Mỹ','Châu Bắc Mỹ'],'South America':['Nam Mỹ','Châu Nam Mỹ'],Antarctica:['Châu Nam Cực']}))for(const name of [canonical,...names])put('continent',name,canonical);
function canonical(field,value,{strict=false}={}){
 if(value==null||value==='')return null;
 if(typeof value!=='string')throw Object.assign(Error(field+' không hợp lệ: phải là chuỗi.'),{status:400});
 if(field==='country' && /^[A-Z]{2}$/.test(value.trim()) && countryCodes.has(value.trim()))return countryCodes.get(value.trim());
 const result=maps[field]?.get(fold(value));
 if(result)return result;
 if(strict)throw Object.assign(Error(field+' không hợp lệ: chưa thuộc danh mục chuẩn.'),{status:400});
 return value.trim().replace(/\s+/g,' ');
}
const options=rows=>rows.map(([value,label])=>({value,label}));
module.exports={fold,canonical,aliases,fundingOptions:options(funding),programOptions:options(programs),countryOptions};
