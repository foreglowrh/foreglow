export interface Sign { id: number; kind: string; at: string; symbol?: string | null; source_url: string; note?: string | null }
export interface Filter { kind?: string; symbol?: string; limit?: number; before?: string; since_id?: number }
export class Foreglow {
  constructor(options?: { key?: string; base?: string; fetch?: typeof fetch });
  get(path: string, params?: Record<string, string | number | null | undefined>): Promise<any>;
  signs(filter?: Filter): Promise<{ signs: Sign[] }>;
  token(id: string): Promise<any>; week(week?: string): Promise<any>; proposals(state?: 'open' | 'merged' | 'closed' | 'all'): Promise<any>;
  gaps(): Promise<any>; leads(): Promise<any>; status(): Promise<any>; unlocks(days?: number): Promise<any>; record(): Promise<any>;
  follow(options?: { kind?: string; symbol?: string; sinceId?: number; every?: number }): AsyncGenerator<Sign>;
}
