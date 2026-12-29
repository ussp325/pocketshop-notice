import { link, face } from './shop.js';

const el = id => document.getElementById(id);
let working=false,dirty=false,clearing=false,refreshing=0;
const stamp = t => new Date(t).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
const dateTime = t => new Date(t).toDateString() === new Date().toDateString() ?
  stamp(t) : new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});

function feedback(text,err=false) {
  el('result').textContent=text;
  el('result').hidden=!text;
  el('result').classList.toggle('err',err);
}
async function send(op,options={}) {
  const r=await chrome.runtime.sendMessage({op,...options});
  if (!r?.ok) throw Error(r?.error || '连接失败，请重新打开扩展');
  return r.value;
}
async function render() {
  const version=++refreshing;
  const {enabled,minutes,snapshot:s,hasKey,next}=await send('state');
  if (version!==refreshing) return;
  const items=s.items || [], available=items.filter(i=>i.status==='in');
  const warnings=[s.error,s.warning,enabled && s.pushError].filter(Boolean).join('。');
  el('mode').textContent=enabled ? (warnings?'需要注意':'监测中') : hasKey?'已暂停':'待设置';
  el('mode').className=enabled ? (warnings?'warn':'active') : '';
  el('summary').textContent=s.error?'查询失败':available.length ? '有货' :
    items.length ? s.warning ? '部分待确认' : '暂时缺货' : '正在查询';
  el('summary').className=!s.error && available.length ? 'yes' : '';
  el('count').textContent=s.error ? (items.length?'以下为上次结果':'') :
    items.length ? available.length+' / '+items.length+' 种面额可购' : '';
  el('shop').href=link(available[0]?.id);
  el('offers').replaceChildren(...items.map(o=>{
    const a=document.createElement('a');
    a.className=o.status;
    a.textContent=face(o)+(o.status==='unknown'?' ?':'');
    a.title=face(o)+' · '+({out:'缺货',in:'有货',unknown:'待确认'}[o.status])+' · 查看商品';
    a.setAttribute('aria-label',a.title);
    a.href=link(o.id);
    a.target='_blank';
    a.rel='noopener noreferrer';
    return a;
  }));
  el('warning').textContent=warnings;
  el('warning').hidden=!warnings;
  el('time').textContent=s.time ? (s.error?'上次成功 ':'更新于 ')+dateTime(s.time) : s.error?'尚无库存记录':'等待首次查询';
  el('time').title=enabled&&next?'预计下次检查 '+dateTime(Math.max(next,s.retryAt||0)):'';
  el('key').placeholder=hasKey?'已保存密钥，留空即可沿用':'粘贴 Bark 推送链接或设备密钥';
  el('hint').textContent=hasKey ? '密钥仅保存在本机。填写新链接可更换接收设备。' : '复制 Bark 首页的 api.day.app 链接，密钥仅保存在本机。';
  if (!dirty) el('minutes').value=String(minutes);
  el('save').textContent=enabled?'保存设置':hasKey?'继续监测':'保存并开始监测';
  el('pause').hidden=!enabled;
  el('clear').hidden=!hasKey;
  el('pushTime').textContent=s.pushTime?'上次到货推送 '+dateTime(s.pushTime):
    enabled?'浏览器运行时检查，同一批到货只推一次。':hasKey?'暂停期间不会发送到货提醒。':'浏览器运行时自动检查，补货后只提醒一次。';
}
function refresh() { render().catch(()=>feedback('请关闭并重新打开扩展。',true)); }
async function act(op) {
  if (working) return;
  if (op==='clear' && !clearing) {
    clearing=true;
    el('clear').textContent='确认清除';
    feedback('清除密钥将停止监测。再次点击确认清除。');
    setTimeout(()=>{
      if (clearing) {clearing=false;el('clear').textContent='清除密钥';feedback('');}
    },6000);
    return;
  }
  clearing=false;
  el('clear').textContent='清除密钥';
  working=true;
  const controls=document.querySelectorAll('input,button,select');
  controls.forEach(n=>n.disabled=true);
  feedback(({test:'正在发送测试通知…',check:'正在核对库存…',save:'正在保存并检查库存…'})[op] || '');
  try {
    const config={minutes:Number(el('minutes').value),input:el('key').value.trim()};
    await send(op,op==='save'||op==='test'?config:{});
    if (op==='save'||op==='clear') {
      el('key').value='';
      dirty=false;
    }
    feedback(({save:'监测已开启。',test:'Bark 已接受测试消息，请查看手机。',pause:'已暂停自动检查。',clear:'已清除密钥并停止监测。'})[op] || '');
  } catch(e) {feedback(e.message,true);}
  finally {
    working=false;
    controls.forEach(n=>n.disabled=false);
    refresh();
  }
}
for (const name of ['test','check','pause','clear']) el(name).onclick=()=>act(name);
el('minutes').onchange=()=>{dirty=true;};
document.querySelector('form').onsubmit=e=>{e.preventDefault();act('save');};
chrome.storage.onChanged.addListener((_,area)=>{if (area==='local'&&!working) refresh();});
refresh();
