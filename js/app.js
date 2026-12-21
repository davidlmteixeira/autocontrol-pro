import { APP_CONFIG } from './config.js';
import { getTodayISO, createId, fmtNum, fmtBRL, fmtDate, escHtml } from './core/format.js';
import { calcTripValues, getMaintenanceStatus, getFuelCycleInfo, getFuelAverageStats } from './core/calculations.js';
import { getDefaultState, recalcCurrentOdometer } from './core/state.js';
import { showToast, openModal, closeModal, openConfirmModal, applyTheme } from './core/ui.js';
import { loadLocalState, saveLocalState } from './services/db-local.js';
import { exportJsonBackup, parseJsonBackup, exportTripsCsv, exportMaintenanceCsv } from './services/backup.js';

let state = getDefaultState();
let backendName = 'IndexedDB';
let activeTab = 'dashboard';

async function persist() {
  backendName = await saveLocalState(state);
  const badge = document.getElementById('dbBadge');
  if (badge) badge.textContent = `Salvo (${backendName})`;
}

function renderBanner(maintList) {
  const el = document.getElementById('alertBanner');
  const overdue = maintList.filter(m => m.status === 'overdue');
  const warning = maintList.filter(m => m.status === 'warning');
  if (!overdue.length && !warning.length) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const crit = overdue.length > 0;
  const top = overdue[0] || warning[0];
  const msg = crit
    ? `${overdue.length} manutenção(ões) VENCIDA(S)! Mais urgente: ${top.item.name} (${fmtNum(Math.abs(top.remainingKm))} km atrasado).`
    : `${warning.length} manutenção(ões) faltando ≤ ${state.vehicle.maintAlertKm} km! Próxima: ${top.item.name} (faltam ${fmtNum(top.remainingKm)} km).`;
  el.className = `rounded-2xl p-3.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm font-medium ${
    crit
      ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
      : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
  }`;
  el.innerHTML = `<span>${escHtml(msg)}</span><button type="button" data-tab="maintenance" class="px-3 py-1.5 rounded-xl text-xs font-bold text-white ${crit ? 'bg-rose-600' : 'bg-amber-600'}">Ver Manutenção</button>`;
}

function renderDashboard(maintList) {
  const uberKm = state.trips.filter(t => t.type === 'uber').reduce((s, t) => s + (Number(t.km) || 0), 0);
  const persKm = state.trips.filter(t => t.type === 'pessoal').reduce((s, t) => s + (Number(t.km) || 0), 0);
  const profit = state.trips.filter(t => t.type === 'uber').reduce((s, t) => s + (Number(t.profit) || 0), 0);
  const fc = getFuelCycleInfo(state);
  const fs = getFuelAverageStats(state.fuelLogs, state.vehicle.currentOdometer);
  const avgTxt = fs.avgKmL > 0 ? `${fmtNum(fs.avgKmL, 1)} km/L${fs.isExact ? '' : ' est.'}` : (fs.cycleAvgKmL > 0 ? `${fmtNum(fs.cycleAvgKmL, 1)} km/L parc.` : '--');

  const topMaint = [...maintList].sort((a, b) => a.remainingKm - b.remainingKm).slice(0, 4);

  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Odômetro</p><p class="text-xl font-extrabold mt-1">${fmtNum(state.vehicle.currentOdometer)} km</p></div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Uber / Pessoal</p><p class="text-xl font-extrabold mt-1 text-blue-600">${fmtNum(uberKm)} <span class="text-slate-400 text-sm">/ ${fmtNum(persKm)}</span></p></div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Lucro Uber</p><p class="text-xl font-extrabold mt-1 text-emerald-600">${fmtBRL(profit)}</p></div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Média Combustível</p><p class="text-xl font-extrabold mt-1 text-emerald-600">${avgTxt}</p></div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <div class="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <h2 class="font-bold text-base">Próximas Manutenções (alerta ≤ ${state.vehicle.maintAlertKm} km)</h2>
        ${topMaint.map(m => `
          <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800">
            <div class="flex justify-between gap-2 text-sm font-semibold mb-1.5">
              <span>${escHtml(m.item.name)}</span>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${m.status === 'overdue' ? 'bg-rose-600 text-white' : m.status === 'warning' ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700'}">${m.label}</span>
            </div>
            <div class="text-xs text-slate-500 mb-1.5">Vence em ${fmtNum(m.nextDueKm)} km • ${m.remainingKm <= 0 ? 'Atrasado ' + fmtNum(Math.abs(m.remainingKm)) : 'Faltam ' + fmtNum(m.remainingKm)} km</div>
            <div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${m.status === 'overdue' ? 'bg-rose-500' : m.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500'}" style="width:${m.pct.toFixed(0)}%"></div></div>
          </div>
        `).join('')}
      </div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <h2 class="font-bold text-base">Desde o último abastecimento</h2>
        ${fc.hasFuel ? `
          <p class="text-3xl font-extrabold">${fmtNum(fc.drivenKm)} <span class="text-sm text-slate-400">km</span></p>
          <p class="text-xs text-slate-500">Alertas: ${fc.a1} / ${fc.a2} / ${fc.a3} km • Último: ${fmtNum(fc.last.km)} km</p>
          <div class="text-xs space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div class="flex justify-between"><span>Custo estimado:</span><span class="font-semibold text-rose-600">${fmtBRL(fc.estimatedCost)}</span></div>
            <div class="flex justify-between"><span>Ganhos Uber:</span><span class="font-semibold text-blue-600">${fmtBRL(fc.uberEarningsSince)}</span></div>
            <div class="flex justify-between"><span>Resultado:</span><span class="font-bold text-emerald-600">${fmtBRL(fc.netSince)}</span></div>
          </div>
        ` : `<p class="text-sm text-slate-500">Registre um abastecimento.</p>`}
      </div>
    </div>
  `;
}

function renderTrips() {
  const rows = [...state.trips].sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.kmEnd - a.kmEnd);
  return `
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <form id="tripForm" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 h-fit">
        <h2 class="font-bold text-base">Novo KM (Uber / Pessoal)</h2>
        <select id="tType" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm">
          <option value="uber">Uber / App</option>
          <option value="pessoal">Pessoal</option>
        </select>
        <input id="tDate" type="date" value="${getTodayISO()}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <div class="grid grid-cols-2 gap-2">
          <input id="tStart" type="number" step="0.1" value="${state.vehicle.currentOdometer}" placeholder="KM saída" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
          <input id="tEnd" type="number" step="0.1" placeholder="KM retorno" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        </div>
        <input id="tEarn" type="number" step="0.01" min="0" placeholder="Ganho bruto Uber (R$)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <input id="tNote" type="text" placeholder="Observação" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">Salvar KM</button>
      </form>
      <div class="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 overflow-x-auto">
        <h2 class="font-bold text-base mb-3">Histórico (${rows.length})</h2>
        <div class="divide-y divide-slate-100 dark:divide-slate-800">
          ${rows.map(t => `
            <div class="py-3 flex items-center justify-between gap-2 text-xs sm:text-sm">
              <div><span class="px-2 py-0.5 rounded font-bold uppercase text-[10px] ${t.type === 'uber' ? 'bg-blue-100 text-blue-700' : 'bg-violet-100 text-violet-700'}">${t.type}</span> <strong>${fmtNum(t.kmStart)} → ${fmtNum(t.kmEnd)}</strong> (${fmtNum(t.km)} km)<div class="text-xs text-slate-500">${fmtDate(t.date)} ${t.note ? '• ' + escHtml(t.note) : ''}</div></div>
              <div class="flex items-center gap-3">
                ${t.type === 'uber' ? `<span class="font-bold text-emerald-600">${fmtBRL(t.profit)}</span>` : ''}
                <button type="button" data-action="del-trip" data-id="${escHtml(t.id)}" class="text-rose-600 text-xs font-bold">Excluir</button>
              </div>
            </div>
          `).join('') || '<p class="text-sm text-slate-500 py-4">Nenhum registro.</p>'}
        </div>
      </div>
    </div>
  `;
}

function renderFuel() {
  const fs = getFuelAverageStats(state.fuelLogs, state.vehicle.currentOdometer);
  const rows = [...state.fuelLogs].sort((a, b) => Number(b.km) - Number(a.km));
  return `
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <form id="fuelForm" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 h-fit">
        <h2 class="font-bold text-base">Registrar Abastecimento</h2>
        <input id="fDate" type="date" value="${getTodayISO()}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <input id="fKm" type="number" step="0.1" value="${state.vehicle.currentOdometer}" placeholder="KM atual" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <div class="grid grid-cols-2 gap-2">
          <input id="fVal" type="number" step="0.01" min="0.01" placeholder="Valor (R$)" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
          <input id="fPrice" type="number" step="0.001" min="0.01" placeholder="Preço/L" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        </div>
        <select id="fType" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"><option>Gasolina</option><option>Etanol</option><option>GNV</option></select>
        <label class="flex items-center gap-2 text-sm"><input id="fFull" type="checkbox" /> Tanque cheio</label>
        <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold">Salvar Abastecimento</button>
      </form>
      <div class="lg:col-span-2 space-y-4">
        <div class="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-2xl p-4 flex items-center justify-between">
          <div><div class="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Média Geral de Consumo</div><div class="text-xs text-slate-500">${fs.isExact ? 'Exata (tanque cheio)' : 'Estimada / parcial'}</div></div>
          <div class="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">${fs.avgKmL > 0 ? fmtNum(fs.avgKmL, 2) + ' km/L' : (fs.cycleAvgKmL > 0 ? fmtNum(fs.cycleAvgKmL, 2) + ' km/L' : '--')}</div>
        </div>
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 divide-y divide-slate-100 dark:divide-slate-800">
          ${rows.map(f => {
            const st = fs.perLogMap[f.id];
            return `<div class="py-3 flex justify-between items-center text-xs sm:text-sm">
              <div><strong>${fmtNum(f.km)} km</strong> • ${escHtml(f.fuelType)} ${f.fullTank ? '(Cheio)' : ''}<div class="text-xs text-slate-500">${fmtDate(f.date)} • ${fmtNum(f.liters, 2)} L ${st ? '• ' + fmtNum(st.kmL, 2) + ' km/L' + (st.exact ? '' : ' est.') : ''}</div></div>
              <div class="flex items-center gap-3"><strong>${fmtBRL(f.totalValue)}</strong><button type="button" data-action="del-fuel" data-id="${escHtml(f.id)}" class="text-rose-600 text-xs font-bold">Excluir</button></div>
            </div>`;
          }).join('') || '<p class="text-sm text-slate-500">Nenhum abastecimento.</p>'}
        </div>
      </div>
    </div>
  `;
}

function renderMaintenance(maintList) {
  const sorted = [...maintList].sort((a, b) => a.remainingKm - b.remainingKm);
  return `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      ${sorted.map(m => `
        <div class="bg-white dark:bg-slate-900 border ${m.status === 'overdue' ? 'border-rose-300 dark:border-rose-800' : m.status === 'warning' ? 'border-amber-300 dark:border-amber-700' : 'border-slate-200 dark:border-slate-800'} rounded-2xl p-5 space-y-3">
          <div class="flex justify-between items-start gap-2">
            <div><div class="text-[11px] uppercase text-slate-400 font-semibold">${escHtml(m.item.category)}</div><h3 class="font-bold text-sm sm:text-base">${escHtml(m.item.name)}</h3></div>
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${m.status === 'overdue' ? 'bg-rose-600 text-white' : m.status === 'warning' ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700'}">${m.label}</span>
          </div>
          <div class="text-xs text-slate-500">Última: ${fmtNum(m.item.lastKm)} km • Intervalo: ${fmtNum(m.item.intervalKm)} km • Próx.: <strong>${fmtNum(m.nextDueKm)} km</strong></div>
          <div class="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${m.status === 'overdue' ? 'bg-rose-500' : m.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500'}" style="width:${m.pct.toFixed(1)}%"></div></div>
          <div class="flex justify-between items-center text-xs"><span class="font-semibold">${m.remainingKm <= 0 ? 'Venceu há ' + fmtNum(Math.abs(m.remainingKm)) : 'Faltam ' + fmtNum(m.remainingKm)} km</span><button type="button" data-action="done-maint" data-id="${escHtml(m.item.id)}" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold">Registrar Realizada</button></div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderBackup() {
  return `
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
      <h2 class="font-bold text-base">Backup e Segurança (${backendName})</h2>
      <p class="text-xs text-slate-500">Exporte uma cópia JSON toda semana para manter segurança total além do IndexedDB.</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" data-action="exp-json" class="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-xs sm:text-sm font-semibold">Baixar Backup .JSON</button>
        <button type="button" data-action="exp-csv-trips" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold">Exportar CSV KM/Uber</button>
        <button type="button" data-action="exp-csv-maint" class="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold">Exportar CSV Manutenção</button>
      </div>
      <div class="pt-3 border-t border-slate-100 dark:border-slate-800">
        <label class="block text-xs font-semibold mb-2">Restaurar Backup (.JSON)</label>
        <input id="impJson" type="file" accept=".json,application/json" class="text-xs" />
      </div>
    </div>
  `;
}

function render() {
  document.getElementById('headerSub').textContent = `${state.vehicle.name} • Odômetro: ${fmtNum(state.vehicle.currentOdometer)} km`;
  const badge = document.getElementById('dbBadge');
  if (badge) badge.textContent = `Salvo (${backendName})`;

  document.querySelectorAll('.nav-btn').forEach(b => {
    const act = b.getAttribute('data-tab') === activeTab;
    b.className = `nav-btn px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap ${act ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'}`;
  });

  const maintList = state.maintenanceItems.map(item => ({ item, ...getMaintenanceStatus(item, state.vehicle.currentOdometer, state.vehicle.maintAlertKm) }));
  renderBanner(maintList);

  const main = document.getElementById('mainView');
  if (activeTab === 'dashboard') main.innerHTML = renderDashboard(maintList);
  else if (activeTab === 'trips') main.innerHTML = renderTrips();
  else if (activeTab === 'fuel') main.innerHTML = renderFuel();
  else if (activeTab === 'maintenance') main.innerHTML = renderMaintenance(maintList);
  else if (activeTab === 'backup') main.innerHTML = renderBackup();

  bindDynamicForms();
  if (window.lucide) window.lucide.createIcons();
}

function bindDynamicForms() {
  const tf = document.getElementById('tripForm');
  if (tf) {
    tf.addEventListener('submit', async (e) => {
      e.preventDefault();
      const type = document.getElementById('tType').value;
      const kmStart = Number(document.getElementById('tStart').value);
      const kmEnd = Number(document.getElementById('tEnd').value);
      if (kmEnd <= kmStart) { showToast('KM retorno deve ser maior que KM saída.', 'error'); return; }
      const calc = calcTripValues(type, kmStart, kmEnd, document.getElementById('tEarn').value, state.vehicle.costPerKm);
      state.trips.push({ id: createId('trip'), date: document.getElementById('tDate').value, type, kmStart, kmEnd, ...calc, note: document.getElementById('tNote').value.trim(), updatedAt: new Date().toISOString() });
      recalcCurrentOdometer(state, kmEnd);
      await persist();
      render();
      showToast('KM salvo!');
    });
  }
  const ff = document.getElementById('fuelForm');
  if (ff) {
    ff.addEventListener('submit', async (e) => {
      e.preventDefault();
      const km = Number(document.getElementById('fKm').value);
      const totalValue = Number(document.getElementById('fVal').value);
      const pricePerLiter = Number(document.getElementById('fPrice').value);
      const liters = Number((totalValue / pricePerLiter).toFixed(2));
      state.fuelLogs.push({ id: createId('fuel'), date: document.getElementById('fDate').value, km, totalValue, pricePerLiter, liters, fuelType: document.getElementById('fType').value, payment: 'PIX', station: '', fullTank: document.getElementById('fFull').checked, updatedAt: new Date().toISOString() });
      recalcCurrentOdometer(state, km);
      await persist();
      render();
      showToast('Abastecimento salvo!');
    });
  }
  const imp = document.getElementById('impJson');
  if (imp) {
    imp.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const r = new FileReader();
      r.onload = () => {
        try {
          const data = parseJsonBackup(r.result);
          openConfirmModal('Restaurar Backup?', `Encontrados ${data.trips.length} registros de KM. Substituir dados atuais?`, 'Restaurar', async () => {
            state = data;
            applyTheme(state.theme);
            await persist();
            render();
            showToast('Backup restaurado!');
          });
        } catch (err) {
          showToast('Arquivo JSON inválido.', 'error');
        }
      };
      r.readAsText(file);
    });
  }
}

document.addEventListener('click', async (e) => {
  const tabEl = e.target.closest('[data-tab]');
  if (tabEl) { activeTab = tabEl.getAttribute('data-tab'); render(); return; }
  const actEl = e.target.closest('[data-action]');
  if (!actEl) return;
  const action = actEl.getAttribute('data-action');
  const id = actEl.getAttribute('data-id');

  if (action === 'toggle-theme') {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(state.theme);
    await persist();
  } else if (action === 'close-modal') closeModal();
  else if (action === 'del-trip') {
    state.trips = state.trips.filter(t => t.id !== id);
    await persist(); render(); showToast('Registro excluído.');
  } else if (action === 'del-fuel') {
    state.fuelLogs = state.fuelLogs.filter(f => f.id !== id);
    await persist(); render(); showToast('Abastecimento excluído.');
  } else if (action === 'done-maint') {
    const item = state.maintenanceItems.find(m => m.id === id);
    if (!item) return;
    item.lastKm = state.vehicle.currentOdometer;
    item.lastDate = getTodayISO();
    await persist(); render(); showToast(`"${item.name}" atualizada para ${fmtNum(item.lastKm)} km!`);
  } else if (action === 'exp-json') { exportJsonBackup(state); showToast('Backup JSON baixado!'); }
  else if (action === 'exp-csv-trips') { exportTripsCsv(state.trips); showToast('CSV KM exportado!'); }
  else if (action === 'exp-csv-maint') { exportMaintenanceCsv(state.maintenanceItems, state.vehicle.currentOdometer, state.vehicle.maintAlertKm); showToast('CSV Manutenção exportado!'); }
});

async function boot() {
  const res = await loadLocalState();
  state = res.state;
  backendName = res.backend;
  applyTheme(state.theme);
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
