'use strict';
const VERSION = '1.1.11';
const CAREMI_WHATSAPP = '525647923693';
const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = cents => '$' + (Number(cents || 0) / 100).toLocaleString('es-MX', {minimumFractionDigits:2, maximumFractionDigits:2});
const cents = pesos => Math.round(Number(pesos || 0) * 100);
const pesos = c => (Number(c || 0) / 100).toFixed(2);
const today = () => new Date().toLocaleDateString('en-CA', {timeZone:'America/Mexico_City'});
const uid = () => crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
// Sheets pudo guardar el código como número sin cero inicial y la fecha
// como Date; se compara normalizado para reconocer el mismo producto/día.
const codeKey = code => { const str=String(code ?? '').trim(); return /^\d+$/.test(str) ? (str.replace(/^0+/,'') || '0') : str; };
const dateOnly = v => {
  if (!v) return '';
  const str=String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0,10);
  const d=new Date(str);
  return isNaN(d) ? str : d.toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'});
};
const ticketTitle = sale => sale.folio ? 'Ticket #' + String(sale.folio).padStart(4,'0') : 'Ticket · por sincronizar';

const store = {
  get(k, fallback=null){ try { const v = localStorage.getItem('tendex_' + k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v){ localStorage.setItem('tendex_' + k, JSON.stringify(v)); },
  remove(k){ localStorage.removeItem('tendex_' + k); }
};

let device = store.get('device', null);
if (!device || !device.deviceId || !device.installationId) {
  device = {deviceId:uid(), installationId:uid(), createdAt:new Date().toISOString()};
  store.set('device', device);
}
let authorization = store.get('license', null);
let pendingAcknowledged = false;
let connection = store.get('connection', {url:'', token:''});
let session = store.get('session', '');
let operator = store.get('operator', null);
let data = store.get('data', null);
let queue = store.get('queue', []);
let view = 'vender';
let cart = [];
let paymentMethod = 'efectivo';
let selectedOperator = null;
let entryDraft = null;
let showBulk = false;
let syncing = false;
let syncPromise = null;
let lastSyncError = '';

function saveAll(){
  store.set('connection', connection); store.set('session', session);
  store.set('operator', operator); store.set('data', data); store.set('queue', queue);
  store.set('device', device);
  if (authorization) store.set('license', authorization);
}
function rememberLicense(lic){
  if (!lic) return;
  const wasBlocked = licenseBlocked();
  authorization = lic;
  if (data) data.license = lic;
  if (licenseBlocked() && !wasBlocked) pendingAcknowledged = false;
  store.set('license', authorization);
}
function toast(msg){
  const el = $('#toast'); el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), 4200);
}
function isAdmin(){ return !!(operator && operator.admin); }
function currentLicense(){
  return authorization || (data && data.license) || null;
}
function licenseStatus(){
  const lic = currentLicense();
  return lic ? lic.status : '';
}
function licenseBlocked(){
  const lic = currentLicense();
  if (!lic) return true;
  if (typeof lic.allowed === 'boolean') {
    if (!lic.allowed) return true;
    const boundary = lic.graceUntil || lic.expiresAt;
    return !boundary || new Date(boundary) < new Date();
  }
  if (!['activa','prueba'].includes(lic.status)) return true;
  const boundary = lic.graceUntil || lic.expiresAt;
  return !boundary || new Date(boundary) < new Date();
}
function licenseReason(){
  const lic = currentLicense();
  return lic ? String(lic.reason || '') : 'sin-configurar';
}
function licenseTitle(){
  const st = licenseStatus();
  const reason = licenseReason();
  if (reason === 'sin-configurar' || reason === 'configuracion-incompleta') return 'Falta conectar Caremi';
  if (reason === 'central-no-responde') return 'No se pudo validar Caremi';
  if (reason === 'validacion-no-verificada') return 'Validación no verificada';
  if (st === 'pendiente') return 'Registro pendiente';
  if (st === 'suspendida') return 'Servicio suspendido';
  if (st === 'vencida') return 'Renueva tu servicio';
  return 'Licencia no activa';
}
function licenseMessage(){
  const st = licenseStatus();
  const reason = licenseReason();
  if (reason === 'sin-configurar') return 'El backend de Tendex todavía no tiene configurada la conexión con el Panel de Licencias Caremi. Alfredo debe completar LICENCIAS_URL, LICENCIAS_TOKEN y LICENCIAS_SIGNING_SECRET en Propiedades del script.';
  if (reason === 'configuracion-incompleta') return 'La conexión con Caremi está incompleta en el backend de Tendex. Alfredo debe revisar que existan LICENCIAS_URL, LICENCIAS_TOKEN y LICENCIAS_SIGNING_SECRET en Propiedades del script.';
  if (reason === 'central-no-responde') return 'Tendex no pudo consultar el Panel de Licencias Caremi. Revisa la conexión y pulsa Revisar de nuevo; si sigue igual, Alfredo debe verificar LICENCIAS_URL en el backend.';
  if (reason === 'validacion-no-verificada') return 'La respuesta de Caremi no se pudo verificar para este dispositivo. Alfredo debe revisar que LICENCIAS_TOKEN y LICENCIAS_SIGNING_SECRET correspondan al panel central.';
  if (st === 'pendiente') return 'Este dispositivo todavía no está registrado en Caremi. Envía este ID para activarlo; no necesitas ingresar ningún código.';
  if (st === 'suspendida') return 'El servicio de Tendex está suspendido. Contacta a Caremi para reactivarlo.';
  if (st === 'vencida') return 'Tu licencia de Tendex venció. Contacta a Caremi para renovar y seguir vendiendo.';
  return 'Tendex no tiene una licencia activa en este dispositivo. Contacta a Caremi para activarla o renovarla.';
}
function licenseExpiringSoon(){
  const lic = currentLicense();
  if (!lic || licenseBlocked() || !lic.expiresAt) return false;
  return new Date(lic.expiresAt) - new Date() <= 3 * 24 * 60 * 60 * 1000;
}
function licenseNotice(){
  if (licenseBlocked()) return licenseTitle() + ' · solo Tickets y Clientes';
  if (licenseExpiringSoon()) return 'El servicio vence pronto · contacta a Caremi';
  return '';
}
const MOVEMENT_TYPES = ['sale','entry','abono','cancelSale','cut','settings','productUpdate','stockAdjust'];
function setStatus(){
  const bar = $('#statusBar');
  if (!operator) { bar.classList.add('hidden'); return; }
  const parts = [];
  if (!navigator.onLine) parts.push('Sin internet · trabajando en el celular');
  if (queue.length) parts.push(queue.length + ' movimiento(s) por sincronizar');
  const notice = licenseNotice();
  if (notice) parts.push(notice);
  if (lastSyncError) parts.push(lastSyncError);
  const alertCount = isAdmin() ? (data?.alerts||[]).length : (data?.notifications||[]).length;
  const settingsBtn = $('#settingsBtn');
  if (settingsBtn) settingsBtn.dataset.badge = alertCount ? String(alertCount) : '';
  bar.textContent = parts.join(' · ');
  bar.className = parts.length ? (lastSyncError ? 'error' : (notice ? 'warn' : '')) : 'hidden';
  bar.id = 'statusBar';
}
async function api(action, payload={}){
  if (!connection.url || !connection.token) throw new Error('Falta conectar Tendex');
  const res = await fetch(connection.url, {
    method:'POST',
    headers:{'Content-Type':'text/plain;charset=utf-8'},
    body:JSON.stringify({token:connection.token, action, session,
      deviceId:device.deviceId, installationId:device.installationId, ...payload})
  });
  if (!res.ok) throw new Error('El servidor respondió ' + res.status);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || 'No se pudo completar');
  if (json.license) rememberLicense(json.license);
  if (json.data && json.data.license) rememberLicense(json.data.license);
  return json;
}
function queueOperation(type, payload, optimistic, options={}){
  if (licenseBlocked()) {
    toast(licenseTitle() + ' · contacta a Caremi');
    return null;
  }
  const op = {uuid:uid(), type, payload, createdAt:new Date().toISOString(), operatorId:operator.id};
  if (optimistic) optimistic(op);
  queue.push(op); saveAll(); setStatus();
  syncQueue();
  return op;
}
function mergePendingLocal(oldData, newData){
  if (!oldData || !newData || !queue.length) return newData;
  const pending = new Set(queue.map(op=>op.uuid));
  const keep = (oldList, newList, key) => {
    const have = new Set((newList||[]).map(x=>String(x[key])));
    return [...(newList||[]), ...(oldList||[]).filter(x=>pending.has(String(x[key]).replace(/-cargo$/,'')) && !have.has(String(x[key])))];
  };
  newData.sales = keep(oldData.sales, newData.sales, 'uuid');
  newData.creditMovements = keep(oldData.creditMovements, newData.creditMovements, 'uuid');
  newData.cuts = keep(oldData.cuts, newData.cuts, 'uuid');
  const haveCustomers = new Set((newData.customers||[]).map(c=>norm(c.name)));
  newData.customers = [...(newData.customers||[]),
    ...(oldData.customers||[]).filter(c=>String(c.id).startsWith('local-') && !haveCustomers.has(norm(c.name)))];
  const haveProducts = new Set((newData.products||[]).map(p=>codeKey(p.code)));
  newData.products = [...(newData.products||[]),
    ...(oldData.products||[]).filter(p=>!haveProducts.has(codeKey(p.code)) &&
      queue.some(op=>op.type==='entry' && codeKey(op.payload.code)===codeKey(p.code)))];
  return newData;
}
function syncQueue(){
  if (syncPromise) return syncPromise;
  if (!queue.length || !navigator.onLine || !session) return Promise.resolve([]);
  syncing = true;
  syncPromise = (async () => {
    let allResults = [];
    try {
      const ops = [...queue];
      const res = await api('sync', {operations:ops, lite:true});
      allResults = res.results || [];
      const done = new Set(allResults.filter(r=>r.ok).map(r=>r.uuid));
      const errors = allResults.filter(r=>!r.ok);
      queue = queue.filter(op=>!done.has(op.uuid));
      if (res.data) { const old=data; data = mergePendingLocal(old, res.data); operator = data.operator; }
      else {
        // Sync ligero: aplicar folios/resultados sobre la UI optimista sin
        // recargar todo el bootstrap tras cada operación.
        allResults.filter(r=>r.ok && r.folio).forEach(r=>{
          const sale=(data?.sales||[]).find(x=>x.uuid===r.uuid);
          if (sale) sale.folio=r.folio;
        });
        if (errors.length) setTimeout(()=>refresh(), 0);
        else scheduleBackgroundRefresh();
      }
      lastSyncError = errors.length ? errors[0].error : '';
      if (errors.length) toast(errors[0].error);
      saveAll(); render();
    } catch (e) {
      lastSyncError = 'No se pudo sincronizar';
    } finally {
      syncing = false; syncPromise = null; setStatus();
    }
    return allResults;
  })();
  return syncPromise;
}
let backgroundRefreshTimer = null;
function scheduleBackgroundRefresh(){
  if (backgroundRefreshTimer) return;
  backgroundRefreshTimer = setTimeout(()=>{ backgroundRefreshTimer=null; refresh(); }, 20000);
}
async function refresh(forceLicenseRefresh=false){
  if (!navigator.onLine || !session) return;
  try {
    const res = await api('bootstrap', {forceLicenseRefresh});
    const old=data; data = mergePendingLocal(old, res.data); operator = data.operator; lastSyncError = '';
    saveAll(); render();
  } catch(e) {
    if (/Sesión/.test(e.message)) logout(false);
    else lastSyncError = 'No se pudo actualizar';
  }
  setStatus();
}
function logout(clearConnection=false){
  session = ''; operator = null; pendingAcknowledged = false;
  if (clearConnection) connection = {url:'', token:''};
  saveAll(); render();
}
function productByCode(code){ return (data?.products || []).find(p => codeKey(p.code) === codeKey(code)); }
function customerById(id){ return (data?.customers || []).find(c => String(c.id) === String(id)); }
function activePayments(){
  const p = data?.config?.payments || {efectivo:true,tarjeta:true,transferencia:true,fiado:true};
  return Object.keys(p).filter(k => p[k]);
}
function paymentLabel(m){ return {efectivo:'Efectivo',tarjeta:'Tarjeta',transferencia:'Transferencia',fiado:'Fiado'}[m] || m; }
function dateLabel(iso){
  const d = new Date(iso + (String(iso).length === 10 ? 'T12:00:00' : ''));
  return d.toLocaleDateString('es-MX', {weekday:'short', day:'numeric', month:'short', year:'numeric'});
}
function reportFor(date){
  const sales = (data?.sales || []).filter(s => dateOnly(s.date) === date && s.status !== 'cancelada');
  const direct = {efectivo:0,tarjeta:0,transferencia:0,fiado:0};
  const byOperator = {};
  sales.forEach(s => {
    direct[s.paymentMethod] = (direct[s.paymentMethod] || 0) + s.totalCents;
    byOperator[s.operatorName] = (byOperator[s.operatorName] || 0) + s.totalCents;
  });
  const creditPayments = {efectivo:0,tarjeta:0,transferencia:0};
  (data?.creditMovements || []).forEach(m => {
    if (dateOnly(m.date) === date && ['abono','liquidacion'].includes(m.type) && creditPayments[m.paymentMethod] != null) {
      creditPayments[m.paymentMethod] += m.amountCents;
    }
  });
  const received = {
    efectivo:direct.efectivo + creditPayments.efectivo,
    tarjeta:direct.tarjeta + creditPayments.tarjeta,
    transferencia:direct.transferencia + creditPayments.transferencia
  };
  return {
    date, totalSoldCents:sales.reduce((a,s)=>a+s.totalCents,0), salesCount:sales.length,
    cancelledCount:(data?.sales || []).filter(s=>dateOnly(s.date)===date && s.status==='cancelada').length,
    direct, creditPayments, received,
    receivedTotalCents:received.efectivo + received.tarjeta + received.transferencia,
    creditNewCents:direct.fiado,
    creditPendingCents:(data?.customers || []).reduce((a,c)=>a+Math.max(0,c.balanceCents),0),
    byOperator
  };
}

function render(){
  $('#app').classList.remove('hidden');
  const logged = !!(operator && data);
  const blocked = licenseBlocked();
  if (blocked && !['tickets','fiado'].includes(view)) view = 'tickets';
  $('#topbar').classList.toggle('hidden', !logged);
  $('#bottomNav').classList.toggle('hidden', !logged);
  $('#carsusBtn').classList.toggle('hidden', !logged);
  $('#settingsBtn').classList.toggle('hidden', blocked);
  $('#syncBtn').classList.toggle('hidden', blocked);
  $('#bottomNav').classList.toggle('restricted', blocked);
  if (logged) $('#operatorName').textContent = operator.name;
  $$('#bottomNav button').forEach(b => {
    const allowedView = !blocked || ['tickets','fiado'].includes(b.dataset.view);
    b.classList.toggle('active', b.dataset.view === view);
    b.classList.toggle('hidden', !allowedView);
    b.hidden = !allowedView;
    b.setAttribute('aria-hidden', String(!allowedView));
    if (!allowedView) b.tabIndex = -1; else b.removeAttribute('tabindex');
  });
  setStatus();
  if (!connection.url || !connection.token) return renderConnection();
  if (blocked && !pendingAcknowledged) return renderPendingRegistration(logged);
  if (!logged) return renderLogin();
  ({vender:renderSale, productos:renderProducts, entradas:renderEntry, fiado:renderCredit,
    tickets:renderTickets, corte:renderCut, ajustes:renderSettings}[view] || renderSale)();
  if (blocked) prependLicenseBanner();
}
function prependLicenseBanner(){
  const waText = 'Hola Caremi, necesito activar o renovar Tendex de Miscelánea La Nueva. ID de dispositivo: ' + device.deviceId;
  $('#main').insertAdjacentHTML('afterbegin', `
    <section class="card license-banner" role="alert">
      <h2>${licenseTitle()}</h2>
      <p>${licenseMessage()}</p>
      <p class="muted">Por ahora solo puedes consultar Tickets y Clientes.</p>
      <p class="muted">Estado devuelto: ${esc(licenseStatus() || 'sin licencia')} · ${esc(licenseReason() || 'sin diagnóstico')}</p>
      <div class="row">
        <a class="btn" href="https://wa.me/${CAREMI_WHATSAPP}?text=${encodeURIComponent(waText)}" target="_blank" rel="noopener">Contactar a Caremi</a>
        <button class="btn secondary" id="recheckLicenseBanner">Revisar de nuevo</button>
      </div>
    </section>`);
  $('#recheckLicenseBanner').onclick = recheckLicense;
}
async function recheckLicense(){
  try {
    if (session) await refresh(true);
    else {
      const res = await api('operators', {forceLicenseRefresh:true});
      store.set('operators_cache', res.operators);
    }
    if (!licenseBlocked()) pendingAcknowledged = false;
    render();
    if (licenseBlocked()) toast(licenseTitle());
  } catch(e) { toast(e.message); }
}
async function copyText(text){
  try { await navigator.clipboard.writeText(text); toast('ID copiado'); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('ID copiado'); } catch { toast(text); }
    ta.remove();
  }
}
function renderPendingRegistration(logged){
  $('#topbar').classList.add('hidden');
  $('#bottomNav').classList.add('hidden');
  $('#carsusBtn').classList.add('hidden');
  const waText = 'Hola Caremi, necesito activar o renovar Tendex de Miscelánea La Nueva. '
    + 'ID de dispositivo: ' + device.deviceId;
  $('#main').innerHTML = `
    <section class="login-wrap card">
      <img class="login-logo" src="assets/tendex-logo.jpg" alt="Tendex — Tu tienda en orden">
      <h1>${licenseTitle()}</h1>
      <p>${licenseMessage()}</p>
      <p class="muted">Por ahora solo puedes consultar Tickets y Clientes.</p>
      <p class="muted">Estado devuelto: ${esc(licenseStatus() || 'sin licencia')} · ${esc(licenseReason() || 'sin diagnóstico')}</p>
      <label>ID de dispositivo</label>
      <div class="device-id">${esc(device.deviceId)}</div>
      <p><button class="btn secondary block" id="copyDeviceId">Copiar ID</button></p>
      <p><a class="btn block" href="https://wa.me/${CAREMI_WHATSAPP}?text=${encodeURIComponent(waText)}" target="_blank" rel="noopener">Enviar por WhatsApp a Caremi</a></p>
      <p><button class="btn ghost block" id="recheckLicense">Revisar de nuevo</button></p>
      <button class="btn ghost block" id="pendingConsult">${logged ? 'Consultar la tienda' : 'Entrar a consultar'}</button>
      <div class="footer-credit">Caremi Sistems Technology</div>
    </section>`;
  $('#copyDeviceId').onclick = () => copyText(device.deviceId);
  $('#pendingConsult').onclick = () => { pendingAcknowledged = true; view = 'tickets'; render(); };
  $('#recheckLicense').onclick = recheckLicense;
}
function renderConnection(){
  $('#main').innerHTML = `
    <section class="login-wrap card">
      <img class="login-logo" src="assets/tendex-logo.jpg" alt="Tendex — Tu tienda en orden">
      <h1>Conectar Tendex</h1>
      <label>URL de Apps Script</label>
      <input id="connUrl" inputmode="url" autocomplete="off" placeholder="https://script.google.com/macros/s/.../exec">
      <label>Token</label>
      <input id="connToken" type="password" autocomplete="off">
      <p><button class="btn block" id="connectBtn">Conectar</button></p>
      <div class="footer-credit">Caremi Sistems Technology</div>
    </section>`;
  $('#connectBtn').onclick = async () => {
    connection = {url:$('#connUrl').value.trim(), token:$('#connToken').value.trim()};
    try {
      const res = await api('operators');
      store.set('operators_cache', res.operators);
      pendingAcknowledged = false;
      saveAll(); render();
    } catch(e) { toast(e.message); }
  };
}
function renderLogin(){
  const ops = data?.operators || store.get('operators_cache', [
    {id:'op-jose',name:'José'},{id:'op-alejandra',name:'Alejandra'},{id:'op-fernanda',name:'Fernanda'}
  ]);
  if (!selectedOperator && ops.length) selectedOperator = ops[0].id;
  $('#main').innerHTML = `
    <section class="login-wrap card">
      <img class="login-logo" src="assets/tendex-logo.jpg" alt="Tendex — Tu tienda en orden">
      <div class="operator-grid">
        ${ops.map(op => `<button class="operator ${op.id===selectedOperator?'active':''}" data-op="${esc(op.id)}">${esc(op.name)}</button>`).join('')}
      </div>
      <label>Clave</label>
      <input id="pin" type="password" inputmode="numeric" autocomplete="current-password">
      <p><button class="btn block" id="loginBtn">Entrar</button></p>
      <button class="btn ghost block" id="changeConnection">Cambiar conexión</button>
      <div class="footer-credit">Caremi Sistems Technology</div>
    </section>`;
  $$('.operator').forEach(b => b.onclick = () => { selectedOperator = b.dataset.op; renderLogin(); });
  $('#changeConnection').onclick = () => logout(true);
  $('#loginBtn').onclick = async () => {
    try {
      const res = await api('login', {operatorId:selectedOperator, pin:$('#pin').value});
      session = res.session; operator = res.operator; data = res.data;
      if (licenseBlocked()) pendingAcknowledged = false;
      store.set('operators_cache', data.operators);
      saveAll(); view = licenseBlocked() ? 'tickets' : 'vender'; render(); syncQueue();
    } catch(e) {
      if (!navigator.onLine && data && operator && operator.id === selectedOperator) render();
      else toast(e.message);
    }
  };
}

function renderSale(){
  const quick = (data.products || []).filter(p => p.quick);
  const total = cart.reduce((a,i)=>a+Math.round(i.priceCents*i.quantity),0);
  if (!activePayments().includes(paymentMethod)) paymentMethod = activePayments()[0] || 'efectivo';
  $('#main').innerHTML = `
    <h1>Vender</h1>
    <section class="card">
      <div class="row">
        <input id="saleSearch" placeholder="Código o nombre" autocomplete="off">
        <button class="btn" id="scanSale">Escanear</button>
      </div>
      <button class="btn block" id="bulkBtn" style="margin-top:.8rem">A granel</button>
      <div id="bulkPanel" class="${showBulk?'':'hidden'}" style="margin-top:.8rem">
        ${(data.products||[]).filter(p=>p.bulk).length ? `<div class="quick-grid">${(data.products||[]).filter(p=>p.bulk).map(p=>`<button class="quick" data-add="${esc(p.code)}"><strong>${esc(p.name)}</strong>${money(p.salePriceCents)} / kg · ${p.stock} kg</button>`).join('')}</div>` : '<p class="muted">Todavía no hay productos a granel. Da entrada con “Producto sin código / a granel”.</p>'}
      </div>
      <div id="saleResults" class="list" style="margin-top:.8rem"></div>
      ${quick.length ? `<h3 style="margin-top:1rem">Botones rápidos</h3><div class="quick-grid">
        ${quick.map(p=>`<button class="quick" data-add="${esc(p.code)}"><strong>${esc(p.name)}</strong>${money(p.salePriceCents)} · ${p.stock} ${esc(p.unit)}</button>`).join('')}
      </div>` : ''}
    </section>
    <section class="card">
      <h2>Cuenta</h2>
      ${cart.length ? cart.map((i,idx)=>`
        <div class="cart-line">
          <div><strong>${esc(i.name)}</strong><div class="muted">${money(i.priceCents)} ${i.bulk?'/ kg':''}</div></div>
          <div class="qty">
            <button data-dec="${idx}">−</button><button class="qty-edit" data-editqty="${idx}"><strong>${i.bulk ? Math.round(i.quantity*1000)+' g' : i.quantity}</strong></button><button data-inc="${idx}">+</button>
          </div>
          <strong>${money(Math.round(i.priceCents*i.quantity))}</strong>
        </div>`).join('') : '<p class="muted">Sin productos.</p>'}
      <div class="row" style="align-items:end;margin-top:1rem">
        <div><div class="muted">Total</div><div class="big-money">${money(total)}</div></div>
      </div>
      <div class="payment-grid">
        ${activePayments().map(m=>`<button class="payment ${m===paymentMethod?'active':''}" data-pay="${m}">${paymentLabel(m)}</button>`).join('')}
      </div>
      ${paymentMethod==='fiado' ? `
        <label>Cliente</label>
        <input id="creditCustomer" list="customersList" autocomplete="off">
        <datalist id="customersList">${(data.customers||[]).map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist>
        <div id="creditWarning" class="muted" style="margin-top:.5rem"></div>` : ''}
      <p><button class="btn block" id="checkout" ${!cart.length || licenseBlocked()?'disabled':''}>Cobrar ${money(total)}</button></p>
    </section>`;
  const search = $('#saleSearch');
  search.oninput = () => {
    const q = norm(search.value);
    const results = q ? data.products.filter(p => norm(p.code).includes(q) || norm(p.name).includes(q)).slice(0,20) : [];
    $('#saleResults').innerHTML = results.map(p=>`
      <div class="item"><div><strong>${esc(p.name)}</strong><div class="muted">${String(p.code).startsWith('SIN-') ? 'Sin código' : esc(p.code)} · ${p.stock} ${esc(p.unit)}</div></div>
      <button class="btn secondary" data-add="${esc(p.code)}">${money(p.salePriceCents)}</button></div>`).join('');
    bindAddButtons();
  };
  search.onkeydown = e => {
    if (e.key !== 'Enter') return;
    const p = productByCode(search.value.trim());
    if (p) { addToCart(p); search.value=''; }
  };
  $('#bulkBtn').onclick = () => { showBulk = !showBulk; renderSale(); };
  $('#scanSale').onclick = () => scanBarcode(code => {
    const p = productByCode(code);
    if (p) addToCart(p); else toast('Producto no encontrado: ' + code);
  });
  $$('[data-pay]').forEach(b => b.onclick = () => { paymentMethod = b.dataset.pay; renderSale(); });
  $$('[data-inc]').forEach(b => b.onclick = () => { cart[+b.dataset.inc].quantity = roundQty(cart[+b.dataset.inc].quantity + (cart[+b.dataset.inc].bulk ? .1 : 1)); renderSale(); });
  $$('[data-dec]').forEach(b => b.onclick = () => {
    const i = +b.dataset.dec;
    cart[i].quantity = roundQty(cart[i].quantity - (cart[i].bulk ? .1 : 1));
    if (cart[i].quantity <= 0) cart.splice(i,1);
    renderSale();
  });
  $$('[data-editqty]').forEach(b => b.onclick = () => {
    const i = +b.dataset.editqty; const item = cart[i]; if (!item) return;
    if (!item.bulk) return;
    openModal('Ajustar peso', `
      <p><strong>${esc(item.name)}</strong> · ${money(item.priceCents)} / kg</p>
      <div class="quick-grid">
        <button class="quick" data-egrams="100">100 g</button>
        <button class="quick" data-egrams="250">250 g</button>
        <button class="quick" data-egrams="500">500 g</button>
        <button class="quick" data-egrams="1000">1 kg</button>
      </div>
      <label>Gramos exactos</label><input id="editGrams" type="number" min="1" step="1" value="${Math.round(item.quantity*1000)}">
      <p class="muted" id="editTotal"></p>
      <p><button class="btn block" id="editQtySave">Guardar peso</button></p>`);
    const upd=()=>{ const g=Number($('#editGrams').value); $('#editTotal').textContent=g>0?'Total: '+money(Math.round(item.priceCents*g/1000)):''; };
    $$('[data-egrams]').forEach(x=>x.onclick=()=>{ $('#editGrams').value=x.dataset.egrams; upd(); });
    $('#editGrams').oninput=upd; upd();
    $('#editQtySave').onclick=()=>{ const g=Number($('#editGrams').value); if(!(g>0)) return toast('Cantidad no válida'); item.quantity=roundQty(g/1000); closeModal(); renderSale(); };
  });
  const cc = $('#creditCustomer');
  if (cc) cc.oninput = () => {
    const c = (data.customers||[]).find(x=>norm(x.name)===norm(cc.value));
    $('#creditWarning').innerHTML = c && c.balanceCents > 0
      ? `<span class="badge amber">Ya debe ${money(c.balanceCents)}</span>` : '';
  };
  $('#checkout').onclick = checkout;
  bindAddButtons();
}
function bindAddButtons(){ $$('[data-add]').forEach(b => b.onclick = () => addToCart(productByCode(b.dataset.add))); }
function roundQty(n){ return Math.round(n*1000)/1000; }
function addToCart(p){
  if (!p) return;
  if (p.bulk) {
    openModal('Cantidad a granel', `
      <p><strong>${esc(p.name)}</strong> · ${money(p.salePriceCents)} / kg</p>
      <div class="quick-grid">
        <button class="quick" data-grams="100">100 g</button>
        <button class="quick" data-grams="250">250 g</button>
        <button class="quick" data-grams="500">500 g</button>
        <button class="quick" data-grams="1000">1 kg</button>
      </div>
      <label>Gramos</label><input id="bulkGrams" type="number" min="1" step="1" value="100">
      <p class="muted" id="bulkTotal"></p>
      <p><button class="btn block" id="bulkAdd">Agregar</button></p>`);
    const updBulk = () => { const g=Number($('#bulkGrams').value); $('#bulkTotal').textContent = g>0 ? 'Total: ' + money(Math.round(p.salePriceCents*g/1000)) : ''; };
    $$('[data-grams]').forEach(b=>b.onclick=()=>{ $('#bulkGrams').value=b.dataset.grams; updBulk(); });
    $('#bulkGrams').oninput = updBulk; updBulk();
    $('#bulkAdd').onclick = () => {
      const grams = Number($('#bulkGrams').value);
      if (!(grams > 0)) return toast('Cantidad no válida');
      pushCart(p, roundQty(grams/1000)); closeModal(); renderSale();
    };
  } else { pushCart(p, 1); renderSale(); }
}
function pushCart(p, qty){
  const found = cart.find(i=>i.code===p.code);
  if (found) found.quantity = roundQty(found.quantity + qty);
  else cart.push({code:p.code,name:p.name,priceCents:p.salePriceCents,quantity:qty,bulk:p.bulk,unit:p.unit});
}
async function checkout(){
  const total = cart.reduce((a,i)=>a+Math.round(i.priceCents*i.quantity),0);
  const customerName = paymentMethod === 'fiado' ? $('#creditCustomer').value.trim() : '';
  if (paymentMethod === 'fiado' && !customerName) return toast('Falta el cliente');
  const existing = (data.customers||[]).find(c=>norm(c.name)===norm(customerName));
  const limit = data.config.creditLimitCents;
  if (paymentMethod === 'fiado' && limit != null && (existing?.balanceCents || 0) + total > limit) {
    return toast('Se rebasa el límite de fiado');
  }
  const items = cart.map(i=>({code:i.code,quantity:i.quantity}));
  let localSale = null;
  const op = queueOperation('sale', {
    date:today(), paymentMethod, customerName, customerId:existing?.id || '', items
  }, queued => {
    localSale = {
      uuid:queued.uuid, folio:0, date:today(), createdAt:queued.createdAt,
      operatorId:operator.id, operatorName:operator.name, customer:customerName,
      paymentMethod, totalCents:total, status:'activa',
      items:cart.map(i=>({code:i.code,name:i.name,quantity:i.quantity,priceCents:i.priceCents,amountCents:Math.round(i.priceCents*i.quantity)}))
    };
    data.sales.push(localSale);
    cart.forEach(i=>{ const p=productByCode(i.code); if(p) p.stock = roundQty(p.stock - i.quantity); });
    if (paymentMethod === 'fiado') {
      let c = existing;
      if (!c) { c = {id:'local-'+queued.uuid,name:customerName,phone:'',balanceCents:0}; data.customers.push(c); }
      const prev = c.balanceCents; c.balanceCents += total;
      data.creditMovements.push({uuid:queued.uuid+'-cargo',date:today(),createdAt:queued.createdAt,customerId:c.id,customerName:c.name,type:'cargo',amountCents:total,paymentMethod:'fiado',operatorName:operator.name,saleUuid:queued.uuid,previousBalanceCents:prev,newBalanceCents:c.balanceCents,note:''});
    }
  });
  if (!op) return;
  cart = [];
  if (navigator.onLine) {
    await syncQueue();
    localSale = (data.sales || []).find(s => s.uuid === op.uuid) || localSale;
    const resultSale = (data.sales || []).find(s => s.uuid === op.uuid);
    if (resultSale && resultSale.folio) localSale = resultSale;
  }
  renderSale();
  showTicket(localSale);
}

function expiryBadge(p){
  if (!p.refrigerated || !p.expiry) return '';
  const days = Math.ceil((new Date(p.expiry+'T12:00:00') - new Date(today()+'T12:00:00'))/86400000);
  if (days < 0) return '<span class="badge red">Caducó</span>';
  if (days <= data.config.expiryWarningDays) return `<span class="badge amber">Caduca en ${days} día(s)</span>`;
  return '';
}
function renderProducts(){
  $('#main').innerHTML = `
    <h1>Productos</h1>
    <section class="card">
      <input id="productSearch" placeholder="Código o nombre" autocomplete="off">
      <div class="muted" style="margin-top:.6rem">${data.products.length} producto(s)</div>
    </section>
    <section class="card"><div id="productList" class="list"></div></section>`;
  const draw = () => {
    const q = norm($('#productSearch').value);
    const list = data.products.filter(p=>!q || norm(p.code).includes(q) || norm(p.name).includes(q)).slice(0,200);
    $('#productList').innerHTML = list.length ? list.map(p=>`
      <div class="item">
        <div>
          <strong>${esc(p.name)}</strong> ${expiryBadge(p)}
          ${p.stock <= data.config.lowStockThreshold ? '<span class="badge amber">Existencias bajas</span>' : ''}
          <div class="muted">${String(p.code).startsWith('SIN-') ? 'Sin código' : esc(p.code)} · ${p.stock} ${esc(p.unit)} · Venta ${money(p.salePriceCents)}</div>
          <div>Precio actual de compra: <strong>${p.purchasePriceCents == null ? 'Pendiente' : money(p.purchasePriceCents)}</strong></div>
        </div>
        <div class="row" style="flex:0 0 auto">
          ${isAdmin()
            ? `<button class="btn secondary" data-edit-product="${esc(p.code)}">Ajustar</button>`
            : `<button class="btn secondary" data-provider="${esc(p.code)}">El proveedor cambió el precio</button>
               <button class="btn ghost" data-notify="${esc(p.code)}">Avisar a Alejandra</button>`}
        </div>
      </div>`).join('') : '<p class="muted">Sin productos.</p>';
    $$('[data-edit-product]').forEach(b=>b.onclick=()=>editProduct(productByCode(b.dataset.editProduct)));
    $$('[data-provider]').forEach(b=>b.onclick=()=>providerChanged(productByCode(b.dataset.provider)));
    $$('[data-notify]').forEach(b=>b.onclick=()=>notifyAlejandra(productByCode(b.dataset.notify)));
  };
  $('#productSearch').oninput = draw;
  draw();
}
function providerChanged(p){
  openModal('El proveedor cambió el precio', `
    <p><strong>${esc(p.name)}</strong></p>
    <p>Precio actual de compra: <strong>${p.purchasePriceCents == null ? 'Pendiente' : money(p.purchasePriceCents)}</strong></p>
    <label>Nuevo precio de compra</label>
    <input id="proposedPurchase" type="number" min="0" step="0.01">
    <p><button class="btn block" id="notifyBtn">Avisar a Alejandra</button></p>`);
  $('#notifyBtn').onclick = () => {
    queueOperation('notifyPrice', {code:p.code, proposedPurchasePriceCents:cents($('#proposedPurchase').value)});
    closeModal(); toast('Aviso registrado');
  };
}
function notifyAlejandra(p){
  queueOperation('notifyPrice', {code:p.code});
  toast('Aviso registrado');
}
function editProduct(p){
  openModal('Ajustar producto', `
    <label>Nombre</label><input id="epName" value="${esc(p.name)}">
    <div class="grid two">
      <div><label>Precio de venta</label><input id="epSale" type="number" min="0" step="0.01" value="${pesos(p.salePriceCents)}"></div>
      <div><label>Precio de compra</label><input id="epPurchase" type="number" min="0" step="0.01" value="${p.purchasePriceCents==null?'':pesos(p.purchasePriceCents)}"></div>
    </div>
    <div class="switch-row"><span>Botón rápido</span><input id="epQuick" type="checkbox" ${p.quick?'checked':''}></div>
    <div class="switch-row"><span>Granel / peso</span><input id="epBulk" type="checkbox" ${p.bulk?'checked':''}></div>
    <div class="switch-row"><span>Refrigerado</span><input id="epRefrigerated" type="checkbox" ${p.refrigerated?'checked':''}></div>
    <label>Caducidad próxima</label><input id="epExpiry" type="date" value="${esc(p.expiry || '')}">
    <p><button class="btn block" id="epSave" ${licenseBlocked() ? 'disabled' : ''}>Guardar</button></p>
    <hr style="border-color:var(--line)">
    <h3>Existencias: ${p.stock} ${esc(p.unit)}</h3>
    <div class="grid two">
      <div><label>Ajuste (+ / −)</label><input id="stockQty" type="number" step="0.001"></div>
      <div><label>Motivo</label><input id="stockReason" placeholder="Merma, daño, conteo..."></div>
    </div>
    <p><button class="btn secondary block" id="stockSave" ${licenseBlocked() ? 'disabled' : ''}>Registrar ajuste</button></p>`);
  $('#epSave').onclick = () => {
    const payload = {
      code:p.code, name:$('#epName').value.trim(), salePriceCents:cents($('#epSale').value),
      purchasePriceCents:$('#epPurchase').value === '' ? null : cents($('#epPurchase').value),
      quick:$('#epQuick').checked, bulk:$('#epBulk').checked,
      refrigerated:$('#epRefrigerated').checked, expiry:$('#epExpiry').value
    };
    queueOperation('productUpdate', payload, () => Object.assign(p, {
      name:payload.name, salePriceCents:payload.salePriceCents, purchasePriceCents:payload.purchasePriceCents,
      quick:payload.quick, bulk:payload.bulk, unit:payload.bulk?'kg':'pieza',
      refrigerated:payload.refrigerated, expiry:payload.expiry
    }));
    closeModal(); renderProducts();
  };
  $('#stockSave').onclick = () => {
    const quantity = Number($('#stockQty').value), reason = $('#stockReason').value.trim();
    if (!quantity || !reason) return toast('Falta cantidad o motivo');
    queueOperation('stockAdjust', {code:p.code, quantity, reason}, () => { p.stock = roundQty(p.stock + quantity); });
    closeModal(); renderProducts();
  };
}

function renderEntry(){
  if (!entryDraft) {
    $('#main').innerHTML = `
      <h1>Entradas</h1>
      <section class="card">
        <button class="btn block" id="scanEntry">Escanear código de barras</button>
        <label>Código</label>
        <div class="row"><input id="entryCode" autocomplete="off"><button class="btn secondary" id="entryContinue">Continuar</button></div>
        <button class="btn secondary block" id="noCodeEntry">Producto sin código / a granel</button>
        ${noCodeProducts().length ? `<h3>Sin código ya registrados</h3><div class="list">${noCodeProducts().map(p=>`<button class="item" data-nocode="${esc(p.code)}"><span><strong>${esc(p.name)}</strong><span class="muted"> · ${p.stock} ${esc(p.unit)}</span></span><span>Entrada</span></button>`).join('')}</div>` : ''}
      </section>`;
    $('#scanEntry').onclick = () => scanBarcode(code => { entryDraft = draftFromCode(code); renderEntry(); });
    $('#entryContinue').onclick = () => {
      const code = $('#entryCode').value.trim();
      if (!code) return toast('Falta el código');
      entryDraft = draftFromCode(code); renderEntry();
    };
    $('#noCodeEntry').onclick = () => { entryDraft = draftNoCode(); renderEntry(); };
    document.querySelectorAll('[data-nocode]').forEach(b=>b.onclick=()=>{ entryDraft = draftFromCode(b.dataset.nocode); renderEntry(); });
    return;
  }
  const p = entryDraft;
  const existing = productByCode(p.code);
  $('#main').innerHTML = `
    <h1>Entrada</h1>
    <section class="card">
      <div class="muted">${String(p.code).startsWith('SIN-') ? 'Sin código de barras' : esc(p.code)}${existing ? ' · Existencias: ' + existing.stock + ' ' + esc(existing.unit) : ' · Producto nuevo'}</div>
      <label>Nombre</label><input id="enName" value="${esc(p.name)}">
      <div class="grid two">
        <div><label>${p.bulk ? 'Kilos de la entrada' : 'Unidades'}</label><input id="enUnits" type="number" min="0.001" step="0.001" value="${p.units || ''}"></div>
        <div><label>Proveedor</label><input id="enSupplier" value="${esc(p.supplier || '')}"></div>
        <div><label>Precio de venta</label><input id="enSale" type="number" min="0" step="0.01" value="${p.salePriceCents==null?'':pesos(p.salePriceCents)}"></div>
        <div><label>Precio de compra</label><input id="enPurchase" type="number" min="0" step="0.01" value="${p.purchasePriceCents==null?'':pesos(p.purchasePriceCents)}"></div>
      </div>
      ${existing ? `<p>Precio actual de compra: <strong>${existing.purchasePriceCents==null?'Pendiente':money(existing.purchasePriceCents)}</strong></p>` : ''}
      <div class="switch-row"><span>Granel / peso</span><input id="enBulk" type="checkbox" ${p.bulk?'checked':''}></div>
      <div class="switch-row"><span>Botón rápido</span><input id="enQuick" type="checkbox" ${p.quick?'checked':''}></div>
      <div class="switch-row"><span>Refrigerado</span><input id="enRefrigerated" type="checkbox" ${p.refrigerated?'checked':''}></div>
      <div id="expiryWrap" class="${p.refrigerated?'':'hidden'}">
        <label>Caducidad</label><input id="enExpiry" type="date" value="${esc(p.expiry || '')}">
      </div>
      <p><button class="btn block" id="enSave" ${licenseBlocked()?'disabled':''}>Guardar entrada</button></p>
      <button class="btn ghost block" id="enCancel">Cancelar</button>
    </section>`;
  $('#enRefrigerated').onchange = e => $('#expiryWrap').classList.toggle('hidden', !e.target.checked);
  $('#enCancel').onclick = () => { entryDraft = null; renderEntry(); };
  $('#enSave').onclick = async () => {
    const payload = {
      date:today(), code:p.code, name:$('#enName').value.trim(), units:Number($('#enUnits').value),
      supplier:$('#enSupplier').value.trim(),
      salePriceCents:$('#enSale').value === '' ? null : cents($('#enSale').value),
      purchasePriceCents:$('#enPurchase').value === '' ? null : cents($('#enPurchase').value),
      bulk:$('#enBulk').checked, quick:$('#enQuick').checked,
      refrigerated:$('#enRefrigerated').checked, expiry:$('#enExpiry').value
    };
    if (!payload.name || !(payload.units > 0)) return toast('Falta nombre o unidades');
    const sameName = String(payload.code).startsWith('SIN-') ? (data.products||[]).find(x=>String(x.code).startsWith('SIN-') && norm(x.name)===norm(payload.name)) : null;
    const effectiveExisting = existing || sameName;
    if (sameName) payload.code = sameName.code;
    if (!effectiveExisting && payload.salePriceCents == null) return toast('Falta el precio de venta');
    if (payload.refrigerated && !payload.expiry) return toast('Falta la caducidad');
    queueOperation('entry', payload, () => {
      let product = productByCode(payload.code);
      if (!product) {
        product = {code:payload.code,name:payload.name,salePriceCents:payload.salePriceCents,purchasePriceCents:payload.purchasePriceCents,stock:0,unit:payload.bulk?'kg':'pieza',bulk:payload.bulk,quick:payload.quick,refrigerated:payload.refrigerated,expiry:payload.expiry};
        data.products.push(product);
      }
      product.name = payload.name;
      product.code = payload.code;
      product.supplier = payload.supplier;
      product.stock = roundQty(product.stock + payload.units);
      if (isAdmin() && payload.salePriceCents != null) product.salePriceCents = payload.salePriceCents;
      if (payload.purchasePriceCents != null) product.purchasePriceCents = payload.purchasePriceCents;
      product.bulk = payload.bulk; product.unit = payload.bulk ? 'kg' : product.unit;
      product.quick = payload.quick; product.refrigerated = payload.refrigerated;
      if (payload.expiry) product.expiry = payload.expiry;
    });
    const priceChanged = !!effectiveExisting && (
      (payload.purchasePriceCents != null && payload.purchasePriceCents !== effectiveExisting.purchasePriceCents) ||
      (payload.salePriceCents != null && payload.salePriceCents !== effectiveExisting.salePriceCents));
    entryDraft = null;
    if (navigator.onLine) await syncQueue();
    toast(priceChanged && !isAdmin() ? 'Entrada guardada · aviso de precio enviado a Alejandra'
      : payload.purchasePriceCents == null ? 'Entrada guardada · compra pendiente' : 'Entrada guardada');
    renderEntry();
  };
}
function draftFromCode(code){
  const p = productByCode(code);
  return p ? {...p, code:String(code), units:'', supplier:p.supplier || ''} : {
    code, name:'', units:'', supplier:'', salePriceCents:null, purchasePriceCents:null,
    bulk:false, quick:false, refrigerated:false, expiry:''
  };
}
function noCodeProducts(){ return (data?.products || []).filter(p => String(p.code || '').startsWith('SIN-')); }
function draftNoCode(){
  const code = 'SIN-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).slice(2,6).toUpperCase();
  return {code, name:'', units:'', supplier:'', salePriceCents:null, purchasePriceCents:null,
    bulk:true, quick:true, refrigerated:false, expiry:''};
}

function renderCredit(){
  const pending = (data.customers||[]).filter(c=>c.balanceCents>0).sort((a,b)=>b.balanceCents-a.balanceCents);
  const settled = (data.customers||[]).filter(c=>c.balanceCents<=0);
  $('#main').innerHTML = `
    <h1>Clientes</h1>
    <section class="card">
      <div class="muted">Por recibir</div>
      <div class="big-money">${money(pending.reduce((a,c)=>a+c.balanceCents,0))}</div>
    </section>
    <section class="card"><h2>Pendientes</h2><div class="list">
      ${pending.length ? pending.map(c=>`
        <div class="item"><div><strong>${esc(c.name)}</strong><div class="muted">${money(c.balanceCents)}</div></div>
        <div class="row" style="flex:0 0 auto">
          <button class="btn secondary" data-history="${esc(c.id)}">Movimientos</button>
          ${licenseBlocked() ? '' : `<button class="btn" data-abono="${esc(c.id)}">Abonar</button>`}
        </div></div>`).join('') : '<p class="muted">Sin saldos pendientes.</p>'}
    </div></section>
    ${settled.length ? `<section class="card"><h2>Al corriente</h2><div class="list">
      ${settled.map(c=>`<div class="item"><div><strong>${esc(c.name)}</strong> <span class="badge green">Liquidado</span></div>
      <button class="btn secondary" data-history="${esc(c.id)}">Movimientos</button></div>`).join('')}
    </div></section>` : ''}`;
  $$('[data-abono]').forEach(b=>b.onclick=()=>abonoModal(customerById(b.dataset.abono)));
  $$('[data-history]').forEach(b=>b.onclick=()=>creditHistory(customerById(b.dataset.history)));
}
function abonoModal(c){
  let method = 'efectivo';
  openModal('Abonar o liquidar', `
    <p><strong>${esc(c.name)}</strong> · Saldo ${money(c.balanceCents)}</p>
    <label>Monto</label><input id="abonoAmount" type="number" min="0.01" step="0.01" value="${pesos(c.balanceCents)}">
    <div class="payment-grid" style="grid-template-columns:repeat(3,1fr);margin-top:1rem">
      ${['efectivo','tarjeta','transferencia'].map(m=>`<button class="payment ${m===method?'active':''}" data-abono-pay="${m}">${paymentLabel(m)}</button>`).join('')}
    </div>
    <p><button class="btn block" id="abonoSave">Registrar pago</button></p>`);
  $$('[data-abono-pay]').forEach(b=>b.onclick=()=>{ method=b.dataset.abonoPay; $$('[data-abono-pay]').forEach(x=>x.classList.toggle('active',x===b)); });
  $('#abonoSave').onclick = async () => {
    const amount = cents($('#abonoAmount').value);
    if (!(amount > 0) || amount > c.balanceCents) return toast('Monto no válido');
    let receipt = null;
    const op = queueOperation('abono', {
      date:today(), customerId:c.id, customerName:c.name, amountCents:amount, paymentMethod:method
    }, queued => {
      const prev = c.balanceCents;
      c.balanceCents -= amount;
      receipt = {
        uuid:queued.uuid, date:today(), createdAt:queued.createdAt, customerId:c.id, customerName:c.name,
        type:c.balanceCents===0?'liquidacion':'abono', amountCents:amount, paymentMethod:method,
        operatorName:operator.name, previousBalanceCents:prev, newBalanceCents:c.balanceCents
      };
      data.creditMovements.push(receipt);
    });
    if (!op) return;
    if (navigator.onLine) await syncQueue();
    closeModal(); renderCredit(); showPaymentReceipt(receipt);
  };
}
function creditHistory(c){
  const moves = (data.creditMovements||[]).filter(m=>m.customerId===c.id).slice().reverse();
  openModal(c.name, `
    <p>Saldo: <strong>${money(c.balanceCents)}</strong> ${c.balanceCents<=0?'<span class="badge green">Liquidado</span>':''}</p>
    <div class="list">${moves.length ? moves.map(m=>`
      <div class="item"><div><strong>${m.type==='cargo'?'Cargo':m.type==='liquidacion'?'Liquidación':m.type==='abono'?'Abono':'Ajuste'}</strong>
      <div class="muted">${dateLabel(m.date)} · ${esc(m.operatorName)}${m.paymentMethod?' · '+paymentLabel(m.paymentMethod):''}</div>
      <div class="muted">Saldo: ${money(m.previousBalanceCents)} → ${money(m.newBalanceCents)}</div></div>
      <strong>${money(m.amountCents)}</strong></div>`).join('') : '<p class="muted">Sin movimientos.</p>'}</div>`);
}

function renderTickets(){
  const cutoff = new Date(today()+'T12:00:00'); cutoff.setDate(cutoff.getDate()-6);
  const recent = (data.sales||[]).filter(s=>new Date(dateOnly(s.date)+'T12:00:00')>=cutoff).slice().sort((a,b)=>(b.folio||0)-(a.folio||0) || String(b.createdAt).localeCompare(String(a.createdAt)));
  $('#main').innerHTML = `
    <h1>Tickets</h1>
    <section class="card">
      <div class="grid three">
        <div><label>Mes</label><input id="ticketMonth" type="month"></div>
        <div><label>Cliente</label><input id="ticketCustomer"></div>
        <div><label>Fecha</label><input id="ticketDate" type="date"></div>
      </div>
      <p><button class="btn secondary block" id="ticketSearch">Buscar</button></p>
    </section>
    <section class="card"><h2>Recientes</h2><div id="ticketList" class="list"></div></section>`;
  const draw = list => {
    $('#ticketList').innerHTML = list.length ? list.map(s=>`
      <div class="item"><div><strong>${ticketTitle(s)}</strong>
      ${s.status==='cancelada'?'<span class="badge red">Cancelada</span>':''}
      <div class="muted">${dateLabel(s.date)} · ${esc(s.operatorName)}${s.customer?' · '+esc(s.customer):''} · ${paymentLabel(s.paymentMethod)}</div></div>
      <div class="row" style="flex:0 0 auto"><strong>${money(s.totalCents)}</strong>
      <button class="btn secondary" data-ticket="${esc(s.uuid)}">Ver</button></div></div>`).join('')
      : '<p class="muted">Sin tickets.</p>';
    $$('[data-ticket]').forEach(b=>b.onclick=()=>{
      const sale = (data.sales||[]).find(s=>s.uuid===b.dataset.ticket) || window._ticketResults?.find(s=>s.uuid===b.dataset.ticket);
      if (sale) showTicket(sale);
    });
  };
  draw(recent);
  $('#ticketSearch').onclick = async () => {
    const filters = {month:$('#ticketMonth').value, customer:$('#ticketCustomer').value.trim(), date:$('#ticketDate').value};
    try {
      const res = await api('tickets', filters);
      window._ticketResults = res.tickets.slice().reverse();
      draw(window._ticketResults);
    } catch(e) {
      const list = (data.sales||[]).filter(s =>
        (!filters.month || dateOnly(s.date).slice(0,7)===filters.month) &&
        (!filters.date || dateOnly(s.date)===filters.date) &&
        (!filters.customer || norm(s.customer).includes(norm(filters.customer)))
      ).slice().reverse();
      window._ticketResults = list; draw(list);
    }
  };
}
function showTicket(sale){
  openModal('Ticket', `
    <div class="ticket">
      <img src="assets/logo-tienda.jpg" alt="Miscelánea La Nueva">
      <h2 style="text-align:center">${ticketTitle(sale)}</h2>
      <p style="text-align:center">${dateLabel(sale.date)}<br>Atendió ${esc(sale.operatorName)}${sale.customer?' · Cliente: '+esc(sale.customer):''}</p>
      <hr>
      ${(sale.items||[]).map(i=>`<div class="row"><span>${esc(i.name)} × ${i.quantity}</span><strong>${money(i.amountCents)}</strong></div>`).join('')}
      <hr>
      <div class="row"><strong>Total · ${paymentLabel(sale.paymentMethod)}</strong><strong>${money(sale.totalCents)}</strong></div>
      ${sale.status==='cancelada'?`<p style="color:#b42318"><strong>Venta cancelada por ${esc(sale.cancelledBy)}: ${esc(sale.cancelReason)}</strong></p>`:''}
      <p style="text-align:center">¡Gracias por su compra!<br><small>Tendex · Caremi Sistems Technology</small></p>
    </div>
    <p><button class="btn block" id="shareTicket">Enviar ticket por WhatsApp</button></p>
    ${isAdmin() && sale.status!=='cancelada' && !licenseBlocked() ? '<button class="btn danger block" id="cancelSale">Cancelar venta</button>' : ''}`);
  $('#shareTicket').onclick = async () => sharePng(await ticketPng(sale), 'ticket-' + (sale.folio || sale.uuid) + '.png');
  const cancel = $('#cancelSale');
  if (cancel) cancel.onclick = () => {
    openModal('Cancelar venta', `
      <label>Motivo</label><input id="cancelReason">
      <p><button class="btn danger block" id="cancelConfirm">Cancelar venta</button></p>`);
    $('#cancelConfirm').onclick = () => {
      const reason = $('#cancelReason').value.trim();
      if (!reason) return toast('Falta el motivo');
      queueOperation('cancelSale', {saleUuid:sale.uuid, reason}, () => {
        sale.status='cancelada'; sale.cancelledBy=operator.name; sale.cancelReason=reason;
        (sale.items||[]).forEach(i=>{ const p=productByCode(i.code); if(p) p.stock=roundQty(p.stock+i.quantity); });
        if (sale.paymentMethod==='fiado') {
          const c=(data.customers||[]).find(x=>norm(x.name)===norm(sale.customer));
          if(c) c.balanceCents=Math.max(0,c.balanceCents-sale.totalCents);
        }
      });
      closeModal(); render();
    };
  };
}
function showPaymentReceipt(m){
  openModal('Comprobante de pago', `
    <div class="ticket">
      <img src="assets/logo-tienda.jpg" alt="Miscelánea La Nueva">
      <h2 style="text-align:center">${m.newBalanceCents===0?'Cuenta liquidada':'Abono de fiado'}</h2>
      <p style="text-align:center">${dateLabel(m.date)}<br>Cliente: ${esc(m.customerName)}<br>Atendió ${esc(m.operatorName)}</p>
      <hr>
      <div class="row"><span>Saldo anterior</span><strong>${money(m.previousBalanceCents)}</strong></div>
      <div class="row"><span>Pago · ${paymentLabel(m.paymentMethod)}</span><strong>${money(m.amountCents)}</strong></div>
      <div class="row"><span>Saldo restante</span><strong>${money(m.newBalanceCents)}</strong></div>
      <p style="text-align:center"><small>Tendex · Caremi Sistems Technology</small></p>
    </div>
    <p><button class="btn block" id="shareReceipt">Enviar comprobante por WhatsApp</button></p>`);
  $('#shareReceipt').onclick = async () => sharePng(await receiptPng(m), 'comprobante-fiado.png');
}

function savedCutFor(date){
  return (data?.cuts || []).filter(c=>dateOnly(c.date)===date)
    .slice().sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||''))).pop() || null;
}
function renderCut(){
  const notifications = data.notifications || [];
  const date = renderCut.date || today();
  const r = reportFor(date);
  const savedCut = savedCutFor(date);
  $('#main').innerHTML = `
    <h1>Corte</h1>
    <section class="card">
      <label>Día del corte</label><input id="cutDate" type="date" value="${date}">
      <div class="grid two" style="margin-top:1rem">
        <div class="card" style="margin:0"><div class="muted">Efectivo esperado</div><div class="money">${money(r.received.efectivo)}</div></div>
        <div class="card" style="margin:0"><div class="muted">Ventas del día</div><div class="money">${money(r.totalSoldCents)}</div><div class="muted">${r.salesCount} venta(s)</div></div>
      </div>
      <div class="grid three" style="margin-top:1rem">
        <div class="card" style="margin:0"><div class="muted">Tarjeta</div><div class="money">${money(r.received.tarjeta)}</div></div>
        <div class="card" style="margin:0"><div class="muted">Transferencia</div><div class="money">${money(r.received.transferencia)}</div></div>
        <div class="card" style="margin:0"><div class="muted">Fiado por recibir</div><div class="money">${money(r.creditPendingCents)}</div></div>
      </div>
    </section>
    <section class="card">
      <h2>Contar y cerrar</h2>
      ${savedCut ? `<p><span class="badge green">Corte guardado</span> <span class="muted">${esc(savedCut.operatorName||'')}</span></p>` : ''}
      <label>Efectivo contado en caja</label><input id="countedCash" type="number" min="0" step="0.01" value="${savedCut ? (savedCut.countedCashCents/100).toFixed(2) : '0.00'}">
      <div id="cutDifference" class="muted" style="margin-top:.6rem"></div>
      <label>Nota</label><input id="cutNote" value="${savedCut ? esc(savedCut.note||'') : ''}">
      <p><button class="btn block" id="saveCut" ${licenseBlocked()?'disabled':''}>Guardar corte</button></p>
    </section>
    ${isAdmin() && (data.alerts||[]).length ? `
    <section class="card">
      <h2>Alertas de precio</h2>
      <div class="list">
        ${(data.alerts||[]).map(a=>`<button class="item item-button" data-alert="${esc(a.id)}"><span><strong>${esc(a.message)}</strong><span class="muted block">${dateLabel(a.date)} · ${esc(a.operatorName)}</span></span><span>›</span></button>`).join('')}
      </div>
    </section>` : ''}
    ${!isAdmin() && notifications.length ? `
    <section class="card">
      <h2>Actualizaciones de precio</h2>
      <div class="list">
        ${notifications.map(n=>`<button class="item item-button" data-notification="${esc(n.id)}"><span><strong>${esc(n.message)}</strong><span class="muted block">${dateLabel(n.date)}</span></span><span>›</span></button>`).join('')}
      </div>
    </section>` : ''}
    ${isAdmin() ? `
    <section class="card">
      <h2>Reporte de ventas</h2>
      <div class="muted">Vendido el ${dateLabel(date)}</div>
      <div class="big-money">${money(r.totalSoldCents)}</div>
      <div class="list">
        <div class="item"><span>Efectivo</span><strong>${money(r.direct.efectivo)}</strong></div>
        <div class="item"><span>Tarjeta</span><strong>${money(r.direct.tarjeta)}</strong></div>
        <div class="item"><span>Transferencia</span><strong>${money(r.direct.transferencia)}</strong></div>
        <div class="item"><span>Fiado</span><strong>${money(r.direct.fiado)}</strong></div>
      </div>
      <h3 style="margin-top:1rem">Dinero recibido en realidad</h3>
      <div class="big-money positive">${money(r.receivedTotalCents)}</div>
      <div class="list">
        <div class="item"><span>En efectivo</span><strong>${money(r.received.efectivo)}</strong></div>
        <div class="item"><span>Con tarjeta</span><strong>${money(r.received.tarjeta)}</strong></div>
        <div class="item"><span>Por transferencia</span><strong>${money(r.received.transferencia)}</strong></div>
        <div class="item"><span>Abonos de fiado</span><strong>${money(r.creditPayments.efectivo+r.creditPayments.tarjeta+r.creditPayments.transferencia)}</strong></div>
      </div>
      <h3 style="margin-top:1rem">Dinero por recibir</h3>
      <div class="big-money negative">${money(r.creditPendingCents)}</div>
      ${Object.keys(r.byOperator).length ? `<h3>Ventas por operador</h3><div class="list">
        ${Object.entries(r.byOperator).map(([name,total])=>`<div class="item"><span>${esc(name)}</span><strong>${money(total)}</strong></div>`).join('')}
      </div>` : ''}
    </section>` : ''}`;
  $('#cutDate').onchange = e => { renderCut.date = e.target.value; renderCut(); };
  const updateDiff = () => {
    const diff = cents($('#countedCash').value) - r.received.efectivo;
    $('#cutDifference').innerHTML = diff === 0 ? '<span class="badge green">Caja cuadrada</span>'
      : `<span class="badge ${diff>0?'amber':'red'}">${diff>0?'Sobran':'Faltan'} ${money(Math.abs(diff))}</span>`;
  };
  $$('[data-alert]').forEach(b=>b.onclick=()=>{
    const a=(data.alerts||[]).find(x=>x.id===b.dataset.alert);
    if (a) openPriceAlert(a);
  });
  $$('[data-notification]').forEach(b=>b.onclick=()=>{
    const n = notifications.find(x=>x.id===b.dataset.notification);
    if (n) showPriceNotification(n);
  });
  $('#countedCash').oninput = updateDiff; updateDiff();
  $('#saveCut').onclick = () => {
    const countedCashCents = cents($('#countedCash').value);
    const note = $('#cutNote').value.trim();
    queueOperation('cut', {date, countedCashCents, note}, op => {
      data.cuts = [...(data.cuts||[]), {
        uuid:op.uuid, date, createdAt:op.createdAt, operatorName:operator.name,
        expectedCashCents:r.received.efectivo, countedCashCents,
        differenceCents:countedCashCents-r.received.efectivo,
        cardCents:r.received.tarjeta, transferCents:r.received.transferencia,
        creditPendingCents:r.creditPendingCents, note
      }];
    });
    renderCut();
    toast('Corte guardado');
  };
}

function renderSettings(){
  const cfg = data.config;
  const lic = data.license;
  const alerts = data.alerts || [];
  const notifications = data.notifications || [];
  const expiryAlerts = data.products.filter(p=>{
    if(!p.refrigerated || !p.expiry) return false;
    const days=Math.ceil((new Date(p.expiry+'T12:00:00')-new Date(today()+'T12:00:00'))/86400000);
    return days <= cfg.expiryWarningDays;
  });
  $('#main').innerHTML = `
    <h1>Ajustes</h1>
    <section class="card">
      <h2>${esc(operator.name)}</h2>
      <label>Clave actual</label><input id="currentPin" type="password" inputmode="numeric">
      <label>Clave nueva</label><input id="newPin" type="password" inputmode="numeric">
      <p><button class="btn secondary block" id="changePin">Cambiar mi clave</button></p>
      ${licenseBlocked() ? `<div class="muted">${licenseStatus() === 'pendiente' ? 'Registro pendiente.' : licenseStatus() === 'suspendida' ? 'Servicio suspendido.' : 'Servicio vencido.'}</div>
      <p><a class="btn block" href="https://wa.me/${CAREMI_WHATSAPP}?text=${encodeURIComponent('Hola Caremi, necesito ayuda con el servicio de Tendex de Miscelánea La Nueva. ID de dispositivo: ' + device.deviceId)}" target="_blank" rel="noopener">Contactar a Caremi</a></p>` : ''}
      <label>ID de dispositivo</label>
      <div class="device-id">${esc(device.deviceId)}</div>
      <p><button class="btn ghost block" id="copyDeviceIdSettings">Copiar ID</button></p>
    </section>
    ${isAdmin() ? `
    <section class="card">
      <h2>Alertas</h2>
      <div class="list">
        ${expiryAlerts.map(p=>`<div class="item"><span>${esc(p.name)} · caduca ${dateLabel(p.expiry)}</span>${expiryBadge(p)}</div>`).join('')}
        ${alerts.map(a=>`<button class="item item-button" data-alert="${esc(a.id)}"><span><strong>${esc(a.message)}</strong><span class="muted block">${dateLabel(a.date)} · ${esc(a.operatorName)}</span></span><span>›</span></button>`).join('')}
        ${!alerts.length && !expiryAlerts.length ? '<p class="muted">Sin alertas pendientes.</p>' : ''}
      </div>
    </section>
    <section class="card">
      <h2>Configuración del negocio</h2>
      ${['efectivo','tarjeta','transferencia','fiado'].map(m=>`
        <div class="switch-row"><span>${paymentLabel(m)}</span><input type="checkbox" id="pay-${m}" ${cfg.payments[m]?'checked':''}></div>`).join('')}
      <div class="switch-row"><span>Vender sin existencias</span><input type="checkbox" id="sellWithoutStock" ${cfg.sellWithoutStock?'checked':''}></div>
      <label>Límite de fiado por cliente</label>
      <input id="creditLimit" type="number" min="0" step="0.01" value="${cfg.creditLimitCents==null?'':pesos(cfg.creditLimitCents)}" placeholder="Sin límite">
      <div class="grid two">
        <div><label>Días de aviso de caducidad</label><input id="expiryDays" type="number" min="0" value="${cfg.expiryWarningDays}"></div>
        <div><label>Existencias bajas desde</label><input id="lowStock" type="number" min="0" step="0.001" value="${cfg.lowStockThreshold}"></div>
      </div>
      <p><button class="btn block" id="saveSettings" ${licenseBlocked() ? 'disabled' : ''}>Guardar configuración</button></p>
    </section>
    <section class="card">
      <h2>Claves</h2>
      ${(data.operators||[]).map(op=>`
        <div class="item"><strong>${esc(op.name)}</strong>
        <button class="btn secondary" data-reset-pin="${esc(op.id)}" data-name="${esc(op.name)}">Restablecer</button></div>`).join('')}
    </section>` : ''}`;
  $('#copyDeviceIdSettings').onclick = () => copyText(device.deviceId);
  $('#changePin').onclick = () => {
    queueOperation('changePin', {currentPin:$('#currentPin').value, newPin:$('#newPin').value});
    toast('Clave actualizada');
  };
  if (!isAdmin()) return;
  $$('[data-alert]').forEach(b=>b.onclick=()=>{
    const a = (data.alerts || []).find(x=>x.id===b.dataset.alert);
    if (a) openPriceAlert(a);
  });
  $('#saveSettings').onclick = () => {
    const payload = {
      payments:Object.fromEntries(['efectivo','tarjeta','transferencia','fiado'].map(m=>[m,$('#pay-'+m).checked])),
      sellWithoutStock:$('#sellWithoutStock').checked,
      creditLimitCents:$('#creditLimit').value==='' ? null : cents($('#creditLimit').value),
      expiryWarningDays:Number($('#expiryDays').value),
      lowStockThreshold:Number($('#lowStock').value)
    };
    queueOperation('settings', payload, () => Object.assign(data.config, payload));
    toast('Configuración guardada');
  };
  $$('[data-reset-pin]').forEach(b=>b.onclick=()=>{
    openModal('Restablecer clave', `
      <p><strong>${esc(b.dataset.name)}</strong></p>
      <label>Clave nueva</label><input id="resetPinValue" type="password" inputmode="numeric">
      <p><button class="btn block" id="resetPinSave">Guardar</button></p>`);
    $('#resetPinSave').onclick=()=>{
      queueOperation('resetPin', {operatorId:b.dataset.resetPin, newPin:$('#resetPinValue').value});
      closeModal(); toast('Clave restablecida');
    };
  });
}


function openPriceAlert(a){
  const p = productByCode(a.code);
  if (!p) return toast('Producto no encontrado');
  const d = a.data || {};
  const sale = d.proposedSalePriceCents != null ? d.proposedSalePriceCents : p.salePriceCents;
  const purchase = d.purchasePriceCents != null ? d.purchasePriceCents :
    (d.proposedPurchasePriceCents != null ? d.proposedPurchasePriceCents : p.purchasePriceCents);
  const entryUnits = d.units != null ? Number(d.units) : '';
  openModal('Revisar precio', `
    <p><strong>${esc(p.name)}</strong> <span class="muted">${esc(p.code)}</span></p>
    <div class="muted">${esc(a.message)} · ${dateLabel(a.date)} · ${esc(a.operatorName)}</div>
    <label>Nombre</label><input id="paName" value="${esc(p.name)}">
    <div class="grid two">
      <div><label>Precio de venta</label><input id="paSale" type="number" min="0" step="0.01" value="${pesos(sale)}"></div>
      <div><label>Precio de compra</label><input id="paPurchase" type="number" min="0" step="0.01" value="${purchase==null?'':pesos(purchase)}"></div>
      <div><label>Unidades de la entrada</label><input id="paUnits" type="number" min="0" step="0.001" value="${entryUnits}"></div>
      <div><label>Existencias actuales</label><input value="${p.stock} ${esc(p.unit)}" disabled></div>
    </div>
    <div class="switch-row"><span>Botón rápido</span><input id="paQuick" type="checkbox" ${p.quick?'checked':''}></div>
    <div class="switch-row"><span>Granel / peso</span><input id="paBulk" type="checkbox" ${p.bulk?'checked':''}></div>
    <div class="switch-row"><span>Refrigerado</span><input id="paRefrigerated" type="checkbox" ${p.refrigerated?'checked':''}></div>
    <label>Caducidad próxima</label><input id="paExpiry" type="date" value="${esc(d.expiry || p.expiry || '')}">
    <p><button class="btn block" id="paSave" ${licenseBlocked() ? 'disabled' : ''}>Guardar y resolver</button></p>
    <button class="btn ghost block" id="paResolve">Resolver sin cambios</button>`);
  const resolve = () => {
    queueOperation('resolveAlert', {alertId:a.id}, () => {
      data.alerts = (data.alerts || []).filter(x=>x.id!==a.id);
    }, {allowExpired:true});
  };
  $('#paResolve').onclick = () => { resolve(); closeModal(); renderSettings(); };
  $('#paSave').onclick = () => {
    const payload = {
      code:p.code, name:$('#paName').value.trim(), salePriceCents:cents($('#paSale').value),
      purchasePriceCents:$('#paPurchase').value === '' ? null : cents($('#paPurchase').value),
      quick:$('#paQuick').checked, bulk:$('#paBulk').checked,
      refrigerated:$('#paRefrigerated').checked, expiry:$('#paExpiry').value
    };
    if (!payload.name) return toast('Falta el nombre');
    queueOperation('productUpdate', payload, () => Object.assign(p, {
      name:payload.name, salePriceCents:payload.salePriceCents, purchasePriceCents:payload.purchasePriceCents,
      quick:payload.quick, bulk:payload.bulk, unit:payload.bulk?'kg':'pieza',
      refrigerated:payload.refrigerated, expiry:payload.expiry
    }));
    if (entryUnits !== '') {
      const nextUnits = Number($('#paUnits').value);
      const delta = roundQty(nextUnits - Number(entryUnits));
      if (delta) {
        queueOperation('stockAdjust', {code:p.code, quantity:delta, reason:'Ajuste de unidades desde alerta de precio'},
          () => { p.stock = roundQty(p.stock + delta); });
      }
    }
    resolve();
    closeModal(); renderSettings(); toast('Precio actualizado');
  };
}
function showPriceNotification(n){
  const d = n.data || {};
  const p = productByCode(n.code);
  const label = d.field === 'compra' ? 'Precio de compra' : 'Precio de venta';
  openModal('Actualización de precio', `
    <p><strong>${esc(p ? p.name : n.message)}</strong></p>
    <div class="list">
      <div class="item"><span>${label} anterior</span><strong>${d.previousPriceCents==null?'Pendiente':money(d.previousPriceCents)}</strong></div>
      <div class="item"><span>${label} actual</span><strong>${d.priceCents==null?'Pendiente':money(d.priceCents)}</strong></div>
    </div>
    <div class="muted">${dateLabel(n.date)} · ${esc(n.operatorName)}</div>
    <p><button class="btn block" id="notificationOk">Entendido</button></p>`);
  queueOperation('markNotificationRead', {notificationId:n.id}, () => {
    data.notifications = (data.notifications || []).filter(x=>x.id!==n.id);
  }, {allowExpired:true});
  $('#notificationOk').onclick = () => { closeModal(); renderCut(); };
}

function openModal(title, html){
  $('#modalRoot').innerHTML = `
    <div class="modal-backdrop" id="modalBackdrop">
      <section class="modal" role="dialog" aria-modal="true">
        <div class="modal-head"><h2>${esc(title)}</h2><button class="close" id="modalClose">×</button></div>
        ${html}
      </section>
    </div>`;
  $('#modalClose').onclick = closeModal;
  $('#modalBackdrop').onclick = e => { if (e.target.id === 'modalBackdrop') closeModal(); };
}
function closeModal(){
  if (window._scanStream) {
    window._scanStream.getTracks().forEach(t=>t.stop());
    window._scanStream = null;
  }
  $('#modalRoot').innerHTML = '';
}

async function scanBarcode(onCode){
  if (licenseBlocked()) { toast(licenseTitle() + ' · contacta a Caremi'); return; }
  openModal('Escanear', `
    <video id="scannerVideo" class="scanner" autoplay playsinline muted></video>
    <label>Código</label>
    <div class="row"><input id="manualCode" autocomplete="off"><button class="btn" id="manualCodeBtn">Usar</button></div>`);
  $('#manualCodeBtn').onclick = () => {
    const code = $('#manualCode').value.trim();
    if (!code) return;
    closeModal(); onCode(code);
  };
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('Cámara no disponible en este dispositivo');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}, audio:false});
    window._scanStream = stream;
    const video = $('#scannerVideo');
    if (!video) { stream.getTracks().forEach(t=>t.stop()); return; }
    video.srcObject = stream;
    if (!('BarcodeDetector' in window)) {
      toast('Este navegador no lee códigos; captura el código manualmente');
      return;
    }
    const detector = new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code']});
    const tick = async () => {
      if (!window._scanStream) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length && codes[0].rawValue) {
          const code = codes[0].rawValue;
          closeModal(); onCode(code); return;
        }
      } catch {}
      requestAnimationFrame(tick);
    };
    video.onloadedmetadata = () => tick();
  } catch(e) {
    toast('No se pudo abrir la cámara');
  }
}

function loadImage(src){
  return new Promise((resolve,reject)=>{
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
async function makePng(draw, height){
  const canvas = document.createElement('canvas');
  canvas.width = 900; canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = '#111111'; ctx.strokeStyle = '#999999';
  try {
    const logo = await loadImage('assets/logo-tienda.jpg');
    const w = 620, h = w * logo.height / logo.width;
    ctx.drawImage(logo, (900-w)/2, 35, w, h);
  } catch {}
  draw(ctx);
  return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
}
function canvasLine(ctx,y){ ctx.beginPath(); ctx.setLineDash([8,7]); ctx.moveTo(55,y); ctx.lineTo(845,y); ctx.stroke(); ctx.setLineDash([]); }
async function ticketPng(sale){
  const height = 620 + (sale.items||[]).length*58;
  return makePng(ctx=>{
    let y = 310;
    ctx.textAlign='center'; ctx.font='bold 44px Arial';
    ctx.fillText(ticketTitle(sale),450,y); y+=48;
    ctx.font='30px Arial'; ctx.fillStyle='#555';
    ctx.fillText(dateLabel(sale.date),450,y); y+=40;
    ctx.fillText('Atendió ' + sale.operatorName + (sale.customer ? ' · Cliente: '+sale.customer : ''),450,y); y+=35;
    ctx.fillStyle='#111'; canvasLine(ctx,y); y+=52;
    (sale.items||[]).forEach(i=>{
      ctx.textAlign='left'; ctx.font='31px Arial';
      ctx.fillText(i.name + ' × ' + i.quantity,55,y);
      ctx.textAlign='right'; ctx.font='bold 31px Arial'; ctx.fillText(money(i.amountCents),845,y);
      y+=58;
    });
    canvasLine(ctx,y); y+=58;
    ctx.textAlign='left'; ctx.font='bold 38px Arial';
    ctx.fillText('Total · ' + paymentLabel(sale.paymentMethod),55,y);
    ctx.textAlign='right'; ctx.fillText(money(sale.totalCents),845,y); y+=58;
    if (sale.status==='cancelada') {
      ctx.textAlign='center'; ctx.fillStyle='#b42318'; ctx.font='bold 29px Arial';
      ctx.fillText('Venta cancelada: ' + sale.cancelReason,450,y); y+=45; ctx.fillStyle='#111';
    }
    ctx.textAlign='center'; ctx.font='30px Arial'; ctx.fillText('¡Gracias por su compra!',450,y); y+=42;
    ctx.font='24px Arial'; ctx.fillStyle='#555'; ctx.fillText('Tendex · Caremi Sistems Technology',450,y);
  }, height);
}
async function receiptPng(m){
  return makePng(ctx=>{
    let y=310;
    ctx.textAlign='center'; ctx.font='bold 44px Arial';
    ctx.fillText(m.newBalanceCents===0?'Cuenta liquidada':'Abono de fiado',450,y); y+=50;
    ctx.font='30px Arial'; ctx.fillStyle='#555';
    ctx.fillText(dateLabel(m.date),450,y); y+=42;
    ctx.fillText('Cliente: '+m.customerName,450,y); y+=42;
    ctx.fillText('Atendió '+m.operatorName,450,y); y+=35;
    ctx.fillStyle='#111'; canvasLine(ctx,y); y+=62;
    const rows=[
      ['Saldo anterior',money(m.previousBalanceCents)],
      ['Pago · '+paymentLabel(m.paymentMethod),money(m.amountCents)],
      ['Saldo restante',money(m.newBalanceCents)]
    ];
    rows.forEach(([a,b])=>{
      ctx.textAlign='left'; ctx.font='32px Arial'; ctx.fillText(a,55,y);
      ctx.textAlign='right'; ctx.font='bold 32px Arial'; ctx.fillText(b,845,y); y+=62;
    });
    canvasLine(ctx,y); y+=55;
    ctx.textAlign='center'; ctx.font='24px Arial'; ctx.fillStyle='#555';
    ctx.fillText('Tendex · Caremi Sistems Technology',450,y);
  }, 760);
}
async function sharePng(blob, filename){
  if (!blob) return toast('No se pudo generar la imagen');
  const file = new File([blob], filename, {type:'image/png'});
  try {
    if (navigator.canShare && navigator.canShare({files:[file]})) {
      await navigator.share({files:[file]});
      return;
    }
    throw new Error('share-files-unsupported');
  } catch(e) {
    if (e && e.name === 'AbortError') return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href), 3000);
    toast('Se descargó la imagen para adjuntarla en WhatsApp');
  }
}

function openCarsus(){
  const topics = ['Vender','Productos','Entradas','Fiado','Tickets','Corte','Operadores','Otro problema'];
  let topic = view === 'vender' ? 'Vender' : topics.includes(view[0].toUpperCase()+view.slice(1)) ? view[0].toUpperCase()+view.slice(1) : 'Otro problema';
  openModal('Carsus · Ayuda', `
    <img class="carsus-modal-img" src="assets/carsus.webp" alt="Carsus, la hormiga de ayuda">
    <div class="help-topics">
      ${topics.map(t=>`<button data-topic="${t}" class="${t===topic?'active':''}">${t}</button>`).join('')}
    </div>
    <label>Describe el problema</label>
    <textarea id="helpText" rows="4" maxlength="300"></textarea>
    <p><button class="btn block" id="helpWhatsapp">Enviar por WhatsApp</button></p>`);
  $$('[data-topic]').forEach(b=>b.onclick=()=>{
    topic=b.dataset.topic;
    $$('[data-topic]').forEach(x=>x.classList.toggle('active',x===b));
  });
  $('#helpWhatsapp').onclick=()=>{
    const description = $('#helpText').value.trim();
    if (!description) return toast('Describe el problema');
    const text = `Hola, soy ${operator.name} de Miscelánea La Nueva. Tengo un problema en Tendex (${topic}): ${description}`;
    window.open('https://wa.me/' + CAREMI_WHATSAPP + '?text=' + encodeURIComponent(text), '_blank');
  };
}

function bindChrome(){
  $$('#bottomNav button').forEach(b=>b.onclick=()=>{ if (licenseBlocked() && !['tickets','fiado'].includes(b.dataset.view)) { toast(licenseTitle()); return; } view=b.dataset.view; render(); });
  $('#settingsBtn').onclick=()=>{ if (licenseBlocked()) { toast(licenseTitle()); return; } view='ajustes'; render(); };
  $('#logoutBtn').onclick=()=>logout(false);
  $('#syncBtn').onclick=async()=>{ await syncQueue(); await refresh(); };
  $('#carsusBtn').onclick=openCarsus;
  window.addEventListener('online', ()=>{ setStatus(); syncQueue(); });
  window.addEventListener('offline', setStatus);
}
async function init(){
  bindChrome();
  render();
  setTimeout(()=>$('#splash').classList.add('hidden'), 1400);
  if ('serviceWorker' in navigator) {
    try { const reg = await navigator.serviceWorker.register('sw.js'); if (reg.update) reg.update(); } catch {}
  }
  if (session && navigator.onLine) {
    await syncQueue();
    await refresh();
  }
}
document.addEventListener('DOMContentLoaded', init);
