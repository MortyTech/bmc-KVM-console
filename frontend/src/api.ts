export interface ServerRecord {
  id: number;
  name: string;
  address: string;
  port: number;
  username: string;
  notes: string;
}

export interface Server extends ServerRecord {
  brand?: string;
  model?: string;
  serial?: string;
  cpu?: string;
  memory_gib?: number;
  bios?: string;
  power?: string;
  health?: string;
  error?: string | null;
  loading?: boolean;
  /** Why the server is not OK; read only for servers that are not */
  problems?: Problem[];
}

export interface ServerInput {
  name: string;
  address: string;
  port: number;
  username: string;
  password: string | null;
  notes: string;
}

export interface Load {
  cpu: number | null;
  memory: number | null;
  io: number | null;
  system: number | null;
  cpu_power_w?: number[];
  power?: { now?: number; avg?: number; min?: number; max?: number; interval_min?: number };
}

export interface Ipmi {
  enabled: boolean | null;
  port?: number;
}

export interface Media {
  inserted: boolean;
  image: string | null;
  image_name?: string | null;
  boot_on_next_reset?: boolean | null;
}

export interface Volume {
  name: string;
  raid?: string | null;
  capacity_gb?: number | null;
  health?: string | null;
  drives: string[];
}

export interface Drive {
  name: string;
  model?: string;
  manufacturer?: string;
  serial?: string;
  media?: string;
  protocol?: string;
  capacity_gb?: number | null;
  speed_gbs?: number | null;
  life_left?: number | null;
  role?: string | null;
  failure_predicted?: boolean | null;
  temp_c?: number | null;
  power_on_hours?: number | null;
  health?: string | null;
}

export interface Controller {
  name: string;
  firmware?: string;
  mode?: string;
  cache_mb?: number;
  location?: string;
  health?: string | null;
  volumes: Volume[];
  drives: Drive[];
}

export interface Port {
  port: string | number;
  type?: string | null;
  mac?: string | null;
  link?: string | null;
  speed_mbps?: number | null;
}

export interface Adapter {
  name: string;
  location?: string;
  manufacturer?: string;
  firmware?: string;
  part_number?: string;
  serial?: string;
  health?: string | null;
  ports: Port[];
}

export interface PcieDevice {
  name: string;
  model?: string;
  manufacturer?: string;
  type?: string;
  slot?: string | null;
  link?: string | null;
  firmware?: string | null;
  health?: string | null;
}

export interface Inventory {
  storage: Controller[];
  network: Adapter[];
  pcie: PcieDevice[];
  errors: string[];
}

export interface Problem {
  component: string | null;
  severity: string;
  message: string | null;
  time: string | null;
  action: string | null;
  count: number;
  first: string | null;
}

export interface LogEntry {
  id: string;
  time: string | null;
  severity: string;
  message: string;
  category: string | null;
  action: string | null;
  repaired: boolean | null;
}

export interface Health {
  health: string;
  log_only: boolean;
  parts: { name: string; health: string; detail: string | null }[];
  problems: Problem[];
  events: LogEntry[];
  errors: string[];
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    let detail: unknown = r.statusText;
    try {
      detail = (await r.json()).detail ?? detail;
    } catch {
      /* not JSON: keep the status text */
    }
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return (r.status === 204 ? undefined : await r.json()) as T;
}

const at = (id: number, path: string) => `/api/servers/${id}${path}`;

export const api = {
  servers: () => call<ServerRecord[]>('GET', '/api/servers'),
  status: (id: number) => call<Server>('GET', at(id, '/status')),
  add: (s: ServerInput) => call<ServerRecord>('POST', '/api/servers', s),
  update: (id: number, s: ServerInput) => call<ServerRecord>('PUT', at(id, ''), s),
  remove: (id: number) => call<void>('DELETE', at(id, '')),
  power: (id: number, action: string) => call<unknown>('POST', at(id, '/power'), { action }),
  boot: (id: number, target: string) => call<unknown>('POST', at(id, '/boot'), { target }),
  console: (id: number, web: boolean) => call<{ url: string }>('POST', at(id, `/console${web ? '?web=true' : ''}`)),
  load: (id: number) => call<Load>('GET', at(id, '/load')),
  inventory: (id: number) => call<Inventory>('GET', at(id, '/inventory')),
  health: (id: number) => call<Health>('GET', at(id, '/health')),
  clearLog: (id: number) => call<void>('DELETE', at(id, '/log')),
  ipmi: (id: number) => call<Ipmi>('GET', at(id, '/ipmi')),
  setIpmi: (id: number, enabled: boolean) => call<Ipmi>('PUT', at(id, '/ipmi'), { enabled }),
  media: (id: number) => call<Media>('GET', at(id, '/vmedia')),
  insertMedia: (id: number, url: string, boot_once: boolean) =>
    call<Media>('POST', at(id, '/vmedia'), { url, boot_once }),
  ejectMedia: (id: number) => call<Media>('DELETE', at(id, '/vmedia')),
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
