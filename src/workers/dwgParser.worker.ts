import { Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web';

export interface ParseWorkerRequest {
  fileName: string;
  buffer: ArrayBuffer;
}

export interface ParseWorkerResponse {
  ok: true;
  fileName: string;
  database: unknown;
}

export interface ParseWorkerError {
  ok: false;
  error: string;
}

let libredwgPromise: Promise<LibreDwg> | null = null;

function getWasmBaseUrl(): string {
  // In production, worker lives in `<base>/assets/dwgParser.worker-*.js` while `public/wasm/` is at `<base>/wasm/`
  if (self.location.pathname.includes('/assets/')) {
    return new URL('../wasm/', self.location.href).href;
  }
  // In Vite dev server, `public/wasm/` is served at `/wasm/`
  return new URL('/wasm/', self.location.origin).href;
}

function getLibreDwg(): Promise<LibreDwg> {
  if (!libredwgPromise) {
    libredwgPromise = LibreDwg.create(getWasmBaseUrl());
  }
  return libredwgPromise;
}

self.onmessage = async (event: MessageEvent<ParseWorkerRequest>) => {
  const { fileName, buffer } = event.data;
  try {
    const libredwg = await getLibreDwg();
    const isDxf = fileName.toLowerCase().endsWith('.dxf');
    const fileType = isDxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG;
    const dwg = libredwg.dwg_read_data(buffer, fileType);
    if (!dwg) {
      self.postMessage({
        ok: false,
        error: 'Could not parse CAD file. The file may be corrupted or an unsupported version.',
      } satisfies ParseWorkerError);
      return;
    }
    const database = libredwg.convert(dwg);
    libredwg.dwg_free(dwg);
    self.postMessage({
      ok: true,
      fileName,
      database,
    } satisfies ParseWorkerResponse);
  } catch (err) {
    self.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    } satisfies ParseWorkerError);
  }
};
