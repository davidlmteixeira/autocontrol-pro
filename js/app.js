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

function fuelAvgText(fs) {
  if (fs.avgKmL > 0) return `${fmtNum(fs.avgKmL, 2)} km/L${fs.isExact ? '' : ' est.'}`;
  if (fs.cycleAvgKmL > 0) return `${fmtNum(fs.cycleAvgKmL, 2)} km/L parc.`;
  return '--';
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
  const topMaint = [...maintList].sort((a, b) => a.remainingKm - b.remainingKm).slice(0, 4);

  return `
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
        <div class="flex justify-between items-center"><p class="text-xs text-slate-500">Odômetro</p><button type="button" data-action="edit-vehicle" class="text-[11px] font-semibold text-blue-600 hover:underline">Editar</button></div>
        <p class="text-xl font-extrabold mt-1">${fmtNum(state.vehicle.currentOdometer)} km</p>
      </div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Uber / Pessoal</p><p class="text-xl font-extrabold mt-1 text-blue-600">${fmtNum(uberKm)} <span class="text-slate-400 text-sm">/ ${fmtNum(persKm)}</span></p></div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Lucro Uber</p><p class="text-xl font-extrabold mt-1 text-emerald-600">${fmtBRL(profit)}</p></div>
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4"><p class="text-xs text-slate-500">Média Combustível</p><p class="text-xl font-extrabold mt-1 text-emerald-600">${fuelAvgText(fs)}</p></div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <div class="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
        <div class="flex justify-between items-center"><h2 class="font-bold text-base">Próximas Manutenções (alerta ≤ ${state.vehicle.maintAlertKm} km)</h2><button type="button" data-tab="maintenance" class="text-xs font-semibold text-blue-600 hover:underline">Gerenciar</button></div>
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
            <div class="flex justify-between pt-1 border-t border-slate-100 dark:border-slate-800"><span>Média atual:</span><span class="font-bold text-emerald-600">${fuelAvgText(fs)}</span></div>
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
              <div class="flex items-center gap-2 shrink-0">
                ${t.type === 'uber' ? `<span class="font-bold text-emerald-600 mr-1">${fmtBRL(t.profit)}</span>` : ''}
                <button type="button" data-action="edit-trip" data-id="${escHtml(t.id)}" class="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">Editar</button>
                <button type="button" data-action="del-trip" data-id="${escHtml(t.id)}" class="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 text-rose-600 text-xs font-semibold">Excluir</button>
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
  const fc = getFuelCycleInfo(state);
  const rows = [...state.fuelLogs].sort((a, b) => Number(b.km) - Number(a.km));
  const costKmTxt = fs.avgCostPerKm > 0
    ? `${fmtBRL(fs.avgCostPerKm)}/km`
    : (fc.hasFuel && fs.cycleAvgKmL > 0 ? `${fmtBRL((Number(fc.last.pricePerLiter) || 0) / fs.cycleAvgKmL)}/km` : '--');
  return `
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <form id="fuelForm" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 h-fit">
        <h2 class="font-bold text-base">Registrar Abastecimento</h2>
        <input id="fDate" type="date" value="${getTodayISO()}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <input id="fKm" type="number" step="0.1" value="${state.vehicle.currentOdometer}" placeholder="KM atual" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        <div class="grid grid-cols-2 gap-2">
          <input id="fVal" type="number" step="0.01" min="0.01" placeholder="Valor (R$)" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
          <input id="fPrice" type="number" step="0.001" min="0.01" value="${fc.hasFuel ? fc.last.pricePerLiter : ''}" placeholder="Preço/L" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm" />
        </div>
        <select id="fType" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm"><option>Gasolina</option><option>Etanol</option><option>GNV</option></select>
        <label class="flex items-center gap-2 text-sm"><input id="fFull" type="checkbox" /> Tanque cheio</label>
        <div id="fuelPreviewBox" class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs flex justify-between">
          <span>Litros: <strong id="prevLiters">0,00 L</strong></span>
          <span>Média est.: <strong id="prevAvg" class="text-emerald-600">--</strong></span>
        </div>
        <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold">Salvar Abastecimento</button>
      </form>
      <div class="lg:col-span-2 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-2xl p-4">
            <div class="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Média Geral de Consumo</div>
            <div class="text-2xl font-extrabold text-emerald-700 dark:text-emerald-300 mt-0.5">${fuelAvgText(fs)}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${fs.isExact ? 'Exata (tanque cheio)' : 'Baseada no ciclo / parcial'}</div>
          </div>
          <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
            <div class="text-xs font-semibold text-slate-500">Custo Combustível / KM</div>
            <div class="text-2xl font-extrabold mt-0.5">${costKmTxt}</div>
            <div class="text-[11px] text-slate-500 mt-0.5">${fc.hasFuel ? 'Últ. preço: ' + fmtBRL(fc.last.pricePerLiter) + '/L' : 'Sem abastecimento'}</div>
          </div>
        </div>
        <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 divide-y divide-slate-100 dark:divide-slate-800">
          ${rows.map(f => {
            const st = fs.perLogMap[f.id];
            return `<div class="py-3 flex justify-between items-center gap-2 text-xs sm:text-sm">
              <div><strong>${fmtNum(f.km)} km</strong> • ${escHtml(f.fuelType)} ${f.fullTank ? '(Cheio)' : ''}<div class="text-xs text-slate-500">${fmtDate(f.date)} • ${fmtNum(f.liters, 2)} L (${fmtBRL(f.pricePerLiter)}/L)${st ? ' • <strong class="text-emerald-600">' + fmtNum(st.kmL, 2) + ' km/L' + (st.exact ? '' : ' est.') + '</strong>' : ''}</div></div>
              <div class="flex items-center gap-2 shrink-0">
                <strong class="mr-1">${fmtBRL(f.totalValue)}</strong>
                <button type="button" data-action="edit-fuel" data-id="${escHtml(f.id)}" class="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold">Editar</button>
                <button type="button" data-action="del-fuel" data-id="${escHtml(f.id)}" class="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 text-rose-600 text-xs font-semibold">Excluir</button>
              </div>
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
    <div class="flex justify-between items-center">
      <p class="text-xs text-slate-500">Alertas automáticos faltando <strong>${state.vehicle.maintAlertKm} km</strong> ou menos para vencer.</p>
      <button type="button" data-action="new-maint" class="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold">+ Nova Manutenção</button>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      ${sorted.map(m => `
        <div class="bg-white dark:bg-slate-900 border ${m.status === 'overdue' ? 'border-rose-300 dark:border-rose-800' : m.status === 'warning' ? 'border-amber-300 dark:border-amber-700' : 'border-slate-200 dark:border-slate-800'} rounded-2xl p-5 space-y-3">
          <div class="flex justify-between items-start gap-2">
            <div><div class="text-[11px] uppercase text-slate-400 font-semibold">${escHtml(m.item.category)}</div><h3 class="font-bold text-sm sm:text-base">${escHtml(m.item.name)}</h3></div>
            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${m.status === 'overdue' ? 'bg-rose-600 text-white' : m.status === 'warning' ? 'bg-amber-500 text-white' : 'bg-emerald-100 text-emerald-700'}">${m.label}</span>
          </div>
          <div class="text-xs text-slate-500">Última: ${fmtNum(m.item.lastKm)} km • Intervalo: ${fmtNum(m.item.intervalKm)} km • Próx.: <strong>${fmtNum(m.nextDueKm)} km</strong></div>
          <div class="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full ${m.status === 'overdue' ? 'bg-rose-500' : m.status === 'warning' ? 'bg-amber-500' : 'bg-emerald-500'}" style="width:${m.pct.toFixed(1)}%"></div></div>
          <div class="flex flex-wrap justify-between items-center gap-2 text-xs">
            <span class="font-semibold">${m.remainingKm <= 0 ? 'Venceu há ' + fmtNum(Math.abs(m.remainingKm)) : 'Faltam ' + fmtNum(m.remainingKm)} km</span>
            <div class="flex gap-1.5">
              <button type="button" data-action="edit-maint" data-id="${escHtml(m.item.id)}" class="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-semibold">Editar</button>
              <button type="button" data-action="del-maint" data-id="${escHtml(m.item.id)}" class="px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 font-semibold">Excluir</button>
              <button type="button" data-action="done-maint" data-id="${escHtml(m.item.id)}" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold">Realizada</button>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderBackup() {
  return `
    <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
      <div class="flex justify-between items-center">
        <h2 class="font-bold text-base">Backup e Configurações (${backendName})</h2>
        <button type="button" data-action="edit-vehicle" class="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold">Editar Veículo / Alertas</button>
      </div>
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

function openVehicleModal() {
  const v = state.vehicle;
  openModal('Editar Veículo, Odômetro e Alertas', `
    <form id="vehForm" class="space-y-3 text-sm">
      <div><label class="text-xs font-semibold">Veículo</label><input id="vName" type="text" required value="${escHtml(v.name)}" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
      <div class="grid grid-cols-2 gap-2">
        <div><label class="text-xs font-semibold">Odômetro atual (km)</label><input id="vOdo" type="number" step="0.1" required value="${v.currentOdometer}" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
        <div><label class="text-xs font-semibold">Custo Uber (R$/km)</label><input id="vCost" type="number" step="0.01" required value="${v.costPerKm}" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
      </div>
      <div><label class="text-xs font-semibold">Aviso Manutenção (km antes de vencer)</label><input id="vAlert" type="number" step="50" min="50" required value="${v.maintAlertKm}" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
      <div class="grid grid-cols-3 gap-2">
        <div><label class="text-[11px] font-semibold">Abast. 1</label><input id="vF1" type="number" value="${v.fuelAlert1}" class="w-full mt-1 px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
        <div><label class="text-[11px] font-semibold">Abast. 2</label><input id="vF2" type="number" value="${v.fuelAlert2}" class="w-full mt-1 px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
        <div><label class="text-[11px] font-semibold">Abast. 3</label><input id="vF3" type="number" value="${v.fuelAlert3}" class="w-full mt-1 px-2 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" /></div>
      </div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 text-white font-semibold">Salvar Alterações</button>
    </form>
  `);
  document.getElementById('vehForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.vehicle.name = document.getElementById('vName').value.trim() || 'Meu Veículo';
    state.vehicle.currentOdometer = Math.max(0, Number(document.getElementById('vOdo').value) || 0);
    state.vehicle.costPerKm = Math.max(0, Number(document.getElementById('vCost').value) || 0);
    state.vehicle.maintAlertKm = Math.max(50, Number(document.getElementById('vAlert').value) || 500);
    state.vehicle.fuelAlert1 = Number(document.getElementById('vF1').value) || 90;
    state.vehicle.fuelAlert2 = Number(document.getElementById('vF2').value) || 95;
    state.vehicle.fuelAlert3 = Number(document.getElementById('vF3').value) || 100;
    await persist(); closeModal(); render(); showToast('Dados do veículo atualizados!');
  });
}

function openEditTripModal(id) {
  const t = state.trips.find(x => x.id === id);
  if (!t) return;
  openModal('Editar Registro de KM', `
    <form id="etForm" class="space-y-3 text-sm">
      <select id="etType" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
        <option value="uber" ${t.type === 'uber' ? 'selected' : ''}>Uber / App</option>
        <option value="pessoal" ${t.type === 'pessoal' ? 'selected' : ''}>Pessoal</option>
      </select>
      <input id="etDate" type="date" value="${escHtml(t.date)}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <div class="grid grid-cols-2 gap-2">
        <input id="etStart" type="number" step="0.1" value="${t.kmStart}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
        <input id="etEnd" type="number" step="0.1" value="${t.kmEnd}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      </div>
      <input id="etEarn" type="number" step="0.01" value="${t.earnings || 0}" placeholder="Ganho Uber (R$)" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <input id="etNote" type="text" value="${escHtml(t.note || '')}" placeholder="Observação" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 text-white font-semibold">Atualizar KM</button>
    </form>
  `);
  document.getElementById('etForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const type = document.getElementById('etType').value;
    const kmStart = Number(document.getElementById('etStart').value);
    const kmEnd = Number(document.getElementById('etEnd').value);
    if (kmEnd <= kmStart) { showToast('KM retorno deve ser maior que KM saída.', 'error'); return; }
    const calc = calcTripValues(type, kmStart, kmEnd, document.getElementById('etEarn').value, state.vehicle.costPerKm);
    Object.assign(t, { date: document.getElementById('etDate').value, type, kmStart, kmEnd, ...calc, note: document.getElementById('etNote').value.trim(), updatedAt: new Date().toISOString() });
    recalcCurrentOdometer(state, kmEnd);
    await persist(); closeModal(); render(); showToast('KM atualizado!');
  });
}

function openEditFuelModal(id) {
  const f = state.fuelLogs.find(x => x.id === id);
  if (!f) return;
  openModal('Editar Abastecimento', `
    <form id="efForm" class="space-y-3 text-sm">
      <input id="efDate" type="date" value="${escHtml(f.date)}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <input id="efKm" type="number" step="0.1" value="${f.km}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <div class="grid grid-cols-2 gap-2">
        <input id="efVal" type="number" step="0.01" value="${f.totalValue}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
        <input id="efPrice" type="number" step="0.001" value="${f.pricePerLiter}" required class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      </div>
      <select id="efType" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
        ${['Gasolina', 'Etanol', 'GNV'].map(ft => `<option ${f.fuelType === ft ? 'selected' : ''}>${ft}</option>`).join('')}
      </select>
      <label class="flex items-center gap-2"><input id="efFull" type="checkbox" ${f.fullTank ? 'checked' : ''} /> Tanque cheio</label>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-semibold">Atualizar Abastecimento</button>
    </form>
  `);
  document.getElementById('efForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const totalValue = Number(document.getElementById('efVal').value);
    const pricePerLiter = Number(document.getElementById('efPrice').value);
    const km = Number(document.getElementById('efKm').value);
    Object.assign(f, {
      date: document.getElementById('efDate').value,
      km, totalValue, pricePerLiter,
      liters: Number((totalValue / pricePerLiter).toFixed(2)),
      fuelType: document.getElementById('efType').value,
      fullTank: document.getElementById('efFull').checked,
      updatedAt: new Date().toISOString()
    });
    recalcCurrentOdometer(state, km);
    await persist(); closeModal(); render(); showToast('Abastecimento atualizado!');
  });
}

function openMaintModal(id) {
  const m = id ? state.maintenanceItems.find(x => x.id === id) : null;
  openModal(m ? 'Editar Manutenção' : 'Nova Manutenção', `
    <form id="emForm" class="space-y-3 text-sm">
      <input id="emName" type="text" required value="${escHtml(m ? m.name : '')}" placeholder="Ex: Troca de óleo e filtro" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      <div class="grid grid-cols-2 gap-2">
        <select id="emCat" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
          ${['Motor', 'Filtros', 'Freios', 'Pneus', 'Ignição', 'Suspensão', 'Geral'].map(c => `<option ${m && m.category === c ? 'selected' : ''}>${c}</option>`).join('')}
        </select>
        <input id="emInt" type="number" step="100" required value="${m ? m.intervalKm : 5000}" placeholder="Intervalo km" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      </div>
      <div class="grid grid-cols-2 gap-2">
        <input id="emLastKm" type="number" required value="${m ? m.lastKm : state.vehicle.currentOdometer}" placeholder="Última troca km" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
        <input id="emDate" type="date" value="${escHtml(m ? m.lastDate : getTodayISO())}" class="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />
      </div>
      <button type="submit" class="w-full py-2.5 rounded-xl bg-blue-600 text-white font-semibold">Salvar Manutenção</button>
    </form>
  `);
  document.getElementById('emForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = {
      id: m ? m.id : createId('maint'),
      name: document.getElementById('emName').value.trim(),
      category: document.getElementById('emCat').value,
      intervalKm: Math.max(100, Number(document.getElementById('emInt').value) || 5000),
      lastKm: Math.max(0, Number(document.getElementById('emLastKm').value) || 0),
      lastDate: document.getElementById('emDate').value || getTodayISO(),
      lastCost: m ? m.lastCost || 0 : 0,
      notes: m ? m.notes || '' : ''
    };
    if (m) Object.assign(m, data); else state.maintenanceItems.push(data);
    await persist(); closeModal(); render(); showToast('Manutenção salva!');
  });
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
      await persist(); render(); showToast('KM salvo!');
    });
  }
  const ff = document.getElementById('fuelForm');
  if (ff) {
    const updFuelPrev = () => {
      const val = Number(document.getElementById('fVal').value) || 0;
      const price = Number(document.getElementById('fPrice').value) || 0;
      const km = Number(document.getElementById('fKm').value) || 0;
      const liters = price > 0 ? val / price : 0;
      const fc = getFuelCycleInfo(state);
      const dist = fc.hasFuel && km > fc.last.km ? km - fc.last.km : 0;
      const refL = document.getElementById('fFull').checked ? liters : (fc.hasFuel ? Number(fc.last.liters) : liters);
      document.getElementById('prevLiters').textContent = `${fmtNum(liters, 2)} L`;
      document.getElementById('prevAvg').textContent = (dist > 0 && refL > 0) ? `${fmtNum(dist / refL, 2)} km/L` : '--';
    };
    ['fVal', 'fPrice', 'fKm'].forEach(id => document.getElementById(id).addEventListener('input', updFuelPrev));
    document.getElementById('fFull').addEventListener('change', updFuelPrev);
    ff.addEventListener('submit', async (e) => {
      e.preventDefault();
      const km = Number(document.getElementById('fKm').value);
      const totalValue = Number(document.getElementById('fVal').value);
      const pricePerLiter = Number(document.getElementById('fPrice').value);
      const liters = Number((totalValue / pricePerLiter).toFixed(2));
      state.fuelLogs.push({ id: createId('fuel'), date: document.getElementById('fDate').value, km, totalValue, pricePerLiter, liters, fuelType: document.getElementById('fType').value, payment: 'PIX', station: '', fullTank: document.getElementById('fFull').checked, updatedAt: new Date().toISOString() });
      recalcCurrentOdometer(state, km);
      await persist(); render(); showToast('Abastecimento salvo!');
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
            state = data; applyTheme(state.theme); await persist(); render(); showToast('Backup restaurado!');
          });
        } catch (err) { showToast('Arquivo JSON inválido.', 'error'); }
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
    applyTheme(state.theme); await persist();
  } else if (action === 'close-modal') closeModal();
  else if (action === 'edit-vehicle') openVehicleModal();
  else if (action === 'edit-trip') openEditTripModal(id);
  else if (action === 'del-trip') {
    state.trips = state.trips.filter(t => t.id !== id);
    await persist(); render(); showToast('Registro excluído.');
  } else if (action === 'edit-fuel') openEditFuelModal(id);
  else if (action === 'del-fuel') {
    state.fuelLogs = state.fuelLogs.filter(f => f.id !== id);
    await persist(); render(); showToast('Abastecimento excluído.');
  } else if (action === 'new-maint') openMaintModal(null);
  else if (action === 'edit-maint') openMaintModal(id);
  else if (action === 'del-maint') {
    const item = state.maintenanceItems.find(m => m.id === id);
    if (!item) return;
    openConfirmModal('Excluir manutenção?', `Remover "${item.name}" da lista preventiva?`, 'Excluir', async () => {
      state.maintenanceItems = state.maintenanceItems.filter(m => m.id !== id);
      await persist(); render(); showToast('Manutenção excluída.');
    });
  }
  else if (action === 'done-maint') {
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
