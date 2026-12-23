export type BusType = 'SLACK' | 'PQ' | 'PV';
export type UnitSystem = 'physical' | 'pu';
export type DefaultProfileMode = 'constant' | 'typical_daily';
export type ProfileCategory = 'load' | 'commercial' | 'pv_gen' | 'storage' | 'flat';

export interface SinglePointOverride {
  p_kw?: number | null;
  q_kvar?: number | null;
  v_pu?: number | null;
  measured_p_kw?: number | null;
  measured_q_kvar?: number | null;
  measured_v_kv?: number | null;
  measured_i_a?: number | null;
  source?: string;
}

export interface BusModel {
  bus_id: string;
  name: string;
  bus_type: BusType;
  base_kv: number;
  default_p_kw: number;
  default_q_kvar: number;
  default_v_pu: number;
  q_min_kvar: number;
  q_max_kvar: number;
  g_shunt_kw: number;
  b_shunt_kvar: number;
  v_min_pu: number;
  v_max_pu: number;
  profile_category: ProfileCategory;
  is_pcc: boolean;
  x: number;
  y: number;
  single_override?: SinglePointOverride | null;
}

export interface BranchModel {
  branch_id: string;
  name: string;
  from_bus: string;
  to_bus: string;
  r_ohm: number;
  x_ohm: number;
  b_siemens: number;
  tap_ratio: number;
  shift_deg: number;
  rate_a_kva: number;
  in_service: boolean;
  is_pcc_feeder: boolean;
}

export interface BusTimeSeriesOverride {
  p_kw?: (number | null)[] | null;
  q_kvar?: (number | null)[] | null;
  v_pu?: (number | null)[] | null;
  measured_p_kw?: (number | null)[] | null;
  measured_q_kvar?: (number | null)[] | null;
  measured_v_kv?: (number | null)[] | null;
  measured_i_a?: (number | null)[] | null;
  source?: string;
}

export interface TimeSeriesConfig {
  enabled: boolean;
  timestamps: string[];
  fallback_mode: DefaultProfileMode;
  bus_overrides: Record<string, BusTimeSeriesOverride>;
}

export interface SolverSettings {
  tolerance: number;
  max_iterations: number;
  enforce_q_limits: boolean;
  v_min_pu: number;
  v_max_pu: number;
}

export interface NetworkScenario {
  name: string;
  description: string;
  base_mva: number;
  buses: BusModel[];
  branches: BranchModel[];
  time_series: TimeSeriesConfig;
  solver_settings: SolverSettings;
}

export interface BusStepResult {
  bus_id: string;
  name: string;
  configured_type: BusType;
  effective_type: BusType;
  q_limit_status: 'OK' | 'Q_MAX' | 'Q_MIN';
  is_overridden: boolean;
  p_kw: number;
  q_kvar: number;
  v_kv: number;
  i_a: number;
  p_pu: number;
  q_pu: number;
  v_pu: number;
  i_pu: number;
  v_angle_deg: number;
  v_violation: 'OK' | 'UNDER' | 'OVER';
  measured_p_kw?: number | null;
  measured_q_kvar?: number | null;
  measured_v_kv?: number | null;
  measured_i_a?: number | null;
  err_p_kw?: number | null;
  err_q_kvar?: number | null;
  err_v_kv?: number | null;
  err_i_a?: number | null;
}

export interface BranchStepResult {
  branch_id: string;
  name: string;
  from_bus: string;
  to_bus: string;
  in_service: boolean;
  is_pcc_feeder: boolean;
  p_from_kw: number;
  q_from_kvar: number;
  p_to_kw: number;
  q_to_kvar: number;
  p_loss_kw: number;
  q_loss_kvar: number;
  i_from_a: number;
  i_to_a: number;
  i_max_a: number;
  i_max_pu: number;
  loading_pct: number;
  p_from_pu: number;
  q_from_pu: number;
  p_to_pu: number;
  q_to_pu: number;
}

export interface PowerFlowStepResult {
  step_index: number;
  timestamp: string;
  converged: boolean;
  iterations: number;
  max_mismatch_pu: number;
  message: string;
  total_gen_p_kw: number;
  total_gen_q_kvar: number;
  total_load_p_kw: number;
  total_load_q_kvar: number;
  total_loss_p_kw: number;
  total_loss_q_kvar: number;
  pcc_p_kw: number;
  pcc_q_kvar: number;
  pcc_v_kv: number;
  pcc_v_pu: number;
  pcc_i_a: number;
  pcc_feeder_p_kw: number;
  pcc_feeder_q_kvar: number;
  pcc_feeder_i_a: number;
  min_v_pu: number;
  max_v_pu: number;
  min_v_bus: string;
  max_v_bus: string;
  q_limited_buses: string[];
  buses: BusStepResult[];
  branches: BranchStepResult[];
}

export interface ResidualMetrics {
  has_measurements: boolean;
  v_mae_kv?: number | null;
  v_rmse_kv?: number | null;
  v_max_err_kv?: number | null;
  i_mae_a?: number | null;
  i_rmse_a?: number | null;
  i_max_err_a?: number | null;
  p_mae_kw?: number | null;
  q_mae_kvar?: number | null;
  sample_count: number;
}

export interface SimulationResponse {
  mode: 'single_point' | 'time_series';
  base_mva: number;
  timestamps: string[];
  all_converged: boolean;
  steps: PowerFlowStepResult[];
  residuals: ResidualMetrics;
}

export interface ExportOptions {
  format: 'xlsx' | 'csv_zip' | 'json';
  unit_system: UnitSystem;
  layout: 'long' | 'wide' | 'both';
  include_branch_flows: boolean;
  include_voltage_angle: boolean;
  add_gaussian_noise: boolean;
  noise_std_p_pct: number;
  noise_std_q_pct: number;
  noise_std_v_pct: number;
  noise_std_i_pct: number;
  random_seed: number | null;
}
