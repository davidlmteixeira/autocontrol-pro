export const APP_CONFIG = {
  name: 'AutoControl Pro',
  version: '2.0.0',
  dbName: 'AutoControlProDB',
  dbVersion: 1,
  storeName: 'app_state',
  stateKey: 'main_state',
  localStorageKey: 'autocontrol_pro_backup_v2',
  defaults: {
    vehicleName: 'Chevrolet Meriva 2012 1.4 Max',
    costPerKm: 0.67,
    maintAlertKm: 500,
    fuelAlerts: [90, 95, 100]
  },
  // Preencheremos na Etapa 6 (Supabase)
  supabase: {
    url: 'https://tjyaasqgzccmfjdhibvj.supabase.co',
    anonKey: 'sb_publishable_5MVNDodj69WyE7A1oTwVkg_3BiU16vr'
  }
};
