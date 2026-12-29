export const SHOP = 'https://shop.pockyt.io';
const API = SHOP + '/v1/gc/h/8ILXWsvC';
export const LIST = API + '/products?brand=Apple%20Gift%20Card';
export const BARK = 'https://api.day.app/push';
export const intervals = [1, 2, 5, 10, 15, 30];
export const link = (id = '') => SHOP + '/#/pages/detail/index?brand=Apple%20Gift%20Card' +
  (id ? '&no=' + encodeURIComponent(id) : '');
export const face = ({min, max}) => min === max ? '$' + min : '$' + min + '–' + max;
const goodId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);

export function readKey(value) {
  let s = String(value || '').trim();
  if (s.startsWith('https://')) {
    let u;
    try { u = new URL(s); } catch { return ''; }
    if (u.origin !== 'https://api.day.app' || u.username || u.password) return '';
    s = u.pathname.split('/')[1];
  }
  return /^[A-Za-z0-9_-]{8,128}$/.test(s) ? s : '';
}

// Only recognized US Apple offers are eligible. Treat a changed response schema as unknown.
function identify(p) {
  if (!p || p.region !== 'US' || p.currency !== 'USD' || !goodId(p.product_no)) return null;
  if (![p.brand, p.brand_name, p.product_name].some(n => n === 'Apple Gift Card')) return null;
  if (p.brand && p.brand !== 'Apple Gift Card') return null;
  if (![p.mini_amount,p.max_amount].every(n => (typeof n === 'number' || typeof n === 'string') &&
      /^\d+(?:\.\d{1,2})?$/.test(String(n)))) return null;
  const min = Number(p.mini_amount), max = Number(p.max_amount);
  if (!(max >= min && min > 0 && max < 1000000)) return null;
  return { id:p.product_no, min, max, key:min + ':' + max };
}

export function statusOf(p, now = Date.now()) {
  const fields = [p.product_status,p.sub_status,p.stock_status].filter(v => v != null);
  const flags = fields.flat().flatMap(x => typeof x === 'string' ?
    x.toLowerCase().split(/[\s,|]+/).filter(Boolean) : ['?']);
  if (flags.some(s => ['out_of_stock','restocking','sold_out','unavailable','discontinued',
    'off_shelf','offline','disabled','suspended'].includes(s))) return 'out';
  if (p.restock_time) {
    const t = Number(p.restock_time);
    if (!Number.isFinite(t)) return 'unknown';
    if ((t > 1e12 ? t : t * 1000) > now) return 'out';
  }
  if (flags.some(s => !/^(?:in_stock|available|active|normal|on_sale|enabled?|[a-z0-9_]+_(?:disabled|enabled))$/.test(s)))
    return 'unknown';
  const methods = p.pay_methods;
  if (methods && !Object.values(methods).includes('enable')) return 'unknown';
  // A normal offer often only has "unionpay_disabled", a payment method restriction.
  // Some offers omit the status altogether. Validate those against their detail too.
  return flags.length || (methods && Object.values(methods).includes('enable')) ? 'candidate' : 'unknown';
}

export function parseList(json) {
  if (json?.ret_code !== 'SUCCEEDED' || !Array.isArray(json.result)) throw Error('商店没有返回有效的商品列表');
  const seen = new Set(), offers = [];
  for (const p of json.result) {
    const item = identify(p);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    offers.push({...item, status:statusOf(p)});
  }
  if (!offers.length) throw Error('未找到美区 Apple 礼品卡，稍后重试');
  return offers.sort((a,b) => a.min-b.min || a.max-b.max);
}

async function readJSON(url, options = {}) {
  const service = url === BARK ? 'Bark' : '商店';
  let res;
  try {
    res = await fetch(url, {
      credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer',
      signal:AbortSignal.timeout(10000), ...options
    });
  } catch {
    throw Error(service + '连接失败或超时');
  }
  if (!res.ok) throw Error(service + '请求失败 (HTTP ' + res.status + ')');
  try { return await res.json(); } catch { throw Error(service + '返回的数据无法解析'); }
}

async function confirmDetail(item) {
  try {
    const res = await readJSON(API + '/product/' + encodeURIComponent(item.id));
    const d = res?.detail, verified = identify(d);
    if (res?.ret_code !== 'SUCCEEDED' || verified?.id !== item.id || verified.key !== item.key)
      return 'unknown';
    const verifiedStatus = statusOf(d);
    if (verifiedStatus !== 'candidate') return verifiedStatus;
    if (!d.pay_methods || !Object.values(d.pay_methods).includes('enable')) return 'unknown';
    return 'in';
  } catch { return 'unknown'; }
}

export async function scan(previous=[], sent=[]) {
  const items = parseList(await readJSON(LIST));
  // Reuse a recent confirmation only for unchanged, already notified offers.
  // A sellout or an unknown state on the live list always takes precedence.
  for (const item of items) {
    if (item.status!=='candidate' || !sent.includes(item.key)) continue;
    const last=previous.find(o=>o.id===item.id && o.key===item.key && o.status==='in');
    if (last?.verifiedAt && Date.now()-last.verifiedAt<600000) {
      item.status='in';
      item.verifiedAt=last.verifiedAt;
    }
  }
  const candidates = items.filter(o => o.status === 'candidate');
  // A single list request when sold out. Double-check possible restocks against the detail page.
  const queue = candidates.slice();
  await Promise.all(Array.from({length:Math.min(3,queue.length)}, async () => {
    while (queue.length) {
      const item=queue.shift();
      item.status = await confirmDetail(item);
      if (item.status==='in') item.verifiedAt=Date.now();
    }
  }));
  const groups = new Map();
  const rank = { out:0, unknown:1, in:2 };
  for (const item of items) {
    const prev=groups.get(item.key);
    if (!prev || rank[prev.status]<rank[item.status]) groups.set(item.key,item);
  }
  const result=[...groups.values()];
  if (result.every(item=>item.status === 'unknown')) throw Error('商店暂时无法确认库存');
  return result;
}

export function changes(previous, items) {
  // A missing SKU, failed request, or unknown state must not re-arm an alert.
  const sent = new Set(previous || []);
  for (const item of items) if (item.status === 'out') sent.delete(item.key);
  const fresh = items.filter(item => item.status === 'in' && !sent.has(item.key));
  return {sent:[...sent],fresh};
}

export async function notify(key, items) {
  const test = !items;
  if (!readKey(key) || readKey(key) !== key) throw Error('请先填写有效的 Bark 密钥');
  const body = test ? 'Bark 通知已接通。这是一条测试消息。' :
    '美区 Apple 礼品卡 · ' + items.map(face).join('、') + ' 有货，点此查看商品。';
  const result = await readJSON(BARK,{
    method:'POST', headers:{'Content-Type':'application/json; charset=utf-8'},
    body:JSON.stringify({
      device_key:key, title:test ? 'Pockyt · 推送测试' : 'Pockyt · 美区苹果卡到货',
      body, group:'Pockyt Shop', url:link(items?.[0]?.id)
    })
  });
  if (result?.code !== 200) throw Error('Bark 未接受推送，请检查设备密钥');
}
