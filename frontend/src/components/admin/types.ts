export interface VersionInfo {
  id: string;
  wef: string;
  airac: string;
  updatedBy: string;
  updatedAt: string;
  comment: string;
}

export interface Airac {
  ident: string;
  date: string;
}

/** GET /api/admin/configs */
export interface ListResponse {
  airports: Record<string, { activeId: string | null; versions: VersionInfo[]; live: { source: string } | null }>;
  apron: Record<string, { config: { rules: unknown[] }; updatedBy: string; updatedAt: string } | null>;
  /** name of the PDC text the airport is listed in */
  dcl: Record<string, string | null>;
  airac: { current: Airac; next: Airac[] };
}
