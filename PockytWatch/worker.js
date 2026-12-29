import {readKey, scan, changes, notify, intervals} from './shop.js';

const ALARM='pockyt-stock';
const local=chrome.storage.local;
const defaults={enabled:false,minutes:1,secret:'',sent:[],snapshot:{}};
const ready=local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
let tail=ready;
function run(task) {
  const operation=tail.then(task);
  tail=operation.catch(()=>{});
  return operation;
}

async function plan({enabled,minutes}) {
  const current=await chrome.alarms.get(ALARM);
  if (!enabled) {
    if (current) await chrome.alarms.clear(ALARM);
  } else if (current?.periodInMinutes !== minutes) {
    await chrome.alarms.create(ALARM,{delayInMinutes:minutes,periodInMinutes:minutes});
  }
}

async function badge({enabled,snapshot:s}) {
  const count=s.items?.filter(i=>i.status==='in').length || 0;
  const error=s.error || s.pushError || s.warning;
  const label=!enabled ? '' : error ? '!' : count ? String(count) : '0';
  await chrome.action.setBadgeText({text:label});
  await chrome.action.setBadgeBackgroundColor({color:error ? '#BC5D27' : count ? '#007B5A' : '#53697C'});
  await chrome.action.setTitle({title:'Pockyt 补货提醒 · ' +
    (!enabled ? '未开启' : error || (count ? count+' 种面额有货' : '暂时缺货'))});
}

async function check(manual=false) {
  const data=await local.get(defaults);
  if (!data.enabled && !manual) return;
  const s={...data.snapshot, attempt:Date.now()};
  if (!manual && s.retryAt > s.attempt) return;
  try {
    const items=manual ? await scan() : await scan(s.items,data.sent);
    const {fresh,sent}=changes(data.sent,items);
    data.sent=sent;
    Object.assign(s,{items, time:Date.now(), failures:0, retryAt:0, error:'',
      warning:items.some(o=>o.status==='unknown') ? '部分面额暂时无法确认' : ''});
    if (data.enabled && data.secret && fresh.length) {
      try {
        await notify(data.secret,fresh);
        data.sent.push(...fresh.map(o=>o.key));
        s.pushTime=Date.now();
        s.pushError='';
      } catch (e) { s.pushError=e.message+'，下次检查时重试'; }
    } else if (!fresh.length || !data.enabled) s.pushError='';
  } catch (e) {
    s.error=e.message;
    s.failures=(s.failures || 0)+1;
    s.retryAt=Date.now()+60000*Math.min(30,2**Math.min(s.failures-1,5))-3000;
  }
  await local.set({snapshot:s,sent:data.sent});
  await badge({enabled:data.enabled,snapshot:s});
}

async function configure(msg) {
  const data=await local.get(defaults);
  const key=msg.input ? readKey(msg.input) : data.secret;
  if (!key) throw Error('请粘贴 Bark App 首页的推送链接或设备密钥');
  if (msg.op==='test') { await notify(key); return; }
  if (!intervals.includes(msg.minutes)) throw Error('请选择检查间隔');
  const newDevice=key!==data.secret;
  const next={enabled:true,minutes:msg.minutes,secret:key};
  if (newDevice) {
    next.sent=[];
    next.snapshot={...data.snapshot,pushTime:0,pushError:''};
  }
  await local.set(next);
  await plan(next);
  await check(true);
}

async function respond(msg) {
  switch(msg.op) {
    case 'save': case 'test': return configure(msg);
    case 'pause': {
      const current=await local.get(defaults);
      await local.set({enabled:false});
      await plan({enabled:false});
      await badge({...current,enabled:false});
      return;
    }
    case 'clear': {
      const {snapshot}=await local.get(defaults);
      await local.set({enabled:false,sent:[],snapshot:{...snapshot,pushTime:0,pushError:''}});
      await local.remove('secret');
      await plan({enabled:false});
      await badge({enabled:false,snapshot});
      return;
    }
    case 'check': return check(true);
    case 'state': {
      const {enabled,minutes,snapshot,secret}=await local.get(defaults);
      await plan({enabled,minutes});
      const alarm=await chrome.alarms.get(ALARM);
      return {enabled,minutes,snapshot,hasKey:Boolean(secret),next:alarm?.scheduledTime};
    }
    default: throw Error('无效操作');
  }
}
chrome.runtime.onMessage.addListener((msg,sender,answer)=>{
  if (sender.id!==chrome.runtime.id || sender.url!==chrome.runtime.getURL('panel.html')) return false;
  run(()=>respond(msg)).then(value=>answer({ok:true,value}),e=>answer({ok:false,error:e.message}));
  return true;
});
chrome.runtime.onInstalled.addListener(({reason})=>run(async()=>{
  const d=await local.get(defaults);
  await plan(d);
  if (reason==='install') await chrome.tabs.create({url:chrome.runtime.getURL('panel.html')});
  await check(reason==='install');
}));
chrome.runtime.onStartup.addListener(()=>run(async()=>{
  const d=await local.get(defaults);
  await plan(d);
  await check();
}));
chrome.alarms.onAlarm.addListener(alarm=>{
  if (alarm.name===ALARM) run(()=>check());
});
run(async()=>plan(await local.get(defaults)));
