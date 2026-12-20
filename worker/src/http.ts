// Responses and errors. Every response is JSON and never cached.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

export function errorResponse(err: HttpError): Response {
  return json({ error: err.code, message: err.message }, err.status);
}

const MAX_BODY = 16 * 1024;

// readJSON reads a request body of at most 16 KB as a JSON object.
export async function readJSON(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > MAX_BODY) {
    throw new HttpError(413, 'too_large', 'The request body is over 16 KB.');
  }
  const text = await request.text();
  if (text.length > MAX_BODY) {
    throw new HttpError(413, 'too_large', 'The request body is over 16 KB.');
  }
  if (text.trim() === '') {
    return {};
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_json', 'The request body is not JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'bad_json', 'The request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

// bearer returns the token in an Authorization: Bearer header, or null.
export function bearer(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) {
    return null;
  }
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return m?.[1] ?? null;
}

// The store apps (Capacitor) load their bundled UI from these origins and call
// the API from there. The web app is same-origin and needs no CORS.
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost']);

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !APP_ORIGINS.has(origin)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function withHeaders(response: Response, headers: Record<string, string>): Response {
  if (Object.keys(headers).length === 0) {
    return response;
  }
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(headers)) {
    out.headers.set(k, v);
  }
  return out;
}
