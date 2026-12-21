export function calcTripValues(type, kmStart, kmEnd, earnings, costPerKm) {
  const start = Number(kmStart) || 0;
  const end = Number(kmEnd) || 0;
  const km = end > start ? Number((end - start).toFixed(1)) : 0;
  if (type !== 'uber') {
    return { km, earnings: 0, costPerKm: 0, cost: 0, profit: 0 };
  }
  const earn = Math.max(0, Number(earnings) || 0);
  const rate = Math.max(0, Number(costPerKm) || 0);
  const cost = Number((km * rate).toFixed(2));
  const profit = Number((earn - cost).toFixed(2));
  return { km, earnings: earn, costPerKm: rate, cost, profit };
}

export function getMaintenanceStatus(item, currentOdometer, alertKm = 500) {
  const currentKm = Number(currentOdometer) || 0;
  const threshold = Number(alertKm) || 500;
  const lastKm = Number(item.lastKm) || 0;
  const interval = Number(item.intervalKm) || 0;
  const nextDueKm = lastKm + interval;
  const remainingKm = nextDueKm - currentKm;
  const usedKm = Math.max(0, currentKm - lastKm);
  const pct = interval > 0 ? Math.min(100, Math.max(0, (usedKm / interval) * 100)) : 0;

  let status = 'ok';
  let label = 'Em dia';
  if (remainingKm <= 0) {
    status = 'overdue';
    label = 'VENCIDO';
  } else if (remainingKm <= threshold) {
    status = 'warning';
    label = 'PROVIDENCIAR';
  }
  return { nextDueKm, remainingKm, usedKm, pct, status, label, threshold };
}

export function getLastFuelLog(fuelLogs) {
  if (!fuelLogs || !fuelLogs.length) return null;
  return [...fuelLogs].sort((a, b) => (Number(b.km) || 0) - (Number(a.km) || 0))[0];
}

export function getFuelCycleInfo(state) {
  const last = getLastFuelLog(state.fuelLogs);
  const currentKm = Number(state.vehicle.currentOdometer) || 0;
  if (!last) {
    return { hasFuel: false, last: null, drivenKm: 0, estimatedCost: 0, uberEarningsSince: 0, netSince: 0, level: 'none' };
  }
  const drivenKm = Math.max(0, currentKm - (Number(last.km) || 0));
  const rate = Number(state.vehicle.costPerKm) || 0.67;
  const estimatedCost = drivenKm * rate;
  const uberEarningsSince = state.trips
    .filter(t => t.type === 'uber' && Number(t.kmEnd) > Number(last.km))
    .reduce((acc, t) => acc + (Number(t.earnings) || 0), 0);
  const netSince = uberEarningsSince - estimatedCost;
  const a1 = Number(state.vehicle.fuelAlert1) || 90;
  const a2 = Number(state.vehicle.fuelAlert2) || 95;
  const a3 = Number(state.vehicle.fuelAlert3) || 100;
  let level = 'ok';
  if (drivenKm >= a3) level = 'crit';
  else if (drivenKm >= a2) level = 'high';
  else if (drivenKm >= a1) level = 'warn';
  return { hasFuel: true, last, drivenKm, estimatedCost, uberEarningsSince, netSince, level, a1, a2, a3 };
}

export function getFuelAverageStats(fuelLogs, currentOdometer) {
  const sortedAsc = [...(fuelLogs || [])].sort((a, b) => (Number(a.km) || 0) - (Number(b.km) || 0));
  let exactDist = 0;
  let exactLiters = 0;
  let totalDist = 0;
  let totalLiters = 0;
  let totalSpend = 0;
  let lastFullIdx = -1;
  let litersSinceFull = 0;
  const perLogMap = {};

  for (let i = 0; i < sortedAsc.length; i++) {
    const cur = sortedAsc[i];
    const curKm = Number(cur.km) || 0;
    const curL = Number(cur.liters) || 0;
    const curVal = Number(cur.totalValue) || 0;
    totalSpend += curVal;

    if (i > 0) {
      const prev = sortedAsc[i - 1];
      const dist = Math.max(0, curKm - (Number(prev.km) || 0));
      const prevL = Number(prev.liters) || 0;
      const refLiters = cur.fullTank ? curL : (prevL > 0 ? prevL : curL);
      if (dist > 0 && refLiters > 0) {
        perLogMap[cur.id] = { dist, kmL: dist / refLiters, exact: Boolean(cur.fullTank && prev.fullTank) };
      }
      if (dist > 0 && curL > 0) {
        totalDist += dist;
        totalLiters += curL;
      }
    }

    if (lastFullIdx >= 0) {
      litersSinceFull += curL;
      if (cur.fullTank) {
        const fullDist = Math.max(0, curKm - (Number(sortedAsc[lastFullIdx].km) || 0));
        if (fullDist > 0 && litersSinceFull > 0) {
          const prevDist = i > 0 ? Math.max(0, curKm - (Number(sortedAsc[i - 1].km) || 0)) : fullDist;
          perLogMap[cur.id] = { dist: prevDist, kmL: fullDist / litersSinceFull, exact: true };
          exactDist += fullDist;
          exactLiters += litersSinceFull;
        }
        lastFullIdx = i;
        litersSinceFull = 0;
      }
    } else if (cur.fullTank) {
      lastFullIdx = i;
      litersSinceFull = 0;
    }
  }

  const isExact = exactDist > 0 && exactLiters > 0;
  const avgKmL = isExact ? exactDist / exactLiters : (totalDist > 0 && totalLiters > 0 ? totalDist / totalLiters : 0);
  const avgCostPerKm = totalDist > 0 ? totalSpend / totalDist : 0;

  let cycleAvgKmL = 0;
  if (sortedAsc.length >= 1) {
    const last = sortedAsc[sortedAsc.length - 1];
    const driven = Math.max(0, (Number(currentOdometer) || 0) - (Number(last.km) || 0));
    const l = Number(last.liters) || 0;
    if (driven > 0 && l > 0) cycleAvgKmL = driven / l;
  }

  return { avgKmL, isExact, avgCostPerKm, cycleAvgKmL, perLogMap };
}
