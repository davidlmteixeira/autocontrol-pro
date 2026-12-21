import { getTodayISO } from '../core/format.js';
import { getMaintenanceStatus } from '../core/calculations.js';

function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvEscape(v) {
  const s = String(v == null ? '' : v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportJsonBackup(state) {
  const filename = `autocontrol-backup-${getTodayISO()}.json`;
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'AutoControl Pro',
    schemaVersion: 2,
    data: state
  };
  downloadFile(JSON.stringify(payload, null, 2), filename, 'application/json');
  return filename;
}

export function parseJsonBackup(rawText) {
  const parsed = JSON.parse(String(rawText));
  const data = parsed && parsed.data ? parsed.data : parsed;
  if (!data || !data.vehicle || !Array.isArray(data.trips) || !Array.isArray(data.maintenanceItems)) {
    throw new Error('Estrutura de backup invalida.');
  }
  return data;
}

export function exportTripsCsv(trips) {
  const header = ['Data', 'Tipo', 'KM_Saida', 'KM_Retorno', 'KM_Rodados', 'Ganho_Bruto', 'Custo_Estimado', 'Lucro', 'Observacao'];
  const rows = trips.map(t => [t.date, t.type, t.kmStart, t.kmEnd, t.km, t.earnings, t.cost, t.profit, t.note].map(csvEscape).join(';'));
  const filename = `autocontrol-km-${getTodayISO()}.csv`;
  downloadFile('\uFEFF' + [header.join(';'), ...rows].join('\n'), filename, 'text/csv;charset=utf-8');
  return filename;
}

export function exportMaintenanceCsv(items, currentOdometer, alertKm) {
  const header = ['Item', 'Categoria', 'Ultima_Troca_KM', 'Intervalo_KM', 'Proximo_Venc_KM', 'Faltam_KM', 'Status'];
  const rows = items.map(m => {
    const s = getMaintenanceStatus(m, currentOdometer, alertKm);
    return [m.name, m.category, m.lastKm, m.intervalKm, s.nextDueKm, s.remainingKm, s.label].map(csvEscape).join(';');
  });
  const filename = `autocontrol-manutencao-${getTodayISO()}.csv`;
  downloadFile('\uFEFF' + [header.join(';'), ...rows].join('\n'), filename, 'text/csv;charset=utf-8');
  return filename;
}
