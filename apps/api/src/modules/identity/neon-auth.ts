import type { SessionResolver } from './contracts.ts';

const authActions = ['sign-in/email', 'sign-up/email', 'sign-out',
  'email-otp/verify-email', 'send-verification-email',
  'email-otp/request-password-reset', 'email-otp/reset-password'] as const;
type AuthAction = typeof authActions[number];
type Fetcher = (url: URL, init: RequestInit) => Promise<Response>;
const cookiePrefix = '__Secure-neon-auth.';
const sessionCookie = cookiePrefix + 'session_token=';

/** Usa os cookies opacos do provedor. O aplicativo consulta a sessão vigente a cada requisição privada. */
export function createNeonAuth(baseUrl: string, origin: string, fetcher: Fetcher = fetch) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'https:' || !base.hostname.endsWith('.neon.tech') ||
    base.username || base.password || base.port || base.search || base.hash) {
    throw new Error('Endpoint de autenticação inválido.');
  }

  function headers(request: Request) {
    const result = new Headers({ Origin: origin, 'X-Neon-Auth-Middleware': 'true' });
    const cookies = (request.headers.get('Cookie') ?? '').split(';')
      .map((cookie) => cookie.trim()).filter((cookie) => cookie.startsWith(cookiePrefix));
    if (cookies.length) result.set('Cookie', cookies.join('; '));
    return result;
  }

  function urlFor(path: string) {
    return new URL(base.href.replace(/\/$/, '') + '/' + path);
  }

  const resolveSession: SessionResolver = async (request) => {
    const requestHeaders = headers(request);
    if (!requestHeaders.has('Cookie')) return null;
    const url = urlFor('get-session');
    url.searchParams.set('disableCookieCache', 'true');
    const response = await fetcher(url, {
      // O runtime do Worker aceita manual; o teste de status abaixo rejeita 3xx.
      method: 'GET', headers: requestHeaders, redirect: 'manual', cache: 'no-store',
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error('Consulta de sessão indisponível.');
    const payload: { user?: { id?: unknown; email?: unknown; emailVerified?: unknown } } | null = await response.json();
    const user = payload?.user;
    if (typeof user?.id !== 'string' || !user.id || typeof user.email !== 'string' || !user.email) return null;
    return { id: user.id, email: user.email, emailVerified: user.emailVerified === true };
  };

  function reply(status: number, code?: string, upstream?: Response, reportSession = false) {
    const responseHeaders = new Headers({ 'Cache-Control': 'no-store' });
    let sessionEstablished = false;
    for (const cookie of upstream?.headers.getSetCookie() ?? []) {
      const [pair, ...attributes] = cookie.split(';').map((attribute) => attribute.trim());
      if (!pair?.startsWith(cookiePrefix)) continue;
      const lifetime = attributes.filter((attribute) => /^(Expires|Max-Age)=/i.test(attribute));
      responseHeaders.append('Set-Cookie', [pair, 'Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax', ...lifetime].join('; '));
      if (pair.startsWith(sessionCookie) && pair.length > sessionCookie.length &&
        !lifetime.some((attribute) => /^Max-Age=0$/i.test(attribute))) {
        sessionEstablished = true;
      }
    }
    const payload = code ? { error: { code } }
      : reportSession ? { ok: true, sessionEstablished } : { ok: true };
    return Response.json(payload, { status, headers: responseHeaders });
  }

  async function proxy(request: Request, action: AuthAction) {
    const requestHeaders = headers(request);
    const url = urlFor(action);
    if (request.headers.get('Origin') !== origin) return reply(403, 'ORIGIN_NOT_ALLOWED');
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
      return reply(415, 'INVALID_CONTENT_TYPE');
    }
    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return reply(422, 'INVALID_INPUT');
    const data = preparePayload(action, body as Record<string, unknown>, origin);
    if (!data) return reply(422, 'INVALID_INPUT');
    requestHeaders.set('Content-Type', 'application/json');
    const requestingReset = action === 'email-otp/request-password-reset';
    const recovery = requestingReset || action === 'email-otp/reset-password';
    if (recovery) requestHeaders.delete('Cookie');

    try {
      const upstream = await fetcher(url, {
        method: 'POST', headers: requestHeaders, redirect: 'manual', body: JSON.stringify(data),
      });
      const cookiesSource = recovery ? undefined : upstream;
      if (upstream.ok) return reply(200, undefined, cookiesSource, action === 'email-otp/verify-email');
      if (action === 'send-verification-email' && [400, 404, 422].includes(upstream.status)) {
        return reply(200);
      }
      // FAM-01: o provedor aceita a solicitação mesmo sem conta. Falhas de integração não simulam envio.
      if (requestingReset && upstream.status !== 429) return reply(503, 'AUTH_UNAVAILABLE');
      return upstream.status >= 400 && upstream.status < 500
        ? reply(upstream.status, 'AUTH_REQUEST_REJECTED', cookiesSource)
        : reply(503, 'AUTH_UNAVAILABLE');
    } catch {
      return reply(503, 'AUTH_UNAVAILABLE');
    }
  }

  return { proxy, resolveSession, actions: authActions };
}

function preparePayload(action: AuthAction, body: Record<string, unknown>, origin: string) {
  if (action === 'sign-out') return {};
  const { name, email, password, otp } = body;
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (action === 'email-otp/request-password-reset') return { email };
  if (action === 'send-verification-email') return { email, callbackURL: origin + '/' };
  if (action === 'email-otp/verify-email') return typeof otp === 'string' && /^\d{6}$/.test(otp) ? { email, otp } : null;
  if (typeof password !== 'string' || !password || password.length > 128) return null;
  if (action === 'email-otp/reset-password') {
    return typeof otp === 'string' && /^\d{6}$/.test(otp) && password.length >= 8 ? { email, otp, password } : null;
  }
  if (action === 'sign-in/email') return { email, password };
  return typeof name === 'string' && name.trim() && name.length <= 120
    ? { name, email, password, callbackURL: origin + '/' } : null;
}
