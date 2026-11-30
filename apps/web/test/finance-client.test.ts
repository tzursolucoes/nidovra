import { describe, expect, it, vi } from 'vitest';
import { createFinanceClient, FinanceError } from '../src/features/transactions/finance-client';
import { centsInput, formatCents, parseCents } from '../src/features/transactions/money';

describe('valores em centavos na interface', () => {
  it('converte reais e formata centavos grandes sem ponto flutuante', () => {
    expect(parseCents('9.007.199.254.740.993,01')).toBe('900719925474099301');
    expect(parseCents('-0,01')).toBe('-1');
    expect(parseCents('3.25')).toBe('325');
    expect(formatCents('900719925474099301')).toBe('R$ 9.007.199.254.740.993,01');
    expect(formatCents('-1')).toBe('-R$ 0,01');
    expect(formatCents(null)).toBe('Saldo indisponível');
    expect(centsInput('9223372036854775807')).toBe('92233720368547758,07');
  });

  it.each(['', '1e3', '0,001', '12.34,12', '1,234.56', '92233720368547758,08'])('recusa o valor inválido %s', (value) => {
    expect(parseCents(value)).toBeNull();
  });
});

describe('cliente de movimentações', () => {
  it('envia escopo familiar, filtros e cursor pelo contrato HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      movements: [], nextCursor: null, totals: { incomeCents: '0', expenseCents: '0' },
    }));
    const client = createFinanceClient('casa', fetcher);
    await client.movements({ from: '2026-11-01', q: 'mercado & feira', cursor: 'a+b', status: 'posted' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('/api/v1/movements?from=2026-11-01&q=mercado+%26+feira&cursor=a%2Bb&status=posted');
    expect(new Headers(init?.headers).get('X-Household-Id')).toBe('casa');
    expect(init).toMatchObject({ credentials: 'include', cache: 'no-store', redirect: 'error' });
  });

  it('repete a chave após resposta incerta e cria outra para novo lançamento', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: 'privado' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ id: '1' }))
      .mockResolvedValueOnce(Response.json({ id: '2' }));
    const client = createFinanceClient('casa', fetcher);
    const input = { name: 'Banco', kind: 'bank' } as const;
    await expect(client.createAccount(input)).rejects.toMatchObject({ status: 503 });
    await client.createAccount(input);
    await client.createAccount(input);
    const keys = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'));
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(input));
  });

  it('não expõe detalhes da API nem aceita origem insegura', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ message: 'privado' }, { status: 403 }));
    const client = createFinanceClient('casa', fetcher);
    const error = await client.categories().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(FinanceError);
    expect(String(error)).not.toContain('privado');
    expect(() => createFinanceClient('casa', fetcher, 'http://localhost')).toThrow();
  });

  it('envia a projeção revista na confirmação e preserva o saldo desconhecido', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ id: 'anchor' }));
    const client = createFinanceClient('casa', fetcher);
    const input = { date: '2026-11-01', amountCents: '100000' };
    await client.reconcile('conta', input);
    await client.reconcile('conta', { ...input, confirm: true, reviewedCents: null });
    expect(fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/api/v1/accounts/conta/anchors', input],
      ['/api/v1/accounts/conta/anchors', { ...input, confirm: true, reviewedCents: null }],
    ]);
  });
});
