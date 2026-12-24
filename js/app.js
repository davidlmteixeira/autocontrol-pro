import { APP_CONFIG } from './config.js';
import { getTodayISO, createId, fmtNum, fmtBRL, fmtDate, escHtml } from './core/format.js';
import { getDefaultState, recalcCurrentOdometer } from './core/state.js';
import { showToast, openModal, closeModal, openConfirmModal, applyTheme } from './core/ui.js';
import { loadLocalState, saveLocalState } from './services/db-local.js';
import { getCloudSession, cloudSignIn, cloudSignOut, cloudPushState, cloudPullState } from './services/db-cloud.js';
import { exportJsonBackup, parseJsonBackup, exportTripsCsv, exportMaintenanceCsv } from './services/backup.js';

let state = getDefaultState();
let backendName = 'IndexedDB';
let activeTab = 'dashboard';
let syncTimer = null;
let lastRemoteUpdatedAt = null;
let isPushing = false;

function ensureStateShape(s) {
  const base = getDefaultState();
  const out = Object.assign({}, base, s || {});
  out.vehicle = Object.assign({}, base.vehicle, out.vehicle || {});
  out.trips = Array.isArray(out.trips) ? out.trips : [];
  out.fuelLogs = Array.isArray(out.fuelLogs) ? out.fuelLogs : [];
  out.maintenanceItems = Array.isArray(out.maintenanceItems) ? out.maintenanceItems : [];
  out.serviceHistory = Array.isArray(out.serviceHistory) ? out.serviceHistory : [];
  if (out.activeTrip === undefined) out.activeTrip = null;
  return out;
}

function getLastFuelLog() {
  if (!state.fuelLogs.length) return null;
  return [...state.fuelLogs].sort((a, b) => (Number(b.km) || 0) - (Number(a.km) || 0))[0];
}

function getFuelStats() {
  const asc = [...state.fuelLogs].sort((a, b) => (Number(a.km) || 0) - (Number(b.km) || 0));
  const perLogMap = {};
  let lastFullIdx = -1;
  let litersSinceFull = 0;

  for (let i = 0; i < asc.length; i++) {
    const cur = asc[i];
    const curKm = Number(cur.km) || 0;
    const curL = Number(cur.liters) || 0;
    if (i > 0) {
      const prev = asc[i - 1];
      const dist = Math.max(0, curKm - (Number(prev.km) || 0));
      const refL = cur.fullTank ? curL : (Number(prev.liters) || curL);
      if (dist > 0 && refL > 0) {
        perLogMap[cur.id] = { dist, kmL: dist / refL, exact: Boolean(cur.fullTank && prev.fullTank) };
      }
    }
    if (lastFullIdx >= 0) {
      litersSinceFull += curL;
      if (cur.fullTank) {
        const fullDist = Math.max(0, curKm - (Number(asc[lastFullIdx].km) || 0));
        if (fullDist > 0 && litersSinceFull > 0) {
          perLogMap[cur.id] = { dist: fullDist, kmL: fullDist / litersSinceFull, exact: true };
        }
        lastFullIdx = i;
        litersSinceFull = 0;
      }
    } else if (cur.fullTank) {
      lastFullIdx = i;
      litersSinceFull = 0;
    }
  }

  let cycleAvgKmL = 0;
  if (asc.length >= 1) {
    const last = asc[asc.length - 1];
    const driven = Math.max(0, (Number(state.vehicle.currentOdometer) || 0) - (Number(last.km) || 0));
    const l = Number(last.liters) || 0;
    if (driven > 0 && l > 0) cycleAvgKmL = driven / l;
  }
  return { perLogMap, cycleAvgKmL };
}

function getFuelCycle() {
  const last = getLastFuelLog();
  const currentKm = Number(state.vehicle.currentOdometer) || 0;
  if (!last) return { hasFuel: false };
  const drivenKm = Math.max(0, currentKm - (Number(last.km) || 0));
  const stats = getFuelStats();
  const ls = stats.perLogMap[last.id];
  const hasLastAvg = Boolean(ls && ls.kmL > 0);
  const lastAvgKmL = hasLastAvg ? ls.kmL : stats.cycleAvgKmL;
  const liters = Number(last.liters) || 0;
  const ppl = Number(last.pricePerLiter) || 0;
  const rangeKm = hasLastAvg && liters > 0 ? liters * lastAvgKmL : 0;
  const remKm = rangeKm > 0 ? Math.max(0, rangeKm - drivenKm) : 0;
  const a1 = rangeKm > 0 ? Math.round(rangeKm * 0.85) : (Number(state.vehicle.fuelAlert1) || 90);
  const a2 = rangeKm > 0 ? Math.round(rangeKm * 0.92) : (Number(state.vehicle.fuelAlert2) || 95);
  const a3 = rangeKm > 0 ? Math.round(rangeKm) : (Number(state.vehicle.fuelAlert3) || 100);
  const rate = hasLastAvg && ppl > 0 ? ppl / lastAvgKmL : (Number(state.vehicle.costPerKm) || 0.67);
  const estCost = drivenKm * rate;
  const earnings = state.trips.filter(t => t.type === 'uber' && Number(t.kmEnd) > Number(last.km)).reduce((s, t) => s + (Number(t.earnings) || 0), 0);
  const level = drivenKm >= a3 ? 'crit' : drivenKm >= a2 ? 'high' : drivenKm >= a1 ? 'warn' : 'ok';
  return { hasFuel: true, last, drivenKm, lastAvgKmL, hasLastAvg, isExact: Boolean(ls && ls.exact), rangeKm, remKm, a1, a2, a3, rate, estCost, earnings, net: earnings - estCost, level };
}

function getMaintStatus(item) {
  const cur = Number(state.vehicle.currentOdometer) || 0;
  const last = Number(item.lastKm) || 0;
  const interval = Math.max(1, Number(item.intervalKm) || 10000);
  const alertKm = Number(state.vehicle.maintAlertKm) || 500;
  const nextDueKm = last + interval;
  const remainingKm = nextDueKm - cur;
  const pct = Math.min(100, Math.max(0, ((cur - last) / interval) * 100));
  if (remainingKm <= 0) return { item, nextDueKm, remainingKm, pct, status: 'overdue', label: 'VENCIDO' };
  if (remainingKm <= alertKm) return { item, nextDueKm, remainingKm, pct, status: 'warning', label: 'PROVIDENCIAR' };
  return { item, nextDueKm, remainingKm, pct, status: 'ok', label: 'Em dia' };
}

function updateBadges() {
  const session = getCloudSession();
  const dbBadge = document.getElementById('dbBadge');
  const cBadge = document.getElementById('cloudBadge');
  const cText = document.getElementById('cloudStatusText');
  const loginForm = document.getElementById('cloudLoginForm');
  const actions = document.getElementById('cloudActions');
  if (session && session.accessToken) {
    if (dbBadge) dbBadge.textContent = 'Nuvem ✓';
    if (cBadge) {
      cBadge.textContent = 'Conectado';
      cBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 whitespace-nowrap';
    }
    if (cText) cText.textContent = `Conectado como ${session.email || 'usuário'}`;
    if (loginForm) loginForm.classList.add('hidden');
    if (actions) actions.classList.remove('hidden');
  } else {
    if (dbBadge) dbBadge.textContent = `Local (${backendName})`;
    if (cBadge) {
      cBadge.textContent = 'Offline';
      cBadge.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap';
    }
    if (cText) cText.textContent = 'Entre com seu e-mail e senha para sincronizar celular e PC.';
    if (loginForm) loginForm.classList.remove('hidden');
    if (actions) actions.classList.add('hidden');
  }
}

async function persist(pushCloud = true) {
  backendName = await saveLocalState(state);
  updateBadges();
  if (pushCloud && getCloudSession() && navigator.onLine) {
    clearTimeout(syncTimer);
    isPushing = true;
    syncTimer = setTimeout(async () => {
      try {
        const res = await cloudPushState(state);
        if (res && !res.ok) {
          showToast(`Falha na nuvem: ${res.reason}`, 'error');
        } else {
          lastRemoteUpdatedAt = new Date().toISOString();
        }
      } catch (err) {
        showToast('Falha ao sincronizar com a nuvem.', 'error');
      } finally {
        isPushing = false;
      }
    }, 250);
  }
}

async function autoPullFromCloud() {
  if (!getCloudSession() || !navigator.onLine || isPushing) return;
  try {
    const r = await cloudPullState();
    if (!r || !r.ok || !r.data) return;
    if (r.updatedAt && r.updatedAt === lastRemoteUpdatedAt) return;
    lastRemoteUpdatedAt = r.updatedAt || lastRemoteUpdatedAt;
    state = ensureStateShape(r.data);
    await saveLocalState(state);
    renderAll();
  } catch {}
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab-view').forEach(el => el.classList.remove('active'));
  const t = document.getElementById(`tab-${tab}`);
  if (t) t.classList.add('active');
  document.querySelectorAll('.nav-btn').forEach(btn => {
    const act = btn.getAttribute('data-tab') === tab;
    btn.className = `nav-btn px-3.5 py-2 rounded-xl text-sm font-semibold whitespace-nowrap ${act ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'}`;
  });
  document.querySelectorAll('.mob-nav-btn').forEach(btn => {
    const act = btn.getAttribute('data-tab') === tab;
    btn.className = `mob-nav-btn flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold transition-colors ${act ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60' : 'text-slate-500 dark:text-slate-400'}`;
  });
  renderAll();
}

function syncTripUI() {
  const mode = document.getElementById('tripMode').value || 'start';
  const type = document.getElementById('tripType').value || 'uber';
  const isEdit = Boolean(document.getElementById('tripEditId').value);
  const act = 'border-blue-600 bg-blue-600 text-white';
  const inact = 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300';
  document.getElementById('tripModeWrap').classList.toggle('hidden', isEdit);
  document.getElementById('tripModeStartBtn').className = `py-2 rounded-xl text-xs font-semibold border ${mode === 'start' ? act : inact}`;
  document.getElementById('tripModeCompleteBtn').className = `py-2 rounded-xl text-xs font-semibold border ${mode === 'complete' ? act : inact}`;
  document.getElementById('tripTypeUberBtn').className = `py-2 rounded-xl text-xs sm:text-sm font-semibold border ${type === 'uber' ? act : inact}`;
  document.getElementById('tripTypePersonalBtn').className = `py-2 rounded-xl text-xs sm:text-sm font-semibold border ${type === 'pessoal' ? 'border-violet-600 bg-violet-600 text-white' : inact}`;
  const isStart = mode === 'start' && !isEdit;
  document.getElementById('tripKmEndWrap').classList.toggle('hidden', isStart);
  document.getElementById('tripKmEnd').required = !isStart;
  document.getElementById('tripKmGrid').className = isStart ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-2 gap-3';
  document.getElementById('tripUberFields').classList.toggle('hidden', isStart || type !== 'uber');
  document.getElementById('tripSubmitBtn').textContent = isEdit ? 'Atualizar' : (isStart ? 'Iniciar saída' : 'Salvar Registro');
  updateKmStartHint();
}

function updateKmStartHint() {
  const hint = document.getElementById('tripKmStartHint');
  const inp = document.getElementById('tripKmStart');
  const editId = document.getElementById('tripEditId').value;
  const lastKm = Number(state.vehicle.currentOdometer) || 0;
  if (!hint || !inp) return;
  if (editId || lastKm <= 0) {
    hint.textContent = lastKm > 0 ? `Último registrado: ${fmtNum(lastKm)} km` : '';
    return;
  }
  const typed = Number(inp.value);
  if (inp.value !== '' && Number.isFinite(typed) && typed !== lastKm) {
    const diff = Number((typed - lastKm).toFixed(1));
    hint.textContent = `Último: ${fmtNum(lastKm)} km (diferença ${diff > 0 ? '+' : ''}${fmtNum(diff)} km — pedirá motivo)`;
    hint.className = 'text-[11px] font-semibold text-amber-600 dark:text-amber-400 mt-1';
  } else {
    hint.textContent = `Último KM registrado: ${fmtNum(lastKm)} km`;
    hint.className = 'text-[11px] text-emerald-600 dark:text-emerald-400 mt-1';
  }
}

function resetTripForm(type = 'uber') {
  document.getElementById('tripEditId').value = '';
  document.getElementById('tripMode').value = 'start';
  document.getElementById('tripType').value = type;
  document.getElementById('tripFormTitle').textContent = 'Novo Registro de KM';
  document.getElementById('tripCancelEditBtn').classList.add('hidden');
  document.getElementById('tripDate').value = getTodayISO();
  document.getElementById('tripKmStart').value = state.vehicle.currentOdometer || '';
  document.getElementById('tripKmEnd').value = '';
  document.getElementById('tripEarnings').value = '';
  document.getElementById('tripCostPerKm').value = state.vehicle.costPerKm || 0.67;
  document.getElementById('tripNote').value = '';
  syncTripUI();
}

function resetFuelForm() {
  document.getElementById('fuelEditId').value = '';
  document.getElementById('fuelFormTitle').textContent = 'Registrar Abastecimento';
  document.getElementById('fuelSubmitBtn').textContent = 'Salvar Abastecimento';
  document.getElementById('fuelCancelEditBtn').classList.add('hidden');
  document.getElementById('fuelDate').value = getTodayISO();
  document.getElementById('fuelKm').value = state.vehicle.currentOdometer || '';
  document.getElementById('fuelTotal').value = '';
  const lf = getLastFuelLog();
  document.getElementById('fuelPrice').value = lf ? lf.pricePerLiter : '5.99';
  document.getElementById('fuelStation').value = '';
  document.getElementById('fuelFullTank').checked = false;
  updateFuelPreview();
}

function updateFuelPreview() {
  const total = Number(document.getElementById('fuelTotal').value) || 0;
  const price = Number(document.getElementById('fuelPrice').value) || 0;
  const km = Number(document.getElementById('fuelKm').value) || 0;
  const liters = price > 0 ? total / price : 0;
  document.getElementById('prevLiters').textContent = `${fmtNum(liters, 2)} L`;
  const last = getLastFuelLog();
  if (last && km > Number(last.km) && liters > 0) {
    document.getElementById('prevAvg').textContent = `~${fmtNum((km - Number(last.km)) / liters, 2)} km/L`;
  } else {
    document.getElementById('prevAvg').textContent = '—';
  }
}

function renderAll() {
  document.getElementById('headerSub').textContent = `${state.vehicle.name} • ${fmtNum(state.vehicle.currentOdometer)} km`;
  const statuses = state.maintenanceItems.map(getMaintStatus).sort((a, b) => a.remainingKm - b.remainingKm);
  const overdue = statuses.filter(m => m.status === 'overdue');
  const warning = statuses.filter(m => m.status === 'warning');

  // Alert banner (hidden on maintenance tab)
  const alertEl = document.getElementById('alertBanner');
  if (activeTab === 'maintenance' || (!overdue.length && !warning.length)) {
    alertEl.classList.add('hidden');
    alertEl.innerHTML = '';
  } else {
    const isCrit = overdue.length > 0;
    const top = overdue[0] || warning[0];
    const msg = isCrit
      ? `${overdue.length} manutenção(ões) VENCIDA(S)! Mais urgente: ${top.item.name} (${fmtNum(Math.abs(top.remainingKm))} km atrasado).`
      : `${warning.length} manutenção(ões) próxima(s)! ${top.item.name} (faltam ${fmtNum(top.remainingKm)} km).`;
    alertEl.className = `rounded-2xl p-3.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${isCrit ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200' : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'}`;
    alertEl.innerHTML = `
      <div class="text-xs sm:text-sm font-medium">${escHtml(msg)}</div>
      <div class="flex gap-2 shrink-0 flex-wrap">
        <button type="button" data-action="complete-maint" data-id="${escHtml(top.item.id)}" class="px-3.5 py-2 rounded-xl text-xs font-bold text-white whitespace-nowrap ${isCrit ? 'bg-rose-600' : 'bg-amber-600'}">Providenciar Agora</button>
        <button type="button" data-action="go-maintenance" class="px-3 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap ${isCrit ? 'border-rose-300 dark:border-rose-700' : 'border-amber-300 dark:border-amber-700'}">Ver todas</button>
      </div>
    `;
  }

  // Active trip banner
  const activeEl = document.getElementById('activeTripBanner');
  if (!state.activeTrip) {
    activeEl.classList.add('hidden');
    activeEl.innerHTML = '';
  } else {
    const a = state.activeTrip;
    const isU = a.type === 'uber';
    activeEl.className = `rounded-2xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${isU ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800' : 'bg-violet-50 dark:bg-violet-950/40 border-violet-200 dark:border-violet-800'}`;
    activeEl.innerHTML = `
      <div class="min-w-0">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold text-white ${isU ? 'bg-blue-600' : 'bg-violet-600'}">Trajeto em andamento • ${isU ? 'Uber' : 'Pessoal'}</span>
        <div class="font-extrabold text-sm sm:text-base mt-1 tabular-nums">Saída: ${fmtNum(a.kmStart)} km <span class="text-xs font-normal text-slate-500">(${fmtDate(a.date)}${a.startTime ? ' ' + a.startTime : ''})</span></div>
        ${a.note ? `<div class="text-xs text-slate-500 truncate">${escHtml(a.note)}</div>` : ''}
      </div>
      <div class="flex gap-2 shrink-0 flex-wrap">
        <button type="button" data-action="finish-active" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold whitespace-nowrap">Finalizar chegada</button>
        <button type="button" data-action="cancel-active" class="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold whitespace-nowrap">Cancelar</button>
      </div>
    `;
  }

  // Dashboard KPIs
  const uberKm = state.trips.filter(t => t.type === 'uber').reduce((s, t) => s + (Number(t.km) || 0), 0);
  const persKm = state.trips.filter(t => t.type === 'pessoal').reduce((s, t) => s + (Number(t.km) || 0), 0);
  const uberProfit = state.trips.filter(t => t.type === 'uber').reduce((s, t) => s + (Number(t.profit) || 0), 0);
  const fc = getFuelCycle();
  document.getElementById('dashKpis').innerHTML = `
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm">
      <div class="text-[11px] text-slate-500 font-medium">Odômetro</div>
      <div class="text-lg sm:text-2xl font-extrabold tabular-nums mt-0.5">${fmtNum(state.vehicle.currentOdometer)} <span class="text-xs font-semibold text-slate-400">km</span></div>
    </div>
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm">
      <div class="text-[11px] text-slate-500 font-medium">Uber / Pessoal</div>
      <div class="text-lg sm:text-2xl font-extrabold tabular-nums mt-0.5 text-blue-600 dark:text-blue-400">${fmtNum(uberKm)} <span class="text-xs text-slate-400">/ ${fmtNum(persKm)}</span></div>
    </div>
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm">
      <div class="text-[11px] text-slate-500 font-medium">Lucro Uber</div>
      <div class="text-lg sm:text-2xl font-extrabold tabular-nums mt-0.5 text-emerald-600 dark:text-emerald-400">${fmtBRL(uberProfit)}</div>
    </div>
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm">
      <div class="text-[11px] text-slate-500 font-medium">Média Últ. Abast.</div>
      <div class="text-lg sm:text-2xl font-extrabold tabular-nums mt-0.5 text-emerald-600 dark:text-emerald-400">${fc.hasFuel && fc.lastAvgKmL > 0 ? `${fmtNum(fc.lastAvgKmL, 1)} <span class="text-xs">km/L</span>` : '—'}</div>
    </div>
  `;

  // Dashboard Maintenance
  document.getElementById('dashMaintList').innerHTML = statuses.slice(0, 4).map(m => {
    const badge = m.status === 'overdue' ? 'bg-rose-600 text-white' : m.status === 'warning' ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300';
    const bar = m.status === 'overdue' ? 'bg-rose-500' : m.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500';
    return `
      <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 space-y-1.5">
        <div class="flex items-start justify-between gap-2">
          <div class="text-xs sm:text-sm font-semibold leading-snug">${escHtml(m.item.name)}</div>
          <span class="shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold ${badge}">${m.label}</span>
        </div>
        <div class="text-[11px] text-slate-500 tabular-nums">Vence em ${fmtNum(m.nextDueKm)} km • ${m.remainingKm <= 0 ? `Atrasado ${fmtNum(Math.abs(m.remainingKm))} km` : `Faltam ${fmtNum(m.remainingKm)} km`}</div>
        <div class="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${bar}" style="width:${m.pct.toFixed(0)}%"></div></div>
      </div>
    `;
  }).join('') || '<p class="text-xs text-slate-500">Nenhuma regra cadastrada.</p>';

  // Dashboard Fuel Card
  const fuelEl = document.getElementById('dashFuelCard');
  if (!fc.hasFuel) {
    fuelEl.innerHTML = '<p class="text-xs text-slate-500">Registre um abastecimento para acompanhar a autonomia.</p>';
  } else {
    const pct = Math.min(100, (fc.drivenKm / Math.max(1, fc.a3)) * 100);
    const bar = fc.level === 'crit' ? 'bg-rose-500' : fc.level === 'high' ? 'bg-orange-500' : fc.level === 'warn' ? 'bg-amber-500' : 'bg-emerald-500';
    fuelEl.innerHTML = `
      <div class="flex items-baseline justify-between tabular-nums">
        <span class="text-2xl font-extrabold">${fmtNum(fc.drivenKm)} <span class="text-xs font-semibold text-slate-400">km</span></span>
        <span class="text-xs text-slate-500">Último: ${fmtNum(fc.last.km)} km</span>
      </div>
      <div class="h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${bar}" style="width:${pct.toFixed(0)}%"></div></div>
      <div class="text-[11px] text-slate-500 flex justify-between gap-2 tabular-nums">
        <span>${fc.rangeKm > 0 ? `Autonomia ~${fmtNum(fc.rangeKm, 0)} km (restam ~${fmtNum(fc.remKm, 0)} km)` : `Alertas: ${fc.a1} / ${fc.a2} / ${fc.a3} km`}</span>
        <span class="shrink-0">${fmtDate(fc.last.date)}</span>
      </div>
      <div class="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs tabular-nums">
        <div class="flex justify-between"><span class="text-slate-500">Média último abast.:</span><b class="text-emerald-600">${fc.lastAvgKmL > 0 ? `${fmtNum(fc.lastAvgKmL, 1)} km/L${fc.hasLastAvg ? (fc.isExact ? '' : ' (est.)') : ' (parc.)'}` : '—'}</b></div>
        <div class="flex justify-between"><span class="text-slate-500">Custo (${fmtBRL(fc.rate)}/km):</span><b class="text-rose-600">${fmtBRL(fc.estCost)}</b></div>
        <div class="flex justify-between"><span class="text-slate-500">Ganhos Uber ciclo:</span><b class="text-blue-600">${fmtBRL(fc.earnings)}</b></div>
        <div class="flex justify-between pt-1 border-t border-slate-100 dark:border-slate-800"><span class="text-slate-500">Resultado:</span><b class="${fc.net >= 0 ? 'text-emerald-600' : 'text-rose-600'}">${fmtBRL(fc.net)}</b></div>
      </div>
    `;
  }

  // Dashboard recent trips
  const recent = [...state.trips].sort((a, b) => String(b.date).localeCompare(String(a.date)) || (Number(b.kmEnd) - Number(a.kmEnd))).slice(0, 5);
  document.getElementById('dashRecentTrips').innerHTML = recent.map(t => `
    <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
      <div class="min-w-0">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase ${t.type === 'uber' ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300' : 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300'}">${t.type === 'uber' ? 'Uber' : 'Pessoal'}</span>
          <span class="text-xs font-bold tabular-nums">${fmtNum(t.kmStart)} → ${fmtNum(t.kmEnd)} km</span>
        </div>
        <div class="text-[11px] text-slate-500 truncate mt-0.5">${fmtDate(t.date)} • ${fmtNum(t.km)} km${t.note ? ' • ' + escHtml(t.note) : ''}</div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        ${t.type === 'uber' ? `<span class="text-xs font-bold text-emerald-600 tabular-nums">${fmtBRL(t.profit)}</span>` : ''}
        <button type="button" data-action="delete-trip" data-id="${escHtml(t.id)}" class="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 text-[11px] font-semibold">Excluir</button>
      </div>
    </div>
  `).join('') || '<p class="text-xs text-slate-500 text-center py-3">Nenhum registro ainda.</p>';

  // Trips tab (mobile-first cards)
  const filter = document.getElementById('tripFilter').value || 'all';
  const trips = state.trips.filter(t => filter === 'all' || t.type === filter).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (Number(b.kmEnd) - Number(a.kmEnd)));
  const totalKm = trips.reduce((s, t) => s + (Number(t.km) || 0), 0);
  document.getElementById('tripsSummary').textContent = `${trips.length} registro(s) • ${fmtNum(totalKm)} km`;
  document.getElementById('tripsList').innerHTML = trips.map(t => `
    <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase ${t.type === 'uber' ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300' : 'bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300'}">${t.type === 'uber' ? 'Uber' : 'Pessoal'}</span>
          <span class="text-xs text-slate-500">${fmtDate(t.date)}</span>
        </div>
        <span class="text-sm font-extrabold tabular-nums">${fmtNum(t.km)} km</span>
      </div>
      <div class="text-xs font-semibold tabular-nums">${fmtNum(t.kmStart)} → ${fmtNum(t.kmEnd)} km</div>
      ${t.note ? `<p class="text-xs text-slate-500">${escHtml(t.note)}</p>` : ''}
      ${t.kmDiffReason ? `<p class="text-[11px] font-semibold text-amber-600 dark:text-amber-400">Ajuste saída (${t.kmDiff > 0 ? '+' : ''}${fmtNum(t.kmDiff)} km): ${escHtml(t.kmDiffReason)}</p>` : ''}
      ${t.type === 'uber' ? `
        <div class="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px] tabular-nums">
          <div><div class="text-slate-400">Bruto</div><b>${fmtBRL(t.earnings)}</b></div>
          <div><div class="text-slate-400">Custo</div><b class="text-rose-600">${fmtBRL(t.cost)}</b></div>
          <div class="text-right"><div class="text-slate-400">Lucro</div><b class="text-emerald-600">${fmtBRL(t.profit)}</b></div>
        </div>
      ` : ''}
      <div class="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
        <button type="button" data-action="edit-trip" data-id="${escHtml(t.id)}" class="py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold">Editar</button>
        <button type="button" data-action="delete-trip" data-id="${escHtml(t.id)}" class="py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-semibold">Excluir</button>
      </div>
    </div>
  `).join('') || '<p class="text-xs text-slate-500 text-center py-6">Nenhum registro de KM.</p>';

  // Fuel tab (mobile-first cards)
  const fs = getFuelStats();
  const fuels = [...state.fuelLogs].sort((a, b) => String(b.date).localeCompare(String(a.date)) || (Number(b.km) - Number(a.km)));
  document.getElementById('fuelList').innerHTML = fuels.map(f => {
    const st = fs.perLogMap[f.id];
    return `
      <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="font-bold text-sm">${escHtml(f.fuelType)} ${f.fullTank ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">Cheio</span>' : ''}</div>
            <div class="text-[11px] text-slate-500">${fmtDate(f.date)} • ${escHtml(f.payment)}${f.station ? ' • ' + escHtml(f.station) : ''}</div>
          </div>
          <div class="text-right tabular-nums">
            <div class="font-extrabold text-sm">${fmtBRL(f.totalValue)}</div>
            <div class="text-[11px] text-slate-500">${fmtNum(f.liters, 2)} L</div>
          </div>
        </div>
        <div class="flex justify-between text-xs pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 tabular-nums">
          <span class="font-semibold">KM: ${fmtNum(f.km)}</span>
          <span class="font-bold ${st ? (st.exact ? 'text-emerald-600' : 'text-amber-600') : 'text-slate-400'}">${st ? `${fmtNum(st.kmL, 2)} km/L${st.exact ? '' : ' (est.)'}` : `${fmtBRL(f.pricePerLiter)}/L`}</span>
        </div>
        <div class="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
          <button type="button" data-action="edit-fuel" data-id="${escHtml(f.id)}" class="py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold">Editar</button>
          <button type="button" data-action="delete-fuel" data-id="${escHtml(f.id)}" class="py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-semibold">Excluir</button>
        </div>
      </div>
    `;
  }).join('') || '<p class="text-xs text-slate-500 text-center py-6">Nenhum abastecimento ainda.</p>';

  // Maintenance tab
  document.getElementById('maintGrid').innerHTML = statuses.map(m => {
    const badge = m.status === 'overdue' ? 'bg-rose-600 text-white' : m.status === 'warning' ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300';
    const bar = m.status === 'overdue' ? 'bg-rose-500' : m.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500';
    return `
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-[10px] uppercase font-bold text-slate-400">${escHtml(m.item.category || 'Geral')}</div>
            <h3 class="font-bold text-sm leading-snug">${escHtml(m.item.name)}</h3>
          </div>
          <span class="shrink-0 whitespace-nowrap px-2.5 py-0.5 rounded-full text-[10px] font-bold ${badge}">${m.label}</span>
        </div>
        <div class="text-xs text-slate-500 tabular-nums space-y-0.5">
          <div>Última: ${fmtNum(m.item.lastKm)} km (${fmtDate(m.item.lastDate)}) • a cada ${fmtNum(m.item.intervalKm)} km</div>
          ${(() => {
            const lastSrv = [...state.serviceHistory].filter(x => x.ruleId === m.item.id).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
            if (lastSrv) return `<div>Último valor: <b class="text-emerald-600 dark:text-emerald-400">${fmtBRL(lastSrv.cost)}</b>${lastSrv.place ? ` (${escHtml(lastSrv.place)})` : ''}</div>`;
            return Number(m.item.estimatedCost) > 0 ? `<div>Valor estimado: <b class="text-blue-600 dark:text-blue-400">${fmtBRL(m.item.estimatedCost)}</b></div>` : '';
          })()}
          <div class="font-bold text-slate-800 dark:text-slate-100">Vence em ${fmtNum(m.nextDueKm)} km • ${m.remainingKm <= 0 ? `Atrasado ${fmtNum(Math.abs(m.remainingKm))} km` : `Faltam ${fmtNum(m.remainingKm)} km`}</div>
        </div>
        <div class="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${bar}" style="width:${m.pct.toFixed(0)}%"></div></div>
        <div class="flex gap-2 flex-wrap pt-2 border-t border-slate-100 dark:border-slate-800">
          <button type="button" data-action="complete-maint" data-id="${escHtml(m.item.id)}" class="flex-1 min-w-[110px] py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold">Realizada</button>
          <button type="button" data-action="edit-maint" data-id="${escHtml(m.item.id)}" class="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold">Editar</button>
          <button type="button" data-action="delete-maint" data-id="${escHtml(m.item.id)}" class="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-semibold">Excluir</button>
        </div>
      </div>
    `;
  }).join('') || '<p class="text-xs text-slate-500">Nenhuma manutenção cadastrada.</p>';

  // Service history cards
  const hist = [...state.serviceHistory].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const totalSrvCost = hist.reduce((acc, x) => acc + (Number(x.cost) || 0), 0);
  const totalSrvBar = hist.length ? `<div class="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs flex justify-between tabular-nums"><span>${hist.length} serviço(s) no histórico</span><b>Total: ${fmtBRL(totalSrvCost)}</b></div>` : '';
  document.getElementById('serviceHistoryList').innerHTML = totalSrvBar + hist.map(h => `
    <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="font-bold text-sm">${escHtml(h.name)}</div>
          <div class="text-[11px] text-slate-500">${fmtDate(h.date)} • ${fmtNum(h.km)} km${h.place ? ' • ' + escHtml(h.place) : ''}</div>
        </div>
        <span class="font-extrabold text-sm tabular-nums">${fmtBRL(h.cost)}</span>
      </div>
      ${h.notes ? `<p class="text-[11px] text-slate-500">${escHtml(h.notes)}</p>` : ''}
      <button type="button" data-action="delete-history" data-id="${escHtml(h.id)}" class="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-600 text-xs font-semibold">Excluir</button>
    </div>
  `).join('') || '<p class="text-xs text-slate-500 text-center py-4">Nenhum serviço realizado.</p>';

  updateBadges();
  if (window.lucide) window.lucide.createIcons();
}

function openConfirmKmDiffModal({ lastKm, kmStart, label, onConfirm }) {
  const diff = Number((kmStart - lastKm).toFixed(1));
  openModal('Confirmar diferença de KM', `
    <form id="kmDiffForm" class="space-y-3">
      <div class="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs space-y-1 tabular-nums">
        <div class="flex justify-between"><span>Último registrado:</span><b>${fmtNum(lastKm)} km</b></div>
        <div class="flex justify-between"><span>Informado:</span><b>${fmtNum(kmStart)} km</b></div>
        <div class="flex justify-between"><span>Diferença:</span><b class="text-amber-700">${diff > 0 ? '+' : ''}${fmtNum(diff)} km</b></div>
      </div>
      <textarea id="kmDiffReason" rows="3" required placeholder="Motivo obrigatório da diferença (ex.: ajuste pelo painel, ida ao mercado não marcada)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"></textarea>
      <div class="flex gap-2">
        <button type="submit" class="flex-1 py-2.5 rounded-xl bg-amber-600 text-white text-sm font-bold">${escHtml(label)}</button>
        <button type="button" data-action="close-modal" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-semibold">Voltar</button>
      </div>
    </form>
  `);
  document.getElementById('kmDiffForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = document.getElementById('kmDiffReason').value.trim();
    if (!reason) return;
    closeModal();
    await onConfirm(diff, reason);
  });
}

function openFinishActiveModal() {
  const a = state.activeTrip;
  if (!a) return;
  const isU = a.type === 'uber';
  openModal('Finalizar chegada', `
    <form id="finForm" class="space-y-3">
      <div class="text-xs text-slate-500">Saída: <b>${fmtNum(a.kmStart)} km</b> (${fmtDate(a.date)})</div>
      <div>
        <label class="block text-xs font-semibold text-slate-500 mb-1">KM de Chegada</label>
        <input id="finKmEnd" type="number" step="0.1" min="${a.kmStart + 0.1}" required class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
      </div>
      ${isU ? `<div><label class="block text-xs font-semibold text-slate-500 mb-1">Ganho Bruto Uber (R$)</label><input id="finEarn" type="number" step="0.01" min="0" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>` : ''}
      <div><label class="block text-xs font-semibold text-slate-500 mb-1">Observação</label><input id="finNote" type="text" value="${escHtml(a.note || '')}" class="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold">Salvar chegada</button>
    </form>
  `);
  document.getElementById('finForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kmEnd = Number(document.getElementById('finKmEnd').value);
    if (!Number.isFinite(kmEnd) || kmEnd <= a.kmStart) return showToast('KM final deve ser maior que o de saída.', 'error');
    const km = Number((kmEnd - a.kmStart).toFixed(1));
    const earnings = isU ? Math.max(0, Number(document.getElementById('finEarn').value) || 0) : 0;
    const costPerKm = isU ? (Number(a.costPerKm) || Number(state.vehicle.costPerKm) || 0.67) : 0;
    const cost = isU ? Number((km * costPerKm).toFixed(2)) : 0;
    const profit = isU ? Number((earnings - cost).toFixed(2)) : 0;
    state.trips.push({ id: createId('trip'), date: a.date, type: a.type, kmStart: a.kmStart, kmEnd, km, earnings, costPerKm, cost, profit, note: document.getElementById('finNote').value.trim(), kmDiff: a.kmDiff || 0, kmDiffReason: a.kmDiffReason || '' });
    state.activeTrip = null;
    recalcCurrentOdometer(state, kmEnd);
    await persist();
    closeModal();
    renderAll();
    showToast(`Chegada salva: ${fmtNum(km)} km!`);
  });
}

function openMaintRuleModal(id = null) {
  const r = id ? state.maintenanceItems.find(x => x.id === id) : null;
  openModal(r ? 'Editar Regra' : 'Nova Regra de Manutenção', `
    <form id="mRuleForm" class="space-y-3">
      <input id="mrName" required placeholder="Nome (ex.: Troca de óleo)" value="${escHtml(r?.name || '')}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
      <input id="mrCat" placeholder="Categoria (Motor, Freios...)" value="${escHtml(r?.category || 'Geral')}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
      <div class="grid grid-cols-2 gap-3">
        <div><label class="text-[11px] text-slate-500">Última troca (KM)</label><input id="mrLastKm" type="number" required value="${r ? r.lastKm : (state.vehicle.currentOdometer || 0)}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
        <div><label class="text-[11px] text-slate-500">Intervalo (KM)</label><input id="mrInt" type="number" required value="${r ? r.intervalKm : 10000}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      </div>
      <div><label class="text-[11px] text-slate-500">Valor / Custo estimado do serviço (R$)</label><input id="mrCost" type="number" step="0.01" min="0" placeholder="0,00" value="${r && r.estimatedCost ? r.estimatedCost : ''}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Salvar</button>
    </form>
  `);
  document.getElementById('mRuleForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rec = { id: r ? r.id : createId('m'), name: document.getElementById('mrName').value.trim(), category: document.getElementById('mrCat').value.trim() || 'Geral', lastKm: Number(document.getElementById('mrLastKm').value), lastDate: r ? r.lastDate : getTodayISO(), intervalKm: Number(document.getElementById('mrInt').value), estimatedCost: Math.max(0, Number(document.getElementById('mrCost').value) || 0) };
    if (r) Object.assign(r, rec); else state.maintenanceItems.push(rec);
    await persist();
    closeModal();
    renderAll();
    showToast('Regra salva!');
  });
}

function openCompleteMaintModal(id) {
  const r = state.maintenanceItems.find(x => x.id === id);
  if (!r) return;
  openModal(`Registrar: ${r.name}`, `
    <form id="cmForm" class="space-y-3">
      <div class="grid grid-cols-2 gap-3">
        <div><label class="text-[11px] text-slate-500">Data</label><input id="cmDate" type="date" value="${getTodayISO()}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
        <div><label class="text-[11px] text-slate-500">KM</label><input id="cmKm" type="number" required value="${state.vehicle.currentOdometer || r.lastKm}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="text-[11px] text-slate-500">Custo (R$)</label><input id="cmCost" type="number" step="0.01" min="0" value="${r.estimatedCost || 0}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
        <div><label class="text-[11px] text-slate-500">Oficina / Local</label><input id="cmPlace" type="text" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      </div>
      <input id="cmNotes" placeholder="Observações (opcional)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
      <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold">Confirmar Realizada</button>
    </form>
  `);
  document.getElementById('cmForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const km = Number(document.getElementById('cmKm').value);
    const date = document.getElementById('cmDate').value || getTodayISO();
    const cost = Math.max(0, Number(document.getElementById('cmCost').value) || 0);
    r.lastKm = km;
    r.lastDate = date;
    state.serviceHistory.push({ id: createId('srv'), ruleId: r.id, name: r.name, date, km, cost, place: document.getElementById('cmPlace').value.trim(), notes: document.getElementById('cmNotes').value.trim() });
    recalcCurrentOdometer(state, km);
    await persist();
    closeModal();
    renderAll();
    showToast('Manutenção registrada!');
  });
}

function openVehicleSettingsModal() {
  openModal('Veículo e Alertas', `
    <form id="vehForm" class="space-y-3">
      <div><label class="text-[11px] text-slate-500">Nome do veículo</label><input id="vName" required value="${escHtml(state.vehicle.name || '')}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="text-[11px] text-slate-500">Odômetro atual (km)</label><input id="vOdo" type="number" step="0.1" required value="${state.vehicle.currentOdometer || 0}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
        <div><label class="text-[11px] text-slate-500">Custo/km Uber (R$)</label><input id="vCpk" type="number" step="0.01" required value="${state.vehicle.costPerKm || 0.67}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      </div>
      <div><label class="text-[11px] text-slate-500">Alerta de manutenção faltando (km)</label><input id="vAlert" type="number" required value="${state.vehicle.maintAlertKm || 500}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" /></div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Salvar</button>
    </form>
  `);
  document.getElementById('vehForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.vehicle.name = document.getElementById('vName').value.trim();
    state.vehicle.currentOdometer = Number(document.getElementById('vOdo').value) || 0;
    state.vehicle.costPerKm = Number(document.getElementById('vCpk').value) || 0.67;
    state.vehicle.maintAlertKm = Number(document.getElementById('vAlert').value) || 500;
    await persist();
    closeModal();
    renderAll();
    showToast('Configurações salvas!');
  });
}

function parsePtNum(s) {
  let v = String(s || '').trim().replace(/\s+/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(v)) v = v.replace(/\./g, '').replace(',', '.');
  else v = v.replace(',', '.');
  return Number(v);
}

function openVoiceModal(autoStart = false) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const active = state.activeTrip;
  openModal('Assistente por Voz / IA', `
    <div class="space-y-3">
      <div class="text-center space-y-2">
        <button type="button" id="vMicBtn" ${SR ? '' : 'disabled'} class="mx-auto w-14 h-14 rounded-full flex items-center justify-center ${SR ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-400'}">
          <i data-lucide="mic" class="w-6 h-6"></i>
        </button>
        <p id="vStatus" class="text-xs text-slate-500">${SR ? 'Toque no microfone e fale em português' : 'Use o microfone do teclado abaixo'}</p>
      </div>
      <div class="flex gap-2">
        <input id="vInput" placeholder="Ex: iniciar saída uber ${Math.round(state.vehicle.currentOdometer || 271180)}" class="flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <button type="button" id="vGoBtn" class="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold">OK</button>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-vs="${active ? `cheguei ${Math.round(active.kmStart + 10)} ganhei 45 reais` : `iniciar saída uber ${Math.round(state.vehicle.currentOdometer || 271180)}`}" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium">${active ? 'Finalizar chegada' : 'Iniciar saída Uber'}</button>
        <button type="button" data-vs="abasteci 75 reais gasolina 5,99 km ${Math.round(state.vehicle.currentOdometer || 271180)}" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium">Abasteci R$ 75</button>
        <button type="button" data-vs="resumo" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium">Resumo</button>
      </div>
      <div id="vOut" class="hidden"></div>
    </div>
  `);
  if (window.lucide) window.lucide.createIcons();
  const inp = document.getElementById('vInput');
  const out = document.getElementById('vOut');
  const st = document.getElementById('vStatus');

  const handle = (raw) => {
    const txt = String(raw || '').toLowerCase().replace(/(\d+)\s+e\s+(\d{1,2})\b/g, '$1.$2').replace(/(\d+)\s+reais/g, 'r$ $1');
    const kms = [...txt.matchAll(/\b(\d{4,7}(?:[.,]\d)?)\b/g)].map(m => parsePtNum(m[1])).filter(n => n >= 1000);
    const money = (txt.match(/r\$\s*(\d[\d.,]*)/) || txt.match(/(?:ganhei|valor|total|abasteci|custou)\s*(\d[\d.,]*)/) || [])[1];
    const moneyNum = money ? parsePtNum(money) : 0;
    const isPers = /\b(pessoal|mercado|casa)\b/.test(txt) && !/\b(uber|app|99)\b/.test(txt);
    out.classList.remove('hidden');

    if (/\b(resumo|média|media|vencid)/.test(txt) && !/\b(abasteci|iniciar|cheguei|finalizar)/.test(txt)) {
      const fc = getFuelCycle();
      const urg = state.maintenanceItems.map(getMaintStatus).filter(m => m.status !== 'ok').length;
      out.innerHTML = `<div class="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-xs">Odômetro: <b>${fmtNum(state.vehicle.currentOdometer)} km</b> • ${fc.hasFuel ? `Ciclo: <b>${fmtNum(fc.drivenKm)} km</b>` : 'Sem abastecimento'} • Alertas de manutenção: <b>${urg}</b>.</div>`;
      return;
    }
    if (/\b(abasteci|gasolina|etanol|tanque)/.test(txt)) {
      const km = kms[kms.length - 1] || state.vehicle.currentOdometer;
      const pplM = txt.match(/(\d[.,]\d{2})/);
      const ppl = pplM ? parsePtNum(pplM[1]) : (getLastFuelLog()?.pricePerLiter || 5.99);
      out.innerHTML = `<form id="vf" class="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 space-y-2 text-xs"><b>Abastecimento detectado</b><div class="grid grid-cols-3 gap-2"><input id="vfk" type="number" value="${km}" class="px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /><input id="vft" type="number" step="0.01" value="${moneyNum || ''}" placeholder="R$" required class="px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /><input id="vfp" type="number" step="0.01" value="${ppl}" class="px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /></div><button class="w-full py-2 rounded-lg bg-emerald-600 text-white font-bold">Confirmar Abastecimento</button></form>`;
      document.getElementById('vf').onsubmit = async (ev) => {
        ev.preventDefault();
        const k = Number(document.getElementById('vfk').value), tot = Number(document.getElementById('vft').value), p = Number(document.getElementById('vfp').value);
        state.fuelLogs.push({ id: createId('fuel'), date: getTodayISO(), km: k, totalValue: tot, pricePerLiter: p, liters: Number((tot / p).toFixed(2)), fuelType: /etanol/.test(txt) ? 'Etanol' : 'Gasolina', payment: 'PIX', station: '', fullTank: /cheio/.test(txt) });
        recalcCurrentOdometer(state, k);
        await persist(); closeModal(); renderAll(); showToast('Abastecimento salvo por voz!');
      };
      return;
    }
    if (/\b(cheguei|finalizar|encerrar)/.test(txt) && state.activeTrip) {
      const a = state.activeTrip;
      out.innerHTML = `<form id="vfin" class="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 space-y-2 text-xs"><b>Finalizar chegada (saída ${fmtNum(a.kmStart)} km)</b><div class="grid grid-cols-2 gap-2"><input id="vfe" type="number" value="${kms[kms.length - 1] || ''}" placeholder="KM final" required class="px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /><input id="vfg" type="number" step="0.01" value="${moneyNum || 0}" placeholder="Ganho R$" class="px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /></div><button class="w-full py-2 rounded-lg bg-emerald-600 text-white font-bold">Confirmar Chegada</button></form>`;
      document.getElementById('vfin').onsubmit = async (ev) => {
        ev.preventDefault();
        const ke = Number(document.getElementById('vfe').value);
        if (ke <= a.kmStart) return showToast('KM final inválido.', 'error');
        const km = Number((ke - a.kmStart).toFixed(1));
        const earn = a.type === 'uber' ? Number(document.getElementById('vfg').value) || 0 : 0;
        const cpk = a.type === 'uber' ? (Number(state.vehicle.costPerKm) || 0.67) : 0;
        const cost = Number((km * cpk).toFixed(2));
        state.trips.push({ id: createId('trip'), date: a.date, type: a.type, kmStart: a.kmStart, kmEnd: ke, km, earnings: earn, costPerKm: cpk, cost, profit: Number((earn - cost).toFixed(2)), note: a.note || '', kmDiff: a.kmDiff || 0, kmDiffReason: a.kmDiffReason || '' });
        state.activeTrip = null; recalcCurrentOdometer(state, ke);
        await persist(); closeModal(); renderAll(); showToast(`Chegada salva: ${fmtNum(km)} km!`);
      };
      return;
    }
    const ks = kms[0] || state.vehicle.currentOdometer;
    const type = isPers ? 'pessoal' : 'uber';
    out.innerHTML = `<form id="vs" class="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 space-y-2 text-xs"><b>Iniciar saída (${type === 'uber' ? 'Uber' : 'Pessoal'})</b><input id="vsk" type="number" value="${ks}" required class="w-full px-2 py-1.5 rounded bg-white dark:bg-slate-900 border" /><button class="w-full py-2 rounded-lg bg-blue-600 text-white font-bold">Confirmar Saída</button></form>`;
    document.getElementById('vs').onsubmit = async (ev) => {
      ev.preventDefault();
      const k = Number(document.getElementById('vsk').value);
      const now = new Date();
      state.activeTrip = { id: createId('active'), type, date: getTodayISO(), startTime: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, kmStart: k, costPerKm: state.vehicle.costPerKm, note: '' };
      recalcCurrentOdometer(state, k);
      await persist(); closeModal(); renderAll(); showToast(`Saída iniciada em ${fmtNum(k)} km!`);
    };
  };

  document.getElementById('vGoBtn').onclick = () => { if (inp.value.trim()) handle(inp.value); };
  document.querySelectorAll('[data-vs]').forEach(b => b.onclick = () => { inp.value = b.getAttribute('data-vs'); handle(inp.value); });

  const startMic = () => {
    if (!SR) return;
    const rec = new SR();
    rec.lang = 'pt-BR';
    rec.onstart = () => { st.textContent = 'Ouvindo... fale agora.'; };
    rec.onresult = (e) => { const t = e.results[0][0].transcript; inp.value = t; st.textContent = `Você disse: "${t}"`; handle(t); };
    rec.onerror = () => { st.textContent = 'Não captei áudio. Tente novamente ou digite.'; };
    rec.start();
  };
  const micBtn = document.getElementById('vMicBtn');
  if (micBtn && SR) micBtn.onclick = startMic;
  if (autoStart && SR) setTimeout(startMic, 250);
}

function bindEvents() {
  document.body.addEventListener('click', async (e) => {
    const tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) return switchTab(tabBtn.getAttribute('data-tab'));
    const el = e.target.closest('[data-action]');
    if (!el) {
      if (e.target.id === 'modalBackdrop') closeModal();
      return;
    }
    const act = el.getAttribute('data-action');
    const id = el.getAttribute('data-id');

    if (act === 'toggle-theme') { state.theme = state.theme === 'dark' ? 'light' : 'dark'; applyTheme(state.theme); await persist(false); }
    else if (act === 'close-modal') closeModal();
    else if (act === 'open-voice') openVoiceModal(false);
    else if (act === 'go-maintenance') switchTab('maintenance');
    else if (act === 'go-fuel') switchTab('fuel');
    else if (act === 'go-trips') switchTab('trips');
    else if (act === 'set-trip-mode') { document.getElementById('tripMode').value = el.getAttribute('data-mode'); syncTripUI(); }
    else if (act === 'set-trip-type') { document.getElementById('tripType').value = el.getAttribute('data-type'); syncTripUI(); }
    else if (act === 'cancel-trip-edit') resetTripForm('uber');
    else if (act === 'finish-active') openFinishActiveModal();
    else if (act === 'cancel-active') openConfirmModal('Cancelar saída?', 'A saída em andamento será descartada.', 'Cancelar saída', async () => { state.activeTrip = null; await persist(); renderAll(); });
    else if (act === 'edit-trip') {
      const t = state.trips.find(x => x.id === id); if (!t) return;
      document.getElementById('tripEditId').value = t.id;
      document.getElementById('tripMode').value = 'complete';
      document.getElementById('tripType').value = t.type;
      document.getElementById('tripFormTitle').textContent = 'Editar Registro de KM';
      document.getElementById('tripCancelEditBtn').classList.remove('hidden');
      document.getElementById('tripDate').value = t.date;
      document.getElementById('tripKmStart').value = t.kmStart;
      document.getElementById('tripKmEnd').value = t.kmEnd;
      document.getElementById('tripEarnings').value = t.earnings || '';
      document.getElementById('tripCostPerKm').value = t.costPerKm || state.vehicle.costPerKm;
      document.getElementById('tripNote').value = t.note || '';
      syncTripUI(); window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    else if (act === 'delete-trip') openConfirmModal('Excluir registro?', 'Remover este trecho do histórico?', 'Excluir', async () => { state.trips = state.trips.filter(x => x.id !== id); await persist(); renderAll(); showToast('Excluído!'); });
    else if (act === 'cancel-fuel-edit') resetFuelForm();
    else if (act === 'edit-fuel') {
      const f = state.fuelLogs.find(x => x.id === id); if (!f) return;
      document.getElementById('fuelEditId').value = f.id;
      document.getElementById('fuelFormTitle').textContent = 'Editar Abastecimento';
      document.getElementById('fuelSubmitBtn').textContent = 'Atualizar';
      document.getElementById('fuelCancelEditBtn').classList.remove('hidden');
      document.getElementById('fuelDate').value = f.date;
      document.getElementById('fuelKm').value = f.km;
      document.getElementById('fuelTotal').value = f.totalValue;
      document.getElementById('fuelPrice').value = f.pricePerLiter;
      document.getElementById('fuelType').value = f.fuelType;
      document.getElementById('fuelPayment').value = f.payment;
      document.getElementById('fuelStation').value = f.station || '';
      document.getElementById('fuelFullTank').checked = Boolean(f.fullTank);
      updateFuelPreview(); window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    else if (act === 'delete-fuel') openConfirmModal('Excluir abastecimento?', 'Remover este registro?', 'Excluir', async () => { state.fuelLogs = state.fuelLogs.filter(x => x.id !== id); await persist(); renderAll(); showToast('Excluído!'); });
    else if (act === 'new-maint') openMaintRuleModal(null);
    else if (act === 'edit-maint') openMaintRuleModal(id);
    else if (act === 'complete-maint') openCompleteMaintModal(id);
    else if (act === 'delete-maint') openConfirmModal('Excluir regra?', 'Remover esta regra de manutenção?', 'Excluir', async () => { state.maintenanceItems = state.maintenanceItems.filter(x => x.id !== id); await persist(); renderAll(); showToast('Excluído!'); });
    else if (act === 'delete-history') openConfirmModal('Excluir serviço?', 'Remover do histórico?', 'Excluir', async () => { state.serviceHistory = state.serviceHistory.filter(x => x.id !== id); await persist(); renderAll(); showToast('Excluído!'); });
    else if (act === 'open-vehicle-settings') openVehicleSettingsModal();
    else if (act === 'export-json') { exportJsonBackup(state); showToast('Backup JSON baixado!'); }
    else if (act === 'export-trips-csv') { exportTripsCsv(state.trips); showToast('CSV de viagens baixado!'); }
    else if (act === 'export-maint-csv') { exportMaintenanceCsv(state.maintenanceItems, state.serviceHistory); showToast('CSV de manutenções baixado!'); }
    else if (act === 'cloud-push') {
      try { const res = await cloudPushState(state); if (res && !res.ok) throw new Error(res.reason); showToast('Dados enviados para a nuvem!'); }
      catch (err) { showToast(err.message || 'Erro ao enviar.', 'error'); }
    }
    else if (act === 'cloud-pull') {
      try {
        const remote = await cloudPullState();
        if (remote && remote.ok && remote.data) {
          state = ensureStateShape(remote.data);
          await persist(false);
          renderAll();
          showToast('Dados atualizados da nuvem!');
        } else if (remote && !remote.ok) {
          showToast(`Erro ao baixar: ${remote.reason}`, 'error');
        } else { showToast('Nenhum dado na nuvem ainda.'); }
      } catch (err) { showToast(err.message || 'Erro ao baixar.', 'error'); }
    }
    else if (act === 'cloud-logout') { cloudSignOut(); updateBadges(); showToast('Desconectado da nuvem.'); }
  });

  document.getElementById('tripKmStart').addEventListener('input', updateKmStartHint);
  document.getElementById('tripFilter').addEventListener('change', renderAll);
  ['fuelTotal', 'fuelPrice', 'fuelKm'].forEach(i => document.getElementById(i).addEventListener('input', updateFuelPreview));

  document.getElementById('tripForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('tripEditId').value;
    const mode = document.getElementById('tripMode').value;
    const type = document.getElementById('tripType').value;
    const date = document.getElementById('tripDate').value || getTodayISO();
    const kmStart = Number(document.getElementById('tripKmStart').value);
    const lastKm = Number(state.vehicle.currentOdometer) || 0;

    if (!editId && mode === 'start') {
      const startNow = async (diff = 0, reason = '') => {
        const now = new Date();
        state.activeTrip = { id: createId('active'), type, date, startTime: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, kmStart, costPerKm: state.vehicle.costPerKm, note: document.getElementById('tripNote').value.trim(), kmDiff: diff, kmDiffReason: reason };
        recalcCurrentOdometer(state, kmStart);
        await persist(); resetTripForm(type); renderAll(); showToast(`Saída iniciada em ${fmtNum(kmStart)} km!`);
      };
      if (lastKm > 0 && kmStart !== lastKm) {
        return openConfirmKmDiffModal({ lastKm, kmStart, label: 'Confirmar e iniciar', onConfirm: startNow });
      }
      return startNow(0, '');
    }

    const kmEnd = Number(document.getElementById('tripKmEnd').value);
    if (!Number.isFinite(kmEnd) || kmEnd <= kmStart) return showToast('KM Chegada deve ser maior que KM Saída.', 'error');
    const saveNow = async (diff = 0, reason = '') => {
      const km = Number((kmEnd - kmStart).toFixed(1));
      const earnings = type === 'uber' ? Math.max(0, Number(document.getElementById('tripEarnings').value) || 0) : 0;
      const costPerKm = type === 'uber' ? (Number(document.getElementById('tripCostPerKm').value) || state.vehicle.costPerKm || 0.67) : 0;
      const cost = type === 'uber' ? Number((km * costPerKm).toFixed(2)) : 0;
      const profit = type === 'uber' ? Number((earnings - cost).toFixed(2)) : 0;
      const existing = editId ? state.trips.find(t => t.id === editId) : null;
      const rec = { id: editId || createId('trip'), date, type, kmStart, kmEnd, km, earnings, costPerKm, cost, profit, note: document.getElementById('tripNote').value.trim(), kmDiff: existing ? (existing.kmDiff || 0) : diff, kmDiffReason: existing ? (existing.kmDiffReason || '') : reason };
      if (editId) { const i = state.trips.findIndex(t => t.id === editId); if (i >= 0) state.trips[i] = rec; } else state.trips.push(rec);
      recalcCurrentOdometer(state, kmEnd);
      await persist(); resetTripForm(type); renderAll(); showToast(editId ? 'Atualizado!' : 'KM registrado!');
    };
    if (!editId && lastKm > 0 && kmStart !== lastKm) {
      return openConfirmKmDiffModal({ lastKm, kmStart, label: 'Confirmar e salvar', onConfirm: saveNow });
    }
    await saveNow(0, '');
  });

  document.getElementById('fuelForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('fuelEditId').value;
    const km = Number(document.getElementById('fuelKm').value);
    const totalValue = Number(document.getElementById('fuelTotal').value);
    const pricePerLiter = Number(document.getElementById('fuelPrice').value);
    const rec = { id: editId || createId('fuel'), date: document.getElementById('fuelDate').value || getTodayISO(), km, totalValue, pricePerLiter, liters: Number((totalValue / pricePerLiter).toFixed(2)), fuelType: document.getElementById('fuelType').value, payment: document.getElementById('fuelPayment').value, station: document.getElementById('fuelStation').value.trim(), fullTank: document.getElementById('fuelFullTank').checked };
    if (editId) { const i = state.fuelLogs.findIndex(f => f.id === editId); if (i >= 0) state.fuelLogs[i] = rec; } else state.fuelLogs.push(rec);
    recalcCurrentOdometer(state, km);
    await persist(); resetFuelForm(); renderAll(); showToast(editId ? 'Abastecimento atualizado!' : 'Abastecimento salvo!');
  });

  document.getElementById('cloudLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('cloudEmail').value.trim();
    const password = document.getElementById('cloudPassword').value;
    try {
      await cloudSignIn(APP_CONFIG.supabase.url, APP_CONFIG.supabase.anonKey, email, password);
      const remote = await cloudPullState().catch(() => null);
      if (remote && remote.ok && remote.data) {
        state = ensureStateShape(remote.data);
        await persist(false);
        showToast('Conectado e dados baixados da nuvem!');
      } else {
        await cloudPushState(state);
        showToast('Conectado! Seus dados locais foram enviados.');
      }
      renderAll();
    } catch (err) {
      showToast(err.message || 'Falha no login Supabase.', 'error');
    }
  });

  document.getElementById('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const parsed = await parseJsonBackup(file);
      state = ensureStateShape(parsed);
      await persist(); renderAll(); showToast('Backup restaurado!');
    } catch { showToast('Arquivo JSON inválido.', 'error'); }
    e.target.value = '';
  });

  window.addEventListener('online', () => {
    if (getCloudSession()) autoPullFromCloud();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') autoPullFromCloud();
  });
  window.addEventListener('focus', () => autoPullFromCloud());
  setInterval(() => {
    if (document.visibilityState === 'visible') autoPullFromCloud();
  }, 15000);
}

async function init() {
  const loaded = await loadLocalState();
  state = ensureStateShape(loaded?.state || loaded);
  backendName = loaded?.backend || 'IndexedDB';
  applyTheme(state.theme || 'dark');
  bindEvents();
  resetTripForm('uber');
  resetFuelForm();
  switchTab('dashboard');
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (getCloudSession() && navigator.onLine) {
    cloudPullState().then(r => {
      if (r && r.ok && r.data) {
        state = ensureStateShape(r.data);
        saveLocalState(state);
        renderAll();
      }
    }).catch(() => {});
  }
  if (new URLSearchParams(location.search).get('voz') === '1') {
    setTimeout(() => openVoiceModal(true), 350);
  }
}

init();

/* v11-patch-applied */
const V11_ODO = 271927;
const V11_LOGS = [['2026-12-08',271110,0],['2026-12-09',271188,78],['2026-12-10',271222,34],['2026-12-11',271346,124],['2026-12-12',271362,16],['2026-12-13',271381,19],['2026-12-14',271415,34],['2026-12-15',271508,93],['2026-12-16',271608,100],['2026-12-17',271628,20],['2026-12-18',271724,96],['2026-12-19',271750,26],['2026-12-20',271763,13],['2026-12-21',271889,126],['2026-12-22',271927,38]].map(([date,km,delta])=>({date,km,delta}));
const V11_RULES = [['v11_r_oil','Troca de óleo','Motor',261732,'2026-06-14',10000,205.48],['v11_r_f_oil','Filtro de óleo','Filtros',254169,'2026-02-04',10000,16.43],['v11_r_f_air','Filtro de ar','Filtros',254169,'2026-02-04',10000,37.39],['v11_r_f_fuel','Filtro de combustível','Filtros',254169,'2026-02-04',10000,15.29],['v11_r_brake','Pastilha / Fluido de freio','Freios',242681,'2025-08-30',30000,0],['v11_r_tire','Pneus — rodízio','Pneus',267123,'2026-10-09',10000,290],['v11_r_spark','Kit de vela e cabo de ignição','Ignição',268234,'2026-10-28',30000,229],['v11_r_belt','Correias','Motor',258775,'2026-04-19',50000,0]].map(([id,name,category,lastKm,lastDate,intervalKm,estimatedCost])=>({id,name,category,lastKm,lastDate,intervalKm,estimatedCost,alertKm:500}));
const V11_UBER = [{period:'21/12 → 23/12/2026',total:224.05,tripsCount:23,bonus:0,days:[['2026-12-21',23,224.05,'1 cancel. R$ 4,14']]},{period:'14/12 → 21/12/2026',total:393.09,tripsCount:34,bonus:0,days:[['2026-12-18',11,144.98,''],['2026-12-16',12,133.17,''],['2026-12-15',11,114.94,'']]},{period:'07/12 → 14/12/2026',total:419.29,tripsCount:40,bonus:0,days:[['2026-12-11',17,189.80,''],['2026-12-09',14,142.58,''],['2026-12-07',9,86.91,'']]},{period:'30/11 → 07/12/2026',total:539.48,tripsCount:25,bonus:315.01,days:[['2026-12-02',8,72.06,'+ bônus R$ 315,01'],['2026-12-01',9,79.00,''],['2026-11-30',8,73.41,'']]}];
const V11_S1 = [['drv_01','','Prego no pneu','2026-11-07',268992,35,''],['drv_02','v11_r_spark','Kit de vela e cabo de ignição','2026-10-28',268234,229,'Casa'],['drv_03','v11_r_tire','Pneus — rodízio','2026-10-09',267123,290,''],['drv_04','v11_r_oil','Troca de óleo','2026-06-14',261732,205.48,'Casa'],['drv_05','v11_r_belt','Correias','2026-04-19',258775,0,''],['drv_06','','Bucha da bandeja','2026-03-20',257278,0,'Dellavia'],['drv_07','','Homocinética','2026-03-20',257278,0,'Dellavia'],['drv_08','v11_r_f_air','Filtro de ar','2026-02-04',254169,37.39,''],['drv_09','v11_r_f_fuel','Filtro de combustível','2026-02-04',254169,15.29,''],['drv_10','v11_r_f_oil','Filtro de óleo','2026-02-04',254169,16.43,'']];
const V11_S2 = [['drv_11','','Junta da tampa de válvula','2026-02-04',254169,0,''],['drv_12','v11_r_oil','Troca de óleo','2026-02-04',254169,0,''],['drv_13','','Bucha da barra estabilizadora','2026-02-02',254112,0,'Dellavia'],['drv_14','','Coxim','2026-02-02',254112,0,'Dellavia'],['drv_15','','Coxim do câmbio','2026-02-02',254112,0,'Dellavia'],['drv_16','','Calço de mola','2025-12-02',250391,36,'Dellavia'],['drv_17','','Articulação axial','2025-12-02',250391,157.5,'Dellavia'],['drv_18','','Terminal de direção','2025-12-02',250391,174.74,'Dellavia'],['drv_19','','Amortecedores','2025-12-02',250391,705,'Dellavia'],['drv_20','','Kit de amortecedor','2025-12-02',250391,335.2,'Dellavia'],['drv_21','','Coifa de roda','2025-12-02',250391,58.75,'Dellavia'],['drv_22','','Pneus (Dianteiros LD/LE, traseiro LD)','2025-12-02',250391,961.08,'Dellavia'],['drv_23','','Pneus — revisão alinhamento e troca','2025-11-12',248762,0,'Dellavia'],['drv_24','','Cubo e rolamento dianteiro','2025-10-11',246314,0,''],['drv_25','v11_r_oil','Troca de óleo','2025-09-13',244123,0,'']];
const V11_S3 = [['drv_26','v11_r_brake','Fluido de freio','2025-08-30',242681,0,''],['drv_27','v11_r_brake','Pastilha de freio','2025-08-30',242681,0,''],['drv_28','','Troca de freio','2025-08-30',242681,0,''],['drv_29','','Pneus — alinhamento e balanceamento','2025-07-19',239409,0,'Dellavia'],['drv_30','v11_r_tire','Pneus — rodízio (2 tras. p/ diant.)','2025-07-19',239409,0,'Dellavia'],['drv_31','','Pneus (2 traseiros)','2025-07-19',239409,0,'Dellavia'],['drv_32','v11_r_f_fuel','Filtro de combustível','2025-06-01',236644,0,''],['drv_33','v11_r_f_oil','Filtro de óleo','2025-06-01',236644,0,''],['drv_34','v11_r_oil','Troca de óleo','2025-06-01',236644,0,''],['drv_35','','Alternador','2025-06-01',236000,0,'Casa'],['drv_36','',"Bomba d'água",'2025-04-01',231000,0,'Casa'],['drv_37','v11_r_belt','Correias','2025-04-01',231000,0,'Casa'],['drv_38','','Sistema de embreagem','2025-04-01',231000,0,'']];
const V11_SRV = [...V11_S1,...V11_S2,...V11_S3].map(([id,ruleId,name,date,km,cost,place])=>({id,ruleId,name,date,km,cost,place,notes:'Drivvo'}));
document.addEventListener('focusin',e=>{const el=e.target;if(el&&el.tagName==='INPUT'&&(el.type==='number'||el.inputMode==='decimal'||el.inputMode==='numeric'))setTimeout(()=>{try{el.select();}catch(_){}},10);});
async function v11Boot(){
 if(typeof state==='undefined'||!state)return;
 if(!state.v11SeedApplied){
  state.vehicle=state.vehicle||{};state.vehicle.odometer=Math.max(Number(state.vehicle.odometer)||0,V11_ODO);
  state.maintenanceItems=Array.isArray(state.maintenanceItems)?state.maintenanceItems:[];
  state.serviceHistory=Array.isArray(state.serviceHistory)?state.serviceHistory:[];
  const rI=new Set(state.maintenanceItems.map(r=>r.id));
  for(const r of V11_RULES){if(!rI.has(r.id)&&!state.maintenanceItems.some(x=>String(x.name||'').toLowerCase()===r.name.toLowerCase()))state.maintenanceItems.push({...r});}
  const sI=new Set(state.serviceHistory.map(s=>s.id));
  for(const s of V11_SRV){if(!sI.has(s.id))state.serviceHistory.push({...s});}
  state.dailyLogs=V11_LOGS;state.uberReports=V11_UBER;state.v11SeedApplied=true;
  if(typeof persist==='function')await persist();
  if(typeof renderAll==='function')renderAll();
  if(typeof showToast==='function')showToast('Pacote v11 carregado (38 serviços + 4 relatórios Uber)!');
 }
}
setTimeout(v11Boot,900);
function v11Cards(){
 if(typeof state==='undefined'||!state)return;
 const fm=v=>(Number(v)||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
 const fd=iso=>{const[y,m,d]=iso.split('-');return d+'/'+m+'/'+y;};
 const ur=Array.isArray(state.uberReports)?state.uberReports:[];
 if(ur.length&&!document.getElementById('v11UberCard')){
  const t=document.getElementById('tab-dashboard')||document.querySelector('main section');
  if(t){const tot=ur.reduce((s,w)=>s+w.total,0),tr=ur.reduce((s,w)=>s+w.tripsCount,0),bn=ur.reduce((s,w)=>s+(w.bonus||0),0),c=document.createElement('div');c.id='v11UberCard';c.className='rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-2 my-3';c.innerHTML=`<div class="flex justify-between gap-2"><div><h3 class="text-sm font-bold">Relatórios Uber (30/11 → 23/12)</h3><p class="text-xs text-slate-400">${tr} corridas • Média ${fm((tot-bn)/Math.max(1,tr))}</p></div><b class="text-sm text-emerald-400">${fm(tot)}</b></div><details class="text-xs"><summary class="cursor-pointer font-semibold text-slate-400 py-1">Ver semanas e dias</summary><div class="mt-2 space-y-2">${ur.map(w=>`<div class="rounded-xl border border-slate-700 p-2"><div class="flex justify-between font-bold"><span>${w.period} (${w.tripsCount})</span><span class="text-emerald-400">${fm(w.total)}</span></div>${w.days.map(([d,n,a,nt])=>`<div class="flex justify-between text-slate-400"><span>${fd(d)} • ${n} corr.${nt?' ('+nt+')':''}</span><span>${fm(a)}</span></div>`).join('')}</div>`).join('')}</div></details>`;t.prepend(c);}
 }
}
setTimeout(v11Cards,1400);
