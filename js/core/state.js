import { APP_CONFIG } from '../config.js';

export function getDefaultState() {
  return {
    version: APP_CONFIG.version,
    theme: 'light',
    lastSavedAt: new Date().toISOString(),
    lastBackupAt: null,
    syncStatus: 'local',
    vehicle: {
      name: APP_CONFIG.defaults.vehicleName,
      plate: '',
      currentOdometer: 271180,
      costPerKm: APP_CONFIG.defaults.costPerKm,
      maintAlertKm: APP_CONFIG.defaults.maintAlertKm,
      fuelAlert1: APP_CONFIG.defaults.fuelAlerts[0],
      fuelAlert2: APP_CONFIG.defaults.fuelAlerts[1],
      fuelAlert3: APP_CONFIG.defaults.fuelAlerts[2]
    },
    trips: [
      {
        id: 'trip_init_1',
        date: '2026-12-09',
        type: 'uber',
        kmStart: 271115,
        kmEnd: 271176,
        km: 61,
        earnings: 142.58,
        costPerKm: 0.67,
        cost: 40.87,
        profit: 101.71,
        note: 'Uber — Jacareí / região',
        updatedAt: new Date().toISOString()
      },
      {
        id: 'trip_init_2',
        date: '2026-12-09',
        type: 'pessoal',
        kmStart: 271176,
        kmEnd: 271180,
        km: 4,
        earnings: 0,
        costPerKm: 0,
        cost: 0,
        profit: 0,
        note: 'Deslocamento pessoal',
        updatedAt: new Date().toISOString()
      }
    ],
    fuelLogs: [
      {
        id: 'fuel_init_1',
        date: '2026-12-09',
        km: 271115,
        totalValue: 75.0,
        pricePerLiter: 5.99,
        liters: 12.52,
        fuelType: 'Gasolina',
        payment: 'PIX',
        station: 'Posto habitual',
        fullTank: false,
        updatedAt: new Date().toISOString()
      }
    ],
    maintenanceItems: [
      { id: 'maint_oleo', name: 'Troca de óleo e filtro do motor', category: 'Motor', intervalKm: 5000, lastKm: 266600, lastDate: '2026-09-10', lastCost: 220, notes: 'Óleo 5W30 + filtro' },
      { id: 'maint_filtro_comb', name: 'Filtro de combustível e filtro de ar', category: 'Filtros', intervalKm: 10000, lastKm: 261500, lastDate: '2026-06-15', lastCost: 95, notes: 'Verificar mangueiras na troca' },
      { id: 'maint_freio', name: 'Pastilhas de freio dianteiras', category: 'Freios', intervalKm: 20000, lastKm: 251050, lastDate: '2025-12-20', lastCost: 180, notes: 'Conferir espessura dos discos' },
      { id: 'maint_alinhamento', name: 'Alinhamento, balanceamento e rodízio', category: 'Pneus', intervalKm: 10000, lastKm: 263000, lastDate: '2026-07-02', lastCost: 140, notes: 'Rodízio dianteiro/traseiro' },
      { id: 'maint_velas', name: 'Velas e cabos de ignição', category: 'Ignição', intervalKm: 30000, lastKm: 245000, lastDate: '2025-08-10', lastCost: 260, notes: 'Conferir folga dos eletrodos' },
      { id: 'maint_correia', name: 'Correia dentada e tensor', category: 'Motor', intervalKm: 50000, lastKm: 230000, lastDate: '2024-11-05', lastCost: 480, notes: 'Avaliar bomba d’água junto' }
    ],
    serviceHistory: [
      { id: 'hist_init_1', date: '2026-09-10', km: 266600, name: 'Troca de óleo e filtro do motor', category: 'Motor', cost: 220, place: 'Troca própria / oficina', notes: 'Referência inicial' }
    ]
  };
}

export function recalcCurrentOdometer(state, candidateKm = 0) {
  let maxKm = Number(state.vehicle.currentOdometer) || 0;
  if (Number.isFinite(candidateKm) && candidateKm > maxKm) maxKm = candidateKm;
  state.trips.forEach(t => { if ((Number(t.kmEnd) || 0) > maxKm) maxKm = Number(t.kmEnd); });
  state.fuelLogs.forEach(f => { if ((Number(f.km) || 0) > maxKm) maxKm = Number(f.km); });
  state.serviceHistory.forEach(s => { if ((Number(s.km) || 0) > maxKm) maxKm = Number(s.km); });
  state.vehicle.currentOdometer = maxKm;
  return maxKm;
}
