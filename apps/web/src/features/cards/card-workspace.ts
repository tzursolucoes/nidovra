import { onUnmounted, ref, shallowRef } from 'vue';
import type { CardsClient, Page } from './cards-client';

export interface CardActions {
  api: CardsClient;
  report: (failure: unknown) => string;
  write: <T>(operation: () => Promise<T>, success: string) => Promise<T | undefined>;
}

export function mergeById<T extends { id: string }>(previous: T[], next: T[]) {
  return [...new Map([...previous, ...next].map((item) => [item.id, item])).values()];
}

/** Leituras paginadas são canceladas ao sair da aba ou mudar o cartão. */
export function useCardPage<T extends { id: string }>(
  request: (cursor: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
  report: CardActions['report'],
) {
  const items = shallowRef<T[]>([]);
  const cursor = ref<string | null>(null);
  const loading = ref(false);
  const error = ref('');
  let active: AbortController | undefined;

  function cancel() {
    active?.abort();
    active = undefined;
    loading.value = false;
  }

  async function load(next = false, preserve = false) {
    if (next && (loading.value || !cursor.value)) return;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const from = next ? cursor.value ?? undefined : undefined;
    loading.value = true;
    error.value = '';
    try {
      const page = await request(from, controller.signal);
      if (controller.signal.aborted) return;
      if (page.nextCursor && page.nextCursor === from) throw new Error('Cursor repetido');
      if (preserve && items.value.length) {
        items.value = mergeById(items.value, page.items);
        // Um cursor de outra página paginada continua válido, mesmo ao atualizar a primeira página.
        if (items.value.length <= page.items.length) cursor.value = page.nextCursor;
      } else {
        items.value = mergeById(next ? items.value : [], page.items);
        cursor.value = page.nextCursor;
      }
    } catch (failure) {
      if (!controller.signal.aborted) error.value = report(failure);
    } finally {
      if (active === controller) loading.value = false;
    }
  }
  onUnmounted(cancel);
  return { items, cursor, loading, error, load, cancel };
}
