import { describe, expect, it, vi } from 'vitest';
import worker from '../src/worker.ts';

describe('entrada Hono do Worker', () => {
  const origin = 'https://web.example.test';
  const bindings = {
    APP_ENV: 'production', ALLOWED_ORIGINS: origin,
    NEON_AUTH_BASE_URL: 'https://example.neonauth.aws.neon.tech/nidovra/auth',
  };
  const email = 'titular@example.test';

  function recovery(action: string, body: object, requestOrigin = origin) {
    return worker.fetch(new Request(`${origin}/api/v1/auth/email-otp/${action}`, {
      method: 'POST', headers: {
        Origin: requestOrigin, 'Content-Type': 'application/json', Cookie: '__Secure-neon-auth.session_token=example',
      },
      body: JSON.stringify(body),
    }), bindings);
  }

  it('solicita o código sem revelar cadastro ou conteúdo do provedor', async () => {
    const upstream = vi.fn(async (_url: URL, _init: RequestInit) =>
      Response.json({ private: true }, { headers: { 'Set-Cookie': '__Secure-neon-auth.session_token=example' } }));
    vi.stubGlobal('fetch', upstream);
    try {
      const response = await recovery('request-password-reset', { email, callbackURL: 'https://example.test' });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.has('Set-Cookie')).toBe(false);
      expect(await response.json()).toEqual({ ok: true });
      const [url, init] = upstream.mock.calls[0]!;
      expect(url.pathname.endsWith('/email-otp/request-password-reset')).toBe(true);
      expect(JSON.parse(String(init.body))).toEqual({ email });
      expect(new Headers(init.headers).has('Cookie')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([[404, 503, 'AUTH_UNAVAILABLE'], [429, 429, 'AUTH_REQUEST_REJECTED']])(
    'trata a falha %s da solicitação de código como HTTP %s',
    async (upstreamStatus, expectedStatus, expectedCode) => {
      vi.stubGlobal('fetch', async () => Response.json({ private: true }, { status: upstreamStatus }));
      try {
        const response = await recovery('request-password-reset', { email });
        expect(response.status).toBe(expectedStatus);
        expect(await response.json()).toEqual({ error: { code: expectedCode } });
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('valida origem, código e nova senha antes de encaminhar a redefinição', async () => {
    const upstream = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ private: true }));
    vi.stubGlobal('fetch', upstream);
    try {
      const payload = { email, otp: '012345', password: 'senha-sintetica' };
      expect((await recovery('reset-password', payload, 'https://external.test')).status).toBe(403);
      expect((await recovery('reset-password', { ...payload, otp: '123' })).status).toBe(422);
      expect((await recovery('reset-password', { ...payload, password: 'curta' })).status).toBe(422);
      expect(upstream).not.toHaveBeenCalled();
      const response = await recovery('reset-password', { ...payload, token: 'ignorar' });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      const [url, init] = upstream.mock.calls[0]!;
      expect(url.pathname.endsWith('/email-otp/reset-password')).toBe(true);
      expect(JSON.parse(String(init.body))).toEqual(payload);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('serve a sonda de saúde pelo contrato Fetch do Worker', async () => {
    const response = await worker.fetch(new Request('https://api.example.test/api/v1/health'), {
      APP_ENV: 'production', ALLOWED_ORIGINS: 'https://web.example.test',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('mantém rotas privadas indisponíveis até conectar a identidade real', async () => {
    const response = await worker.fetch(new Request('https://api.example.test/api/v1/session/context'), {
      APP_ENV: 'production', ALLOWED_ORIGINS: 'https://web.example.test',
    });
    expect(response.status).toBe(503);
  });

  it('publica as rotas de cartões com proteção de sessão e de origem', async () => {
    const runtime = { ...bindings, DATABASE_URL: 'postgres://test@127.0.0.1:1/nidovra_test' };
    const url = 'https://api.example.test/api/v1/cards';
    const read = await worker.fetch(new Request(url), runtime);
    expect(read.status).toBe(401);
    expect(read.headers.get('Cache-Control')).toBe('no-store');
    const write = await worker.fetch(new Request(url, {
      method: 'POST', headers: { Origin: 'https://external.test' },
    }), runtime);
    expect(write.status).toBe(403);
  });
});
