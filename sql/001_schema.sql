-- AutoControl Pro: Schema relacional PostgreSQL (Supabase)

CREATE TABLE IF NOT EXISTS vehicles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  plate TEXT DEFAULT '',
  current_odometer NUMERIC(10,1) NOT NULL DEFAULT 0,
  cost_per_km NUMERIC(10,2) NOT NULL DEFAULT 0.67,
  maint_alert_km INTEGER NOT NULL DEFAULT 500,
  fuel_alert_1 INTEGER NOT NULL DEFAULT 90,
  fuel_alert_2 INTEGER NOT NULL DEFAULT 95,
  fuel_alert_3 INTEGER NOT NULL DEFAULT 100,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('uber', 'pessoal')),
  km_start NUMERIC(10,1) NOT NULL,
  km_end NUMERIC(10,1) NOT NULL,
  km NUMERIC(10,1) NOT NULL,
  earnings NUMERIC(10,2) NOT NULL DEFAULT 0,
  cost_per_km NUMERIC(10,2) NOT NULL DEFAULT 0,
  cost NUMERIC(10,2) NOT NULL DEFAULT 0,
  profit NUMERIC(10,2) NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS fuel_logs (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  km NUMERIC(10,1) NOT NULL,
  total_value NUMERIC(10,2) NOT NULL,
  price_per_liter NUMERIC(10,3) NOT NULL,
  liters NUMERIC(10,2) NOT NULL,
  fuel_type TEXT NOT NULL,
  payment TEXT NOT NULL,
  station TEXT DEFAULT '',
  full_tank BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS maintenance_rules (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  interval_km INTEGER NOT NULL,
  last_km NUMERIC(10,1) NOT NULL,
  last_date DATE,
  last_cost NUMERIC(10,2) DEFAULT 0,
  notes TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS service_history (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  km NUMERIC(10,1) NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  cost NUMERIC(10,2) DEFAULT 0,
  place TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_trips_user_date ON trips(user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_fuel_user_km ON fuel_logs(user_id, km DESC);
CREATE INDEX IF NOT EXISTS idx_maint_user ON maintenance_rules(user_id);
CREATE INDEX IF NOT EXISTS idx_hist_user_date ON service_history(user_id, date DESC);
