const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];

// I18N: словник підставляє PHP (window.I18N), одна логіка для UK + EN.
const LANG = window.APP_LANG || document.documentElement.lang || 'uk';
const STR = window.I18N || {};
const t = (k) => (STR[k] !== undefined ? STR[k] : k);
const LOCALE = LANG === 'en' ? 'en-GB' : 'uk-UA';
// Admin-режим (повне очищення кешу — лише для власника).
// Кнопка «Весь кеш» рендериться PHP тільки при валідному ?admin=ТОКЕН,
// токен сюди підставляє сервер як window.ADMIN_TOKEN. Без нього
// btnClearAllCache в DOM взагалі відсутній, а API відхилить запит (403).
const ADMIN_TOKEN = window.ADMIN_TOKEN || '';
const IS_ADMIN = !!window.IS_ADMIN && ADMIN_TOKEN !== '';
// Універсальний шлях до API: задає PHP (window.API_URL, враховує підпапку),
// фолбек — виводимо з URL самого app.js, тому працює і в корені, і в підкаталозі.
const API_URL = window.API_URL || (()=>{ try{ const u=new URL(document.currentScript && document.currentScript.src || '', location.href); return u.pathname.replace(/\/assets\/js\/app\.js$/, '/api.php'); }catch{ return 'api.php'; } })();

const els = {
  form: $('#scanForm'),
  url: $('#siteUrl'),
  btn: $('#scanBtn'),
  btnText: $('#scanBtnText'),
  btnStop: $('#btnStop'),
  sitemapInfo: $('#sitemapInfo'),
  cacheInfo: $('#cacheInfo'),
  progressWrap: $('#progressWrap'),
  barPages: $('#barPages'),
  barLinks: $('#barLinks'),
  pctPages: $('#pctPages'),
  pctLinks: $('#pctLinks'),
  step: $('#stepText'),
  log: $('#log'),
  statPages: $('#statPages'),
  statLinks: $('#statLinks'),
  statChecked: $('#statChecked'),
  statBroken: $('#statBroken'),
  results: $('#results'),
  tableBody: $('#resultsBody'),
  emptyOk: $('#emptyOk'),
  emptyNone: $('#emptyNone'),
  btnCsv: $('#btnCsv'),
  btnExcel: $('#btnExcel'),
  btnClear: $('#btnClear'),
  btnClearCache: $('#btnClearCache'),
  btnClearAllCache: $('#btnClearAllCache'),
  delay: $('#delay'),
  pageLimit: $('#pageLimit'),
  kpiLimit: $('#kpiLimit'),
  skipExternal: $('#skipExternal'),
  langLink: $('#langLink'),
  hp: $('#website'),
  formTs: $('#formTs'),
};
let lastSubmitAt = 0;

let state = {
  running: false,
  stopped: false,
  pages: [],
  scannedPages: [],
  scannedPagesSet: new Set(),
  linksMap: new Map(),
  checkedMap: new Map(), // linkUrl -> {code,is_broken,is_error}
  broken: [],
  abortController: null,
  failedPages: [], // {url, attempts, error, code}
  retryQueue: [],
  sitemapUrl: '',
  host: '',
};

// ===== Cache helpers =====
function getHostFromUrl(url){
  try{ return new URL(url).host.toLowerCase(); }catch{ return url.replace(/^https?:\/\//,'').split('/')[0].toLowerCase(); }
}
function cacheKey(host){ return `mp404_cache_${host}`; }
function loadCacheSync(host){
  try{
    const raw = localStorage.getItem(cacheKey(host));
    if(!raw) return null;
    const data = JSON.parse(raw);
    return data;
  }catch{ return null; }
}
async function loadCacheAsync(host){
  let data = loadCacheSync(host);
  if(data) return data;
  // try server
  try{
    const res = await api('get_cache', {host});
    if(res.cached && res.data){
      // also store to localStorage for speed
      try{ localStorage.setItem(cacheKey(host), JSON.stringify(res.data)); }catch{}
      return res.data;
    }
  }catch{}
  return null;
}
function saveCache(host){
  try{
    const data = {
      host,
      siteUrl: els.url.value.trim(),
      sitemapUrl: state.sitemapUrl || '',
      mode: state.mode || 'sitemap',
      pages: state.pages || [],
      scannedPages: state.scannedPages || [],
      linksMap: [...state.linksMap.values()].map(v=>({url:v.url, text:v.text, sources:[...v.sources]})),
      checkedMap: Object.fromEntries(state.checkedMap || new Map()),
      broken: state.broken.map(b=>({url:b.url, code:b.code, text:b.text, sources:[...b.sources]})),
      failedPages: state.failedPages || [],
      skipExternal: els.skipExternal.checked,
      timestamp: Date.now(),
      dateStr: new Date().toISOString(),
    };
    localStorage.setItem(cacheKey(host), JSON.stringify(data));
    // mirror to server (fire and forget)
    api('save_cache', {host, data}).catch(()=>{});
  }catch(e){ console.warn('cache save fail', e); }
}
function clearCacheForHost(host){
  try{ localStorage.removeItem(cacheKey(host)); }catch{}
  api('clear_cache', {host}).catch(()=>{});
}
function clearAllCaches(){
  try{
    const keys = Object.keys(localStorage);
    let n=0;
    keys.forEach(k=>{ if(k.startsWith('mp404_cache_')){ localStorage.removeItem(k); n++; }});
    return n;
  }catch{ return 0; }
}
function formatCacheDate(ts){
  try{ return new Date(ts).toLocaleString(LOCALE); }catch{ return '';}
}
function renderCacheInfo(host, cache, newCount){
  if(!cache){
    els.cacheInfo.style.display='none';
    els.cacheInfo.innerHTML='';
    return;
  }
  const scanned = (cache.scannedPages||[]).length;
  const total = (cache.pages||[]).length;
  const failed = (cache.failedPages||[]).length;
  const broken = (cache.broken||[]).length;
  const when = formatCacheDate(cache.timestamp);
  els.cacheInfo.style.display='block';
  els.cacheInfo.innerHTML = `
    <div class="cache-alert">
      <span style="font-size:18px">📦</span>
      <div style="flex:1">
        <div><b>${t('cache_found')} <code>${host}</code></b> — ${t('cache_saved')} ${when}</div>
        <div style="margin-top:4px">${t('cache_pages')} <b>${scanned}${total?` / ${total}`:''}</b> • ${t('cache_links')} <b>${(cache.linksMap||[]).length}</b> • ${t('cache_broken')} <b>${broken}</b> ${failed?`• ${t('cache_failed')} <b style="color:#b91c1c">${failed}</b>`:''}</div>
        ${typeof newCount==='number' ? `<div style="margin-top:6px;color:#0f172a"><b>${t('cache_new')}</b> ${newCount} — ${t('cache_new_hint')} <span style="color:#64748b">${t('cache_rest')}</span></div>` : ''}
        <div class="cache-actions">
          <span style="font-size:12px;color:#64748b">${t('cache_note')}</span>
        </div>
      </div>
    </div>`;
}
function updateCacheButtons(){
  const raw = els.url.value.trim();
  if(!raw){
    els.btnClearCache.style.display='none';
    if(els.btnClearAllCache) els.btnClearAllCache.style.display='none';
    els.cacheInfo.style.display='none';
    syncLangLink();
    return;
  }
  const host = getHostFromUrl(normalizeUrl(raw));
  const has = loadCacheSync(host);
  if(has){
    els.btnClearCache.style.display='inline-flex';
    if(els.btnClearAllCache && IS_ADMIN) els.btnClearAllCache.style.display='inline-flex';
    renderCacheInfo(host, has);
  } else {
    els.btnClearCache.style.display='none';
    // Повне очищення — лише для власника, звичайним відвідувачам кнопку не показуємо взагалі.
    if(els.btnClearAllCache) els.btnClearAllCache.style.display = (IS_ADMIN && hasAnyCache()) ? 'inline-flex' : 'none';
    els.cacheInfo.style.display='none';
  }
  syncLangLink();
}
function hasAnyCache(){
  try{ return Object.keys(localStorage).some(k=>k.startsWith('mp404_cache_')); }catch{ return false; }
}

// Перехід між мовами (UK↔EN) не губить сайт і кеш: кеш спільний (ключ за host),
// а введений URL тягнеться через ?site= та mp404_last_url.
// Admin-режим зберігаємо: ?admin=ТОКЕН додаємо до LANG_URL, щоб власник не вилітав з адмінки.
const LANG_URL = window.LANG_URL || './';
function syncLangLink(){
  if(!els.langLink) return;
  const raw = els.url.value.trim();
  let base = LANG_URL;
  try{
    const u = new URL(base, location.href);
    if(raw) u.searchParams.set('site', raw);
    if(IS_ADMIN && ADMIN_TOKEN) u.searchParams.set('admin', ADMIN_TOKEN);
    // зберегти відносний вигляд: pathname + search
    els.langLink.href = u.pathname + (u.search ? u.search : '') + (u.hash ? u.hash : '');
  }catch{
    els.langLink.href = raw ? (LANG_URL + '?site=' + encodeURIComponent(raw)) : LANG_URL;
  }
}
function rememberLastUrl(url){
  try{ if(url) localStorage.setItem('mp404_last_url', url); }catch{}
}
function restoreLastUrl(){
  if(els.url.value.trim()) return;
  try{
    const v = localStorage.getItem('mp404_last_url') || '';
    if(v){ els.url.value = v; }
  }catch{}
}

function log(msg, type='info'){
  const time = new Date().toLocaleTimeString();
  const line = document.createElement('div');
  line.textContent = `[${time}] ${msg}`;
  if(type==='error') line.style.color = '#fca5a5';
  if(type==='ok') line.style.color = '#86efac';
  if(type==='warn') line.style.color = '#fde68a';
  els.log.appendChild(line);
  els.log.scrollTop = els.log.scrollHeight;
}
function setStep(txt){ els.step.textContent = txt; }
function setPct(pct, bar, txt){
  const v = Math.max(0, Math.min(100, Math.round(pct)));
  bar.style.width = v + '%';
  txt.textContent = v + '%';
}
function sleep(ms){ return new Promise(r=>setTimeout(r, ms + Math.random()*120)); }

async function api(action, payload, signal){
  const res = await fetch(API_URL, {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body: JSON.stringify({action, lang: LANG, ...payload}),
    signal
  });
  const data = await res.json();
  if(!res.ok && !data.success){
    const err = new Error(data.error || t('request_error'));
    err.code = data.code || '';
    throw err;
  }
  return data;
}

// ===== Crawler helpers (fallback коли sitemap.xml відсутній) =====
// Sitemap лишається основним джерелом; ці хелпери лише для BFS-обходу за внутрішніми <a href>.
const CRAWL_MAX_DEPTH = 10;
const CRAWL_FILE_RE = /\.(pdf|jpe?g|png|gif|webp|svg|ico|css|js|json|xml|zip|rar|7z|mp3|mp4|avi|mov|wmv|doc|docx|xls|xlsx|ppt|pptx|txt|csv|rss|gz|ttf|woff2?|eot)(\?|#|$)/i;
const CRAWL_TRACK_RE = /^(utm_|fbclid$|gclid$|yclid$|_openstat$|igshid$|mc_cid$|mc_eid$)/i;
function normalizePageKey(url){
  try{
    const u = new URL(url);
    u.hash = '';
    u.host = u.host.toLowerCase();
    // прибираємо трекінг-параметри, решту лишаємо (пагінація ?page=2 важлива)
    [...u.searchParams.keys()].forEach(k=>{ if(CRAWL_TRACK_RE.test(k)) u.searchParams.delete(k); });
    u.searchParams.sort();
    let path = u.pathname || '/';
    if(path.length > 1) path = path.replace(/\/+$/, '');
    u.pathname = path;
    let s = u.toString();
    // уніфікуємо корінь без слеша
    s = s.replace(/\/$/, '');
    return s.toLowerCase();
  }catch{ return String(url||'').toLowerCase().replace(/#.*$/, '').replace(/\/+$/, ''); }
}
function isCrawlablePageUrl(url, siteHost){
  try{
    const u = new URL(url);
    if(u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if(u.host.toLowerCase() !== siteHost.toLowerCase()) return false;
    if(CRAWL_FILE_RE.test(u.pathname || '')) return false;
    return true;
  }catch{ return false; }
}

function normalizeUrl(v){
  v=v.trim();
  if(!v) return '';
  if(!/^https?:\/\//i.test(v)) v='https://'+v;
  try{ new URL(v); return v; }catch{ return ''; }
}

function updateStats(){
  els.statPages.textContent = state.pages.length;
  els.statLinks.textContent = state.linksMap.size;
  const broken = state.broken.length;
  els.statBroken.textContent = broken;
  els.statBroken.style.color = broken ? '#dc2626' : '';
}

function renderResults(){
  els.tableBody.innerHTML = '';
  if(state.broken.length===0){
    els.results.classList.add('active');
    els.emptyNone.style.display='none';
    if(state.linksMap.size>0){
      els.emptyOk.style.display='block';
    } else {
      els.emptyOk.style.display='none';
    }
    return;
  }
  els.emptyOk.style.display='none';
  els.emptyNone.style.display='none';
  els.results.classList.add('active');
  for(const b of state.broken){
    const tr = document.createElement('tr');
    const sources = [...b.sources].map(s=>`<a href="${s}" target="_blank" rel="noopener">${s}</a>`).join('<br>');
    const safeUrl = b.url.replace(/</g,'&lt;');
    const safeText = (b.text||'').replace(/</g,'&lt;');
    tr.innerHTML = `
      <td><div class="url"><a href="${safeUrl}" target="_blank" rel="noopener">${safeUrl}</a></div><div style="font-size:12px;color:#64748b;margin-top:4px">${safeText}</div></td>
      <td><span class="badge-404">404</span></td>
      <td class="source">${sources}</td>
    `;
    els.tableBody.appendChild(tr);
  }
}

function toCsv(){
  const esc = (v)=> String(v ?? '').replace(/"/g,'""');
  const rows = [['broken_url','http_code','anchor_text','source_pages']];
  for(const b of state.broken){
    rows.push([esc(b.url), b.code, esc(b.text||''), esc([...b.sources].join(' | '))]);
  }
  return rows.map(r=> r.map(v=>`"${v}"`).join(',')).join('\n');
}

function rowHpt(pairs){
  // pairs: [[текст, ширинаКолонкиWch], ...] → висота рядка, щоб ВЕСЬ вміст було видно
  // capacity із запасом 0.85 (пропорційний шрифт, кирилиця ширша) — краще рядок трохи вищий, ніж обрізаний текст
  const estLines = (text, wch)=>{
    const s = String(text ?? '');
    const cap = Math.max(8, wch * 0.85);
    let total = 0;
    for(const seg of s.split('\n')) total += Math.max(1, Math.ceil(seg.length / cap));
    return total;
  };
  let m = 1;
  for(const [wd, w] of pairs) m = Math.max(m, estLines(wd, w));
  return Math.min(409, Math.max(18, Math.round(m * 15))); // 15pt = рядок Calibri 11; 409 = ліміт Excel
}

function exportExcel(){
  if(state.broken.length===0 && state.failedPages.length===0){
    log(t('no_export'), 'warn');
    return;
  }
  const siteHost = (()=>{ try{ return new URL(els.url.value).host }catch{ return state.host || 'site' } })();
  const now = new Date();
  const dateStr = now.toLocaleDateString(LOCALE) + ' ' + now.toLocaleTimeString();

  if(typeof XLSX !== 'undefined'){
    const wb = XLSX.utils.book_new();

    // Sheet 1: 404 Links (if any)
    if(state.broken.length>0){
      const header = ['№',t('sheet_broken_url'),t('sheet_code'),t('sheet_anchor'),t('sheet_sources'),t('sheet_count')];
      const rows = [header];
      state.broken.forEach((b,i)=>{
        rows.push([
          i+1,
          b.url,
          b.code,
          b.text || '',
          [...b.sources].join('\n'),
          b.sources.size
        ]);
      });
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [
        {wch: 5},
        {wch: 60},
        {wch: 8},
        {wch: 32},
        {wch: 60},
        {wch: 12},
      ];
      // NB: закріплення шапки (freeze panes) бібліотекою xlsx-js-style не пишеться — лишаємо autofilter
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({s:{r:0,c:0}, e:{r:0,c:header.length-1}}) };
      const range = XLSX.utils.decode_range(ws['!ref']);
      for(let C=range.s.c; C<=range.e.c; ++C){
        const addr = XLSX.utils.encode_cell({r:0,c:C});
        if(!ws[addr]) continue;
        ws[addr].s = {
          font:{ bold:true, color:{rgb:"FFFFFF"} },
          fill:{ patternType:"solid", fgColor:{rgb:"2563EB"} },
          alignment:{ horizontal:"center", vertical:"center", wrapText:true }
        };
      }
      for(let R=1; R<=state.broken.length; ++R){
        // Колонка B: бите посилання — клікабельний гіперлінк + червоний підкреслений
        const addr2 = XLSX.utils.encode_cell({r:R,c:1});
        if(ws[addr2]){
          ws[addr2].l = { Target: ws[addr2].v };
          ws[addr2].s = { font:{ color:{rgb:"B91C1C"}, underline:true }, alignment:{ vertical:"top", wrapText:true } };
        }
        // Колонка C: код — по центру, жирний червоний
        const addrCode = XLSX.utils.encode_cell({r:R,c:2});
        if(ws[addrCode]) ws[addrCode].s = { font:{ bold:true, color:{rgb:"B91C1C"} }, alignment:{ horizontal:"center", vertical:"top" } };
        // Колонка D: анкор — wrap
        const addrText = XLSX.utils.encode_cell({r:R,c:3});
        if(ws[addrText]) ws[addrText].s = { alignment:{ vertical:"top", wrapText:true } };
        // Колонка E: джерела (кілька URL через \n) — wrap, зверху
        const addr = XLSX.utils.encode_cell({r:R,c:4});
        if(ws[addr]) ws[addr].s = { alignment:{ vertical:"top", wrapText:true } };
        // Колонка F: кількість — по центру
        const addrN = XLSX.utils.encode_cell({r:R,c:5});
        if(ws[addrN]) ws[addrN].s = { alignment:{ horizontal:"center", vertical:"top" } };
      }
      ws['!rows'] = [{hpt: 32}];
      // Автовисота кожного рядка під його вміст: URL (60), анкор (32), джерела (60)
      state.broken.forEach((b)=>{
        ws['!rows'].push({hpt: rowHpt([[b.url, 60], [b.text || '', 32], [[...b.sources].join('\n'), 60]])});
      });
      XLSX.utils.book_append_sheet(wb, ws, t('sheet_links'));
    } else {
      // placeholder sheet
      const ws = XLSX.utils.aoa_to_sheet([[t('sheet_none')], [t('sheet_site'), els.url.value], [t('sheet_date'), dateStr]]);
      ws['!cols'] = [{wch:40},{wch:60}];
      XLSX.utils.book_append_sheet(wb, ws, t('sheet_links'));
    }

    // Sheet 2: Summary
    const sitemapCell = (state.mode === 'crawl') ? t('sheet_sitemap_crawl') : (state.sitemapUrl || '');
    const summary = [
      [t('sheet_report')],
      [t('sheet_site'), els.url.value],
      [t('sheet_host'), siteHost],
      [t('sheet_sitemap'), sitemapCell],
      [t('sheet_date'), dateStr],
      [t('sheet_pages'), state.pages.length],
      [t('sheet_scanned'), state.scannedPages.length],
      [t('sheet_failed_n'), state.failedPages.length],
      [t('sheet_collected'), state.linksMap.size],
      [t('sheet_checked'), state.checkedMap.size],
      [t('sheet_broken_n'), state.broken.length],
      [t('sheet_cache_used'), state._cacheUsed ? t('sheet_yes') : t('sheet_no')],
      [t('sheet_delay'), els.delay.value + ' ' + t('sheet_ms')],
      [t('sheet_mode'), els.skipExternal.checked ? t('sheet_mode_in') : t('sheet_mode_all')],
      [],
      [t('sheet_note'), t('sheet_note_v')],
      [t('sheet_cache'), t('sheet_cache_v')]
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(summary);
    ws2['!cols'] = [{wch: 32},{wch:60}];
    ws2['!merges'] = [{s:{r:0,c:0}, e:{r:0,c:1}}];
    ws2['A1'].s = { font:{ bold:true, sz:14, color:{rgb:"0F172A"} }, alignment:{ vertical:"center" } };
    // Автовисота рядків зведення під вміст колонки B (60)
    ws2['!rows'] = [{hpt:26}];
    for(let R=1; R<summary.length; ++R){
      const vCell = XLSX.utils.encode_cell({r:R,c:1});
      const h = (ws2[vCell] && ws2[vCell].v) ? rowHpt([[String(ws2[vCell].v), 60]]) : 15;
      ws2['!rows'].push({hpt: h});
    }
    // Перша колонка (назви полів) — жирна, друга — з переносами + клікабельні URL
    for(let R=1; R<summary.length; ++R){
      const a = XLSX.utils.encode_cell({r:R,c:0});
      const b = XLSX.utils.encode_cell({r:R,c:1});
      if(ws2[a] && ws2[a].v) ws2[a].s = { font:{ bold:true, color:{rgb:"334155"} }, alignment:{ vertical:"top" } };
      if(ws2[b] && ws2[b].v){
        ws2[b].s = { alignment:{ vertical:"top", wrapText:true } };
        if(/^https?:\/\//i.test(String(ws2[b].v))) {
          ws2[b].l = { Target: String(ws2[b].v) };
          ws2[b].s = { font:{ color:{rgb:"0563C1"}, underline:true }, alignment:{ vertical:"top", wrapText:true } };
        }
      }
    }
    XLSX.utils.book_append_sheet(wb, ws2, t('sheet_summary'));

    // Sheet 3: Failed pages (з причиною)
    if(state.failedPages.length>0){
      const hdr = ['№',t('sheet_fail_url'),t('sheet_fail_reason'),t('sheet_fail_code'),t('sheet_fail_attempts'),t('sheet_fail_last')];
      const rows = [hdr];
      state.failedPages.forEach((f,i)=>{
        rows.push([
          i+1,
          f.url,
          f.error || t('sheet_fail_default'),
          f.code || '',
          f.attempts || 3,
          f.lastAt ? new Date(f.lastAt).toLocaleString(LOCALE) : dateStr
        ]);
      });
      const ws3 = XLSX.utils.aoa_to_sheet(rows);
      ws3['!cols'] = [
        {wch:5},
        {wch:70},
        {wch:40},
        {wch:10},
        {wch:10},
        {wch:20},
      ];
      // NB: freeze panes не підтримується writer'ом — лишаємо autofilter
      ws3['!autofilter'] = { ref: XLSX.utils.encode_range({s:{r:0,c:0}, e:{r:0,c:hdr.length-1}}) };
      const range3 = XLSX.utils.decode_range(ws3['!ref']);
      for(let C=range3.s.c; C<=range3.e.c; ++C){
        const addr = XLSX.utils.encode_cell({r:0,c:C});
        if(!ws3[addr]) continue;
        ws3[addr].s = {
          font:{ bold:true, color:{rgb:"FFFFFF"} },
          fill:{ patternType:"solid", fgColor:{rgb:"B91C1C"} },
          alignment:{ horizontal:"center", vertical:"center", wrapText:true }
        };
      }
      // highlight code 404 etc
      for(let R=1; R<=state.failedPages.length; ++R){
        const a = XLSX.utils.encode_cell({r:R,c:2});
        if(ws3[a]) ws3[a].s = { font:{ color:{rgb:"7F1D1D"} }, alignment:{ wrapText:true, vertical:"top" } };
        const b = XLSX.utils.encode_cell({r:R,c:1});
        if(ws3[b]){
          ws3[b].l = { Target: String(ws3[b].v) };
          ws3[b].s = { font:{ color:{rgb:"0563C1"}, underline:true }, alignment:{ wrapText:true, vertical:"top" } };
        }
        const c = XLSX.utils.encode_cell({r:R,c:3});
        if(ws3[c]) ws3[c].s = { font:{ bold:true }, alignment:{ horizontal:"center", vertical:"top" } };
      }
      ws3['!rows'] = [{hpt: 32}];
      // Автовисота кожного рядка під його вміст: URL (70), причина (40)
      state.failedPages.forEach((f)=>{
        ws3['!rows'].push({hpt: rowHpt([[f.url, 70], [f.error || '', 40]])});
      });
      XLSX.utils.book_append_sheet(wb, ws3, t('sheet_failed'));
    }

    const fname = `404-links-${siteHost}-${now.toISOString().slice(0,10)}.xlsx`;
    XLSX.writeFile(wb, fname, { cellStyles:true });
    log(`${t('excel_done')} ${fname} (${state.broken.length} ${t('excel_broken')} ${state.failedPages.length} ${t('not_loaded_w')})`, 'ok');
    return;
  }

  // Fallback HTML xls (коли CDN недоступний): повноцінний стилізований звіт
  const escHtml = (v)=> String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  let html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="utf-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>404 Links</x:Name><x:WorksheetOptions><x:FreezePanes/><x:SplitHorizontal>1</x:SplitHorizontal><x:TopRowBottomPane>1</x:TopRowBottomPane></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--><style>
  body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#0f172a}
  h2{font-size:15pt;color:#0f172a;margin:0 0 4px} p.meta{color:#475569;font-size:10pt;margin:0 0 12px}
  h3{font-size:12pt;margin:16px 0 6px} table{border-collapse:collapse;width:100%}
  th{background:#2563eb;color:#fff;font-weight:bold;text-align:center;vertical-align:middle;border:1px solid #1e40af;padding:8px}
  td{vertical-align:top;border:1px solid #cbd5e1;padding:6px 8px;word-break:break-all}
  td.c{text-align:center;white-space:nowrap} td.code{color:#b91c1c;font-weight:bold;text-align:center}
  a{color:#0563c1} .note{background:#eff6ff;border:1px solid #dbeafe;padding:8px;font-size:10pt}
  </style></head><body>`;
  html += `<h2>${escHtml(t('sheet_report'))} — ${escHtml(els.url.value)} — ${escHtml(dateStr)}</h2>`;
  html += `<p class="meta">${escHtml(t('fallback_meta_pages'))} ${state.pages.length} | ${escHtml(t('fallback_meta_checked'))} ${state.scannedPages.length} | ${escHtml(t('fallback_meta_failed'))} ${state.failedPages.length} | ${escHtml(t('fallback_meta_links'))} ${state.linksMap.size} | ${escHtml(t('fallback_meta_broken'))} ${state.broken.length}</p>`;
  html += `<h3>${escHtml(t('fallback_broken'))}</h3><table cellspacing="0" cellpadding="6"><colgroup><col style="width:40px"><col style="width:420px"><col style="width:60px"><col style="width:220px"><col style="width:420px"></colgroup><thead><tr><th>№</th><th>${escHtml(t('sheet_broken_url'))}</th><th>${escHtml(t('sheet_code'))}</th><th>${escHtml(t('fallback_anchor'))}</th><th>${escHtml(t('fallback_found'))}</th></tr></thead><tbody>`;
  if(!state.broken.length) html += `<tr><td colspan="5" style="text-align:center;color:#15803d">${escHtml(t('fallback_no'))}</td></tr>`;
  state.broken.forEach((b,i)=>{
    const src = [...b.sources].map(s=>`<a href="${escHtml(s)}">${escHtml(s)}</a>`).join('<br>');
    html += `<tr><td class="c">${i+1}</td><td><a href="${escHtml(b.url)}">${escHtml(b.url)}</a></td><td class="code">404</td><td>${escHtml(b.text||'')}</td><td>${src}</td></tr>`;
  });
  html += `</tbody></table>`;
  if(state.failedPages.length){
    html += `<h3>${escHtml(t('fallback_failed'))}</h3><table cellspacing="0" cellpadding="6"><colgroup><col style="width:40px"><col style="width:480px"><col style="width:280px"><col style="width:60px"><col style="width:60px"></colgroup><thead><tr><th>№</th><th>URL</th><th>${escHtml(t('fallback_reason'))}</th><th>${escHtml(t('fallback_code'))}</th><th>${escHtml(t('fallback_attempts'))}</th></tr></thead><tbody>`;
    state.failedPages.forEach((f,i)=>{
      html += `<tr><td class="c">${i+1}</td><td><a href="${escHtml(f.url)}">${escHtml(f.url)}</a></td><td>${escHtml(f.error||'')}</td><td class="c">${escHtml(f.code||'')}</td><td class="c">${escHtml(f.attempts)}</td></tr>`;
    });
    html += `</tbody></table>`;
  }
  html += `</body></html>`;
  const blob = new Blob([html], {type:'application/vnd.ms-excel;charset=utf-8'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `404-links-${siteHost}-${new Date().toISOString().slice(0,10)}.xls`;
  a.click();
  URL.revokeObjectURL(a.href);
  log(t('excel_fallback'), 'ok');
}

async function runScan(siteUrl){
  state.running = true;
  state.stopped = false;
  state.pages = [];
  state.scannedPages = [];
  state.scannedPagesSet = new Set();
  state.linksMap = new Map();
  state.checkedMap = new Map();
  state.broken = [];
  state.failedPages = [];
  state.retryQueue = [];
  state.sitemapUrl = '';
  state.host = getHostFromUrl(siteUrl);
  state.mode = 'sitemap';
  state._enqueueCrawl = null;
  state._cacheUsed = false;
  state.abortController = new AbortController();
  rememberLastUrl(siteUrl);

  els.btn.disabled = true;
  els.btnText.textContent = t('scanning');
  els.btnStop.style.display = 'inline-flex';
  els.progressWrap.classList.add('active');
  els.results.classList.remove('active');
  els.tableBody.innerHTML='';
  els.emptyOk.style.display='none';
  els.emptyNone.style.display='none';
  els.log.innerHTML='';
  setPct(0, els.barPages, els.pctPages);
  setPct(0, els.barLinks, els.pctLinks);
  els.statChecked.textContent='0';
  updateStats();
  els.sitemapInfo.innerHTML='';

  const delay = parseInt(els.delay.value,10) || 350;
  const skipExternal = els.skipExternal.checked;
  let siteHost = state.host;
  const rawLimit = els.pageLimit.value;
  const limit = rawLimit === '0' ? 0 : (parseInt(rawLimit,10) || 500);
  // Для краулера безліміт небезпечний (черга може рости без кінця) — кепаємо як на сервері.
  const crawlCap = limit === 0 ? 20000 : limit;

  // Нормалізована множина ключів сторінок — захист від дублів /about vs /about/ vs ?utm_.
  let pageKeySet = new Set();
  // Прапорець, щоб повідомлення про ліміт краулера показати один раз.
  let crawlLimitLogged = false;

  try{
    setStep(t('looking_sitemap'));
    log(t('log_search') + ' ' + siteUrl);
    let sitemapData = null;
    try{
      sitemapData = await api('parse_sitemap', {url: siteUrl, limit, hp: (els.hp && els.hp.value) || '', ts: els.formTs ? Number(els.formTs.value) || Date.now() : Date.now()}, state.abortController.signal);
    }catch(e){
      // Sitemap лишається основним джерелом; краулер — лише fallback при його відсутності.
      if(e.code === 'no_sitemap' || /sitemap/i.test(e.message || '')){
        sitemapData = null;
      } else {
        throw e;
      }
    }
    if(state.stopped) throw new Error(t('err_stopped'));

    // ===== CACHE: try to load previous run =====
    let queue = [];
    let useCache = false;
    const cached = await loadCacheAsync(siteHost);
    const cachedMode = (cached && cached.mode) ? cached.mode : 'sitemap';

    if(sitemapData && sitemapData.success){
      // --- Режим 1 (основний): sitemap ---
      state.mode = 'sitemap';
      state.pages = sitemapData.pages || [];
      state.sitemapUrl = sitemapData.sitemap_url;
      pageKeySet = new Set(state.pages.map(normalizePageKey));
      log(`${t('log_found')} ${sitemapData.sitemap_url}`, 'ok');
      log(`${t('log_pages')} ${sitemapData.total}${sitemapData.limited ? ' (' + t('log_limited') + ' ' + sitemapData.limit + ')' : ''}`, 'ok');
      els.sitemapInfo.innerHTML = `<div class="alert alert-ok">✔ Sitemap: <a href="${sitemapData.sitemap_url}" target="_blank">${sitemapData.sitemap_url}</a> — ${t('alert_sitemap_pages')} ${state.pages.length}${sitemapData.limited ? ' / '+sitemapData.total : ''}</div>`;
      if(state.pages.length===0) throw new Error(t('err_empty_sitemap'));
      updateStats();

      if(cached && !cached._stale && cachedMode === 'sitemap' && cached.sitemapUrl === state.sitemapUrl && cached.skipExternal === skipExternal){
      // restore scannedPages set
      const prevScanned = new Set(cached.scannedPages || []);
      const prevFailedPermanent = new Set((cached.failedPages||[]).filter(f=>f.attempts>=3).map(f=>f.url));
      const newPages = state.pages.filter(p => !prevScanned.has(p) && !prevFailedPermanent.has(p));
      // if cache has data and newPages < total, use it
      if((cached.linksMap && cached.linksMap.length>0) || (cached.scannedPages && cached.scannedPages.length>0)){
        if(newPages.length < state.pages.length){
          useCache = true;
          state._cacheUsed = true;
          state.scannedPages = [...(cached.scannedPages||[])];
          state.scannedPagesSet = new Set(state.scannedPages);
          // restore linksMap
          for(const lm of (cached.linksMap||[])){
            state.linksMap.set(lm.url, {url:lm.url, text:lm.text, sources:new Set(lm.sources)});
          }
          // restore checkedMap
          if(cached.checkedMap){
            for(const [k,v] of Object.entries(cached.checkedMap)){
              state.checkedMap.set(k, v);
            }
          }
          // restore broken
          state.broken = (cached.broken||[]).map(b=>({url:b.url, code:b.code, text:b.text, sources:new Set(b.sources)}));
          // restore failedPages (keep previous, will append new failures)
          state.failedPages = [...(cached.failedPages||[])];
          // queue is only new pages
          queue = newPages.map(u=>({url:u, attempts:0}));
          log(`📦 ${t('cache_restored')} ${state.scannedPages.length} ${t('cache_pages_w')} ${state.linksMap.size} ${t('cache_links_w')} ${state.broken.length} ${t('cache_broken_w')} ${newPages.length}`, 'ok');
          renderCacheInfo(siteHost, cached, newPages.length);
          if(newPages.length===0){
            log(t('cache_all_done'), 'ok');
          }
          updateStats();
        } else if(newPages.length===state.pages.length){
          log(t('cache_full'), 'info');
          queue = state.pages.map(u=>({url:u, attempts:0}));
        }
      } else {
        queue = state.pages.map(u=>({url:u, attempts:0}));
      }
    } else {
      if(cached && cached._stale) log(t('cache_stale'), 'warn');
      else if(cached) log(t('cache_other'), 'info');
      queue = state.pages.map(u=>({url:u, attempts:0, depth:0}));
    }
    if(!useCache && queue.length===0) queue = state.pages.map(u=>({url:u, attempts:0, depth:0}));
    } else {
      // --- Режим 2 (fallback): краулер без sitemap ---
      state.mode = 'crawl';
      state.sitemapUrl = '';
      log(t('crawl_fallback'), 'warn');
      // Старт завжди з головної введеного URL (normalizeUrl вже дає https://host...).
      let homeUrl = siteUrl;
      try{
        const u = new URL(siteUrl);
        homeUrl = u.origin + '/';
        // якщо ввели глибоку сторінку — стартуємо саме з неї, а не з кореня
        if(u.pathname && u.pathname !== '/') homeUrl = siteUrl;
      }catch{}
      state.pages = [];
      pageKeySet = new Set();
      const enqueueCrawl = (url, depth)=>{
        const k = normalizePageKey(url);
        if(pageKeySet.has(k)) return false;
        if(state.pages.length >= crawlCap){
          if(!crawlLimitLogged){ log(t('crawl_limit') + ` (${crawlCap})`, 'warn'); crawlLimitLogged = true; }
          return false;
        }
        pageKeySet.add(k);
        state.pages.push(url);
        queue.push({url, attempts:0, depth});
        return true;
      };
      // спроба відновити кеш краулера того ж host + того ж режиму skipExternal
      let resumed = false;
      if(cached && !cached._stale && cachedMode === 'crawl' && cached.skipExternal === skipExternal && (cached.pages||[]).length){
        useCache = true;
        state._cacheUsed = true;
        state.scannedPages = [...(cached.scannedPages||[])];
        state.scannedPagesSet = new Set(state.scannedPages);
        // відновлюємо відомі сторінки, щоб не втратити фронт обходу
        for(const p of (cached.pages||[])){
          const k = normalizePageKey(p);
          if(!pageKeySet.has(k)){ pageKeySet.add(k); state.pages.push(p); }
        }
        for(const lm of (cached.linksMap||[])){
          state.linksMap.set(lm.url, {url:lm.url, text:lm.text, sources:new Set(lm.sources)});
        }
        if(cached.checkedMap){
          for(const [k,v] of Object.entries(cached.checkedMap)) state.checkedMap.set(k, v);
        }
        state.broken = (cached.broken||[]).map(b=>({url:b.url, code:b.code, text:b.text, sources:new Set(b.sources)}));
        state.failedPages = [...(cached.failedPages||[])];
        const prevScannedKeys = new Set(state.scannedPages.map(normalizePageKey));
        const prevFailedPerm = new Set((state.failedPages||[]).filter(f=>f.attempts>=3).map(f=>normalizePageKey(f.url)));
        const frontier = state.pages.filter(p=>{
          const k = normalizePageKey(p);
          return !prevScannedKeys.has(k) && !prevFailedPerm.has(k);
        });
        queue = frontier.map(u=>({url:u, attempts:0, depth:0}));
        // фронт міг спорожніти (все вже скановано) — тоді продовжимо розширювати з останніх сканованих
        if(queue.length===0){
          log(t('cache_all_done'), 'ok');
        }
        resumed = true;
        log(`📦 ${t('cache_restored')} ${state.scannedPages.length} ${t('cache_pages_w')} ${state.linksMap.size} ${t('cache_links_w')} ${state.broken.length} ${t('cache_broken_w')} ${queue.length}`, 'ok');
        renderCacheInfo(siteHost, cached, queue.length);
        updateStats();
        // зберігаємо enqueue для подальшого розширення в processQueue
        state._enqueueCrawl = enqueueCrawl;
      }
      if(!resumed){
        log(`${t('crawl_start')}: ${homeUrl}`, 'info');
        enqueueCrawl(homeUrl, 0);
        state._enqueueCrawl = enqueueCrawl;
        updateStats();
      }
      els.sitemapInfo.innerHTML = `<div class="alert alert-info">🔍 ${t('crawl_alert')} — ${t('crawl_start')}: <b>${homeUrl}</b>. ${t('crawl_discovered')} <b id="crawlCount">${state.pages.length}</b></div>`;
    }

    // Phase 1: scan pages for links with retry queue
    let totalPages = state.mode === 'crawl'
      ? (limit === 0 ? 0 : limit) // 0 = невідомо наперед (показуємо факт)
      : state.pages.length;
    let scannedNew = 0;
    let totalToScan = queue.length;
    // For progress, we use scannedPages.length + queue progress
    let retryRound = 0;
    state.failedPages = state.failedPages || [];
    // keep a map for saving: we already have scannedPages set

    function refreshCrawlBanner(){
      if(state.mode !== 'crawl') return;
      const el = document.getElementById('crawlCount');
      if(el) el.textContent = String(state.pages.length);
    }

    async function processQueue(initialLabel){
      while(queue.length>0){
        // Ліміт краулера: не даємо черзі рости без кінця.
        if(state.mode === 'crawl' && limit !== 0 && (state.scannedPages.length + state.failedPages.length) >= limit){
          if(!crawlLimitLogged){ log(t('crawl_limit') + ` (${limit})`, 'warn'); crawlLimitLogged = true; }
          queue = [];
          break;
        }
        if(state.stopped) throw new Error(t('err_stopped'));
        if(!state.running) throw new Error(t('err_stopped'));
        const item = queue.shift();
        const depth = item.depth || 0;
        const scannedSoFar = state.scannedPages.length;
        const totalLabel = state.mode === 'crawl'
          ? (limit !== 0 ? String(limit) : `${scannedSoFar + queue.length + 1}+`)
          : String(totalPages);
        const idx = scannedSoFar + 1;
        setStep(`${initialLabel}: ${idx} / ${totalLabel} ${useCache?`(${t('new_w')}: ${scannedNew}/${totalToScan})`:''}`);
        log(`${t('scan_page')} ${idx}/${totalLabel}: ${item.url}${item.attempts?` (${t('attempt')} ${item.attempts+1})`:''}${useCache?' ['+t('cache_mode')+']':''}`);
        try{
          const data = await api('scan_page', {page_url: item.url}, state.abortController.signal);
          if(state.stopped) throw new Error(t('err_stopped'));
          if(data.success){
            const links = data.links || [];
            const skipped = data.skipped_share || 0;
            log(`→ ${t('links_found')} ${links.length}${skipped?` (${t('share_skipped')} ${skipped})`:''}`, 'info');
            for(const l of links){
              if(skipExternal){
                try{
                  const h = new URL(l.url).host.toLowerCase();
                  if(h !== siteHost) continue;
                }catch{}
              }
              if(!state.linksMap.has(l.url)){
                state.linksMap.set(l.url, {url:l.url, text:l.text, sources:new Set([item.url])});
              } else {
                state.linksMap.get(l.url).sources.add(item.url);
              }
              // Crawler discovery: тільки внутрішні HTML-сторінки, BFS, з глибиною.
              if(state.mode === 'crawl' && depth < CRAWL_MAX_DEPTH && state._enqueueCrawl){
                if(isCrawlablePageUrl(l.url, siteHost)){
                  if(state._enqueueCrawl(l.url, depth + 1)){
                    totalToScan++;
                    refreshCrawlBanner();
                    updateStats();
                  }
                }
              }
            }
            state.scannedPages.push(item.url);
            state.scannedPagesSet.add(item.url);
            pageKeySet.add(normalizePageKey(item.url));
            scannedNew++;
            saveCache(siteHost);
          } else {
            log(`⚠ ${item.url}: ${data.error} — ${t('queued_retry')}`, 'warn');
            item.attempts++;
            item.error = data.error || t('fail_excel');
            item.code = data.code || '';
            item.lastAt = Date.now();
            if(item.attempts < 3){
              state.retryQueue.push(item);
            } else {
              state.failedPages.push(item);
              state.scannedPages.push(item.url); // mark as processed to avoid infinite loop
              state.scannedPagesSet.add(item.url);
              pageKeySet.add(normalizePageKey(item.url));
              scannedNew++;
              log(`✖ ${t('skip_after')} ${item.attempts} ${t('attempts')} ${item.url} — ${item.error}`, 'error');
              saveCache(siteHost);
            }
          }
        }catch(e){
          if(e.name === 'AbortError' || state.stopped) throw new Error(t('err_stopped'));
          log(`✖ ${t('page_err')} ${item.url}: ${e.message} — ${t('queued_retry')}`, 'error');
          item.attempts++;
          item.error = e.message;
          item.code = '';
          item.lastAt = Date.now();
          if(item.attempts < 3){
            state.retryQueue.push(item);
          } else {
            state.failedPages.push(item);
            state.scannedPages.push(item.url);
            state.scannedPagesSet.add(item.url);
            pageKeySet.add(normalizePageKey(item.url));
            scannedNew++;
            saveCache(siteHost);
          }
        }
        // progress
        let pct;
        if(state.mode === 'crawl'){
          if(limit !== 0){
            pct = (state.scannedPages.length/limit)*100;
          } else {
            const denom = state.scannedPages.length + queue.length + state.retryQueue.length;
            pct = denom > 0 ? (state.scannedPages.length/denom)*100 : 100;
            if(queue.length===0 && state.retryQueue.length>0) pct = Math.min(92, pct);
          }
          if(queue.length===0 && state.retryQueue.length===0) pct = 100;
        } else if(!useCache){
          pct = totalPages > 0 ? (state.scannedPages.length/totalPages)*100 : 100;
          if(state.retryQueue.length>0 && queue.length===0) pct = Math.min(92, pct);
        } else {
          // when using cache, progress = scannedPages.length / totalPages
          pct = totalPages > 0 ? (state.scannedPages.length/totalPages)*100 : 100;
        }
        setPct(pct, els.barPages, els.pctPages);
        updateStats();
        els.statChecked.textContent = String(state.checkedMap.size);
        await sleep(delay);
      }
    }

    await processQueue(useCache ? t('phase_new') : t('phase_collect'));

    // Retry loop
    retryRound = 1;
    while(state.retryQueue.length>0 && retryRound<=2){
      if(state.stopped) throw new Error(t('err_stopped'));
      const toRetry = [...state.retryQueue];
      state.retryQueue = [];
      queue = toRetry;
      const retryCount = toRetry.length;
      log(`— ${t('retry_round')} ${retryCount} ${t('retry_pages')} ${retryRound}) —`, 'warn');
      setStep(`${t('retry_round')}: ${retryCount} ${t('retry_of')} ${retryRound})`);
      await sleep(1200);
      await processQueue(t('retry_label'));
      retryRound++;
    }

    if(state.failedPages.length>0){
      log(`${t('fail_count')} ${state.failedPages.length} ${t('fail_after')}`, 'warn');
      els.sitemapInfo.innerHTML += `<div class="alert alert-info">⚠ ${t('fail_excel')} ${state.failedPages.length} ${t('fail_excel_hint')}</div>`;
    }
    if(state.mode === 'crawl'){
      totalPages = state.pages.length;
      log(`${t('crawl_done')} ${state.pages.length}`, 'ok');
      refreshCrawlBanner();
      updateStats();
      if(state.scannedPages.length===0 && state.linksMap.size===0){
        const homeErr = (state.failedPages[0] && state.failedPages[0].error) || '';
        throw new Error(t('crawl_home_fail') + (homeErr ? ': ' + homeErr : ''));
      }
    }
    setPct(100, els.barPages, els.pctPages);
    saveCache(siteHost);

    log(`${t('collected')} ${state.linksMap.size} ${t('collected_cache')}`, 'ok');
    if(state.linksMap.size===0){
      setStep(state.stopped ? t('stopped_label') : t('done_no_links'));
      setPct(100, els.barLinks, els.pctLinks);
      renderResults();
      if(!state.stopped) els.sitemapInfo.innerHTML += `<div class="alert alert-info">${t('no_links_info')}</div>`;
      saveCache(siteHost);
      return;
    }

    if(state.stopped) throw new Error(t('err_stopped'));

    // Phase 2: check links for 404 with cache
    const allLinksArr = [...state.linksMap.values()];
    // filter already checked
    const toCheck = allLinksArr.filter(l => !state.checkedMap.has(l.url));
    const alreadyChecked = allLinksArr.length - toCheck.length;
    if(alreadyChecked>0){
      log(`${t('links_cache')} ${alreadyChecked} ${t('already')} ${toCheck.length} ${t('new_w')}`, 'ok');
      // restore broken count from cache? already done
      // For already checked, we already have broken array, but need to ensure broken reflects checkedMap
      // Rebuild broken from checkedMap where is_broken true? But we already restored broken, so keep
    }
    let checkedInThisRun = 0;
    let brokenCountInRun = 0;
    // we keep state.broken already, but will append new broken found
    setStep(`${t('checking_links')} (0/${toCheck.length})... ${alreadyChecked ? `+ ${alreadyChecked} ${t('from_cache')}` : ''}`);
    setPct(alreadyChecked>0 ? (alreadyChecked/allLinksArr.length)*100 : 0, els.barLinks, els.pctLinks);
    els.statChecked.textContent = String(state.checkedMap.size);
    // If no new links to check, just finish
    if(toCheck.length>0){
      for(let i=0;i<toCheck.length;i++){
        if(state.stopped) throw new Error(t('err_stopped'));
        if(!state.running) throw new Error(t('err_stopped'));
        const link = toCheck[i];
        setStep(`${t('checking')} ${i+1} / ${toCheck.length} (${t('total')} ${allLinksArr.length})`);
        log(`${t('checking_url')} ${link.url}`);
        try{
          const res = await api('check_link', {link_url: link.url}, state.abortController.signal);
          if(state.stopped) throw new Error(t('err_stopped'));
          if(res.skipped){
            log(`${t('share_skip_log')} ${link.url}`, 'info');
            state.checkedMap.set(link.url, {code:0, is_broken:false, is_error:false, skipped:true, effective_url:res.effective_url});
            if((i+1)%5===0) saveCache(siteHost);
          } else {
            state.checkedMap.set(link.url, {code:res.code, is_broken:res.is_broken, is_error:res.is_error, effective_url:res.effective_url});
            if(res.is_broken){
              brokenCountInRun++;
              state.broken.push({url: link.url, code: res.code, text: link.text, sources: link.sources});
              log(`→ 404 ${t('broken_log')} ${link.url} (${t('on_page')} ${[...link.sources].join(', ')})`, 'error');
            } else if(res.is_error){
              log(`→ ${res.code} ${t('not404')} ${link.url}`, 'info');
            }
            // periodic save
            if((i+1)%5===0) saveCache(siteHost);
          }
        }catch(e){
          if(e.name === 'AbortError' || state.stopped) throw new Error(t('err_stopped'));
          log(`✖ ${t('check_err')} ${link.url}: ${e.message}`, 'error');
          state.checkedMap.set(link.url, {code:0, is_broken:false, is_error:true, error:e.message});
        }
        checkedInThisRun++;
        const totalCheckedNow = state.checkedMap.size;
        els.statChecked.textContent = String(totalCheckedNow);
        els.statBroken.textContent = String(state.broken.length);
        setPct((totalCheckedNow/allLinksArr.length)*100, els.barLinks, els.pctLinks);
        if(state.broken.length>0 && checkedInThisRun % 5===0) renderResults();
        await sleep(delay + 50);
      }
    }
    saveCache(siteHost);
    setPct(100, els.barLinks, els.pctLinks);
    const totalBroken = state.broken.length;
    const totalFailed = state.failedPages.length;
    setStep(`${t('done_checked')} ${state.checkedMap.size}/${allLinksArr.length} ${t('links_w')} ${totalBroken}${totalFailed?`, ${t('not_loaded_w')} ${totalFailed}`:''}`);
    log(`${t('finished')} ${totalBroken}${useCache?` (${t('from_cache_new')} ${brokenCountInRun})`:''}`, totalBroken?'error':'ok');
    if(totalFailed>0) log(`${t('fail_see')} ${totalFailed} — ${t('fail_see_excel')}`, 'warn');
    renderResults();
    if(totalBroken===0 && totalFailed===0){
      els.sitemapInfo.innerHTML += `<div class="alert alert-ok">${t('great')} ${state.checkedMap.size} ${t('links_on')} ${state.scannedPages.length} ${t('pages_w')}</div>`;
    } else if(totalBroken>0){
      els.sitemapInfo.innerHTML += `<div class="alert alert-error">${t('found_broken')} ${totalBroken}. ${totalFailed?`${t('fail_see')} ${totalFailed}. `:''}${t('see_table')}</div>`;
    } else if(totalFailed>0){
      els.sitemapInfo.innerHTML += `<div class="alert alert-info">${t('no_broken_but_fail')} ${totalFailed} ${t('pages_fail')}</div>`;
    }

  }catch(e){
    const isStop = e.message === t('err_stopped') || state.stopped;
    if(isStop){
      log(t('stopped_saved'), 'warn');
      saveCache(state.host);
      els.sitemapInfo.innerHTML += `<div class="alert alert-info">${t('stopped_info')} ${state.linksMap.size} ${t('stopped_links')} ${state.broken.length}, ${t('fail_see')} ${state.failedPages.length}. ${t('stopped_next')}</div>`;
      setStep(t('stopped_label'));
      renderResults();
      if(state.broken.length>0 || state.failedPages.length>0) els.results.classList.add('active');
    } else {
      log(`${t('error_w')} ${e.message}`, 'error');
      els.sitemapInfo.innerHTML += `<div class="alert alert-error">✖ ${e.message}</div>`;
      setStep(t('error_w'));
      saveCache(state.host);
    }
  }finally{
    state.running = false;
    els.btn.disabled = false;
    els.btnText.textContent = t('check');
    els.btnStop.style.display = 'none';
    state.abortController = null;
    updateCacheButtons();
    if(state.host) saveCache(state.host);
  }
}

// Events
els.form.addEventListener('submit', (e)=>{
  e.preventDefault();
  // Client-side anti-spam: honeypot + клієнтський тротлінг (сервер все одно перевіряє).
  if (els.hp && els.hp.value) {
    els.sitemapInfo.innerHTML = `<div class="alert alert-error">${t('err_enter_url')}</div>`;
    return;
  }
  const nowTs = Date.now();
  if (nowTs - lastSubmitAt < 3000) return; // не даємо дабл-кліком спамити parse_sitemap
  lastSubmitAt = nowTs;
  const raw = els.url.value.trim();
  const url = normalizeUrl(raw);
  if(!url){
    els.sitemapInfo.innerHTML = `<div class="alert alert-error">${t('err_enter_url')}</div>`;
    return;
  }
  els.url.value = url;
  runScan(url);
});

els.btnStop.addEventListener('click', ()=>{
  if(!state.running) return;
  state.stopped = true;
  state.running = false;
  if(state.abortController) state.abortController.abort();
  els.btnStop.disabled = true;
  els.btnStop.textContent = t('stopping');
  log(t('stop_pressed'), 'warn');
  setTimeout(()=>{ els.btnStop.disabled=false; els.btnStop.textContent=t('stop'); }, 1500);
});

els.btnCsv.addEventListener('click', ()=>{
  if(state.broken.length===0){
    log(t('no_csv'), 'warn');
    return;
  }
  const csv = toCsv();
  const blob = new Blob(["\uFEFF"+csv], {type:'text/csv;charset=utf-8;'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'broken-404-links.csv';
  a.click();
  URL.revokeObjectURL(a.href);
  log(t('csv_done'), 'ok');
});

els.btnExcel.addEventListener('click', exportExcel);

els.btnClear.addEventListener('click', ()=>{
  state.stopped = true;
  state.running=false;
  if(state.abortController) try{ state.abortController.abort(); }catch{}
  state.pages=[];
  state.scannedPages=[];
  state.scannedPagesSet=new Set();
  state.linksMap=new Map();
  state.checkedMap=new Map();
  state.broken=[];
  state.failedPages=[];
  state.retryQueue=[];
  els.progressWrap.classList.remove('active');
  els.results.classList.remove('active');
  els.sitemapInfo.innerHTML='';
  els.cacheInfo.style.display='none';
  els.log.innerHTML='';
  els.url.value='';
  setPct(0, els.barPages, els.pctPages);
  setPct(0, els.barLinks, els.pctLinks);
  updateStats();
  els.statChecked.textContent='0';
  els.btnStop.style.display='none';
});

els.btnClearCache.addEventListener('click', ()=>{
  const raw = els.url.value.trim();
  const host = raw ? getHostFromUrl(normalizeUrl(raw)) : state.host;
  if(!host){
    log(t('need_url_cache'), 'warn');
    return;
  }
  if(confirm(`${t('confirm_site')} ${host}? ${t('confirm_site2')}`)){
    clearCacheForHost(host);
    try{ localStorage.removeItem(cacheKey(host)); }catch{}
    log(`${t('cache_for')} ${host} ${t('cache_cleared')}`, 'ok');
    els.cacheInfo.innerHTML=`<div class="alert alert-info">${t('cache_for')} <b>${host}</b> ${t('cache_cleared')}.</div>`;
    setTimeout(()=>{ els.cacheInfo.style.display='none'; updateCacheButtons(); }, 2500);
    updateCacheButtons();
  }
});

if(els.btnClearAllCache){
els.btnClearAllCache.addEventListener('click', ()=>{
  if(!IS_ADMIN || !ADMIN_TOKEN) return;
  if(!confirm(t('confirm_all'))) return;
  const nLocal = clearAllCaches();
  api('clear_all_cache', {admin_token: ADMIN_TOKEN}).then(r=> {
    log(`${t('all_cleared')} ${nLocal}, ${t('on_server')} ${r.cleared||0}`, 'ok');
    els.cacheInfo.innerHTML=`<div class="alert alert-ok">${t('all_done')}</div>`;
    setTimeout(()=> els.cacheInfo.style.display='none', 2000);
    updateCacheButtons();
  }).catch(()=> {
    log(`${t('local_done')} (${nLocal})`, 'ok');
    updateCacheButtons();
  });
});
}

els.url.addEventListener('input', updateCacheButtons);
els.url.addEventListener('change', updateCacheButtons);
 // sync KPI limit display
if(els.pageLimit && els.kpiLimit){
  const syncKpi = ()=> {
    const v = els.pageLimit.value;
    els.kpiLimit.textContent = v==='0' ? '∞' : v;
  };
  els.pageLimit.addEventListener('change', syncKpi);
  syncKpi();
}
 // initial: підхоплюємо останній URL (міжмова навігація), потім показуємо кеш
restoreLastUrl();
updateCacheButtons();
// Міжбраузерний кейс: локального кешу нема, але є серверний (скан з іншого браузера) —
if (els.url.value.trim()) {
  try {
    const h0 = getHostFromUrl(normalizeUrl(els.url.value.trim()));
    if (h0 && !loadCacheSync(h0)) {
      loadCacheAsync(h0).then((data)=>{
        if (!data) return;
        const cur = els.url.value.trim();
        if (cur && getHostFromUrl(normalizeUrl(cur)) === h0) {
          renderCacheInfo(h0, data);
          els.btnClearCache.style.display = 'inline-flex';
          if(els.btnClearAllCache && IS_ADMIN) els.btnClearAllCache.style.display = 'inline-flex';
        }
      }).catch(()=>{});
    }
  } catch {}
}

// Перехід на іншу мову / закриття вкладки посеред скану: зберігаємо прогрес
// синхронно в localStorage (кеш спільний для UK/EN, ключ за host).
window.addEventListener('beforeunload', ()=>{
  if(state.running && state.host){
    try{ saveCache(state.host); }catch{}
  }
});

// Anti-spam: honeypot + time-trap. formTs ставиться при завантаженні сторінки,
// сервер відхиляє сабміт молодший за ~2с (бот) і будь-який із заповненим #website.
if (els.formTs && !els.formTs.value) els.formTs.value = String(Date.now());
if (els.hp) {
  // Якщо браузер автозаповнив приховане поле — очищаємо, щоб не блокувати людей.
  if (els.hp.value) els.hp.value = '';
}

// Demo preset
document.addEventListener('click', (e)=>{
  const tgt = e.target.closest('[data-demo]');
  if(tgt){
    e.preventDefault();
    els.url.value = tgt.getAttribute('data-demo');
    updateCacheButtons();
    els.url.focus();
  }
});

// Enter handling
els.url.addEventListener('keydown', (e)=>{
  if(e.key==='Enter' && !state.running){
    // let form submit
  }
});
