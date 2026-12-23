import { ExportOptions, NetworkScenario, SimulationResponse, UnitSystem } from './types';

const API_BASE = '/api';

async function handleJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) detail = typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail);
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return res.json();
}

export async function fetchSampleScenario(): Promise<NetworkScenario> {
  const res = await fetch(`${API_BASE}/scenario/sample`);
  return handleJson<NetworkScenario>(res);
}

export async function runSimulationApi(scenario: NetworkScenario): Promise<SimulationResponse> {
  const res = await fetch(`${API_BASE}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(scenario),
  });
  return handleJson<SimulationResponse>(res);
}

export async function uploadTopologyApi(
  file: File,
  unitSystem: UnitSystem,
  baseMva: number
): Promise<{ scenario: NetworkScenario; message: string }> {
  const form = new FormData();
  form.append('file', file);
  form.append('unit_system', unitSystem);
  form.append('base_mva', String(baseMva));
  const res = await fetch(`${API_BASE}/import/topology`, { method: 'POST', body: form });
  return handleJson(res);
}

export async function uploadMeasurementsApi(
  file: File,
  scenario: NetworkScenario,
  unitSystem: UnitSystem
): Promise<{
  scenario: NetworkScenario;
  summary: { mode: string; timesteps: number; matched_buses: string[]; unmatched_buses: string[] };
}> {
  const form = new FormData();
  form.append('file', file);
  form.append('scenario_json', JSON.stringify(scenario));
  form.append('unit_system', unitSystem);
  const res = await fetch(`${API_BASE}/import/measurements`, { method: 'POST', body: form });
  return handleJson(res);
}

export async function exportSimulationApi(
  scenario: NetworkScenario,
  options: ExportOptions
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(`${API_BASE}/export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario, options }),
  });
  if (!res.ok) {
    let detail = `导出失败 (${res.status})`;
    try {
      const err = await res.json();
      if (err.detail) detail = err.detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="([^"]+)"/);
  const ext = options.format === 'xlsx' ? 'xlsx' : options.format === 'csv_zip' ? 'zip' : 'json';
  const filename = match ? match[1] : `distribution_sim.${ext}`;
  const blob = await res.blob();
  return { blob, filename };
}

export function getTemplateXlsxUrl(): string {
  return `${API_BASE}/templates/xlsx`;
}

export function getMeasurementsTemplateCsvUrl(
  mode: 'single_point' | 'time_series',
  unitSystem: UnitSystem
): string {
  return `${API_BASE}/templates/measurements-csv?mode=${mode}&unit_system=${unitSystem}`;
}
