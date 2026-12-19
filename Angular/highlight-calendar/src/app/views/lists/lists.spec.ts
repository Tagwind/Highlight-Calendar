import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ItemList } from '../../models';
import { ConfirmService } from '../../services';
import { Lists } from './lists';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('Lists', () => {
  let fixture: ComponentFixture<Lists>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let lists: ItemList[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const card = (name: string) =>
    [...el().querySelectorAll<HTMLElement>('hl-list-card')].find(
      (c) => c.querySelector('.name')?.textContent === name,
    )!;

  beforeEach(async () => {
    lists = [
      {
        id: 1,
        name: 'Groceries',
        color: '#65a30d',
        standard: true,
        items: [
          { id: 11, list_id: 1, text: 'Milk', done: false, completed_at: null },
          { id: 12, list_id: 1, text: 'Eggs', done: true, completed_at: '2026-12-17T10:00:00Z' },
        ],
      },
      { id: 2, name: 'To-Dos', color: '#2563eb', standard: true, items: [] },
      { id: 3, name: 'Halloween', color: '#7c3aed', standard: false, items: [] },
    ];
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/lists' && !init?.method) return Promise.resolve(answer(200, lists));
      if (url === '/api/lists/items/11' && init?.method === 'PATCH') {
        return Promise.resolve(
          answer(200, { id: 11, list_id: 1, text: 'Milk', done: true, completed_at: '2026-12-17T11:00:00Z' }),
        );
      }
      if (url === '/api/lists/1/items' && init?.method === 'POST') {
        return Promise.resolve(answer(201, { id: 13, list_id: 1, text: 'Bread', done: false, completed_at: null }));
      }
      if (url.startsWith('icons/')) return Promise.resolve(new Response('<svg></svg>'));
      return Promise.resolve(answer(200, { ok: true }));
    });
    vi.stubGlobal('fetch', fetchMock);
    await TestBed.configureTestingModule({ imports: [Lists] }).compileComponents();
    fixture = TestBed.createComponent(Lists);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows each list with its open count, open items and completed ones', () => {
    const groceries = card('Groceries');
    expect(el().querySelectorAll('hl-list-card').length).toBe(3);
    expect(groceries.querySelector('.count')?.textContent?.trim()).toBe('1');
    expect(groceries.querySelector('.item:not(.item--done)')?.textContent).toContain('Milk');
    expect(groceries.querySelector('.item--done')?.textContent).toContain('Eggs');
  });

  it('ticks an item off', async () => {
    card('Groceries').querySelector<HTMLButtonElement>('.item:not(.item--done)')!.click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/lists/items/11', expect.objectContaining({ method: 'PATCH' }));
    expect(card('Groceries').querySelector('.count')?.textContent?.trim()).toBe('0');
    expect(card('Groceries').querySelectorAll('.item--done').length).toBe(2);
  });

  it('adds an item from the add box', async () => {
    card('Groceries').querySelector<HTMLButtonElement>('.add')!.click();
    await settle();
    const box = card('Groceries').querySelector<HTMLInputElement>('.add__input')!;
    box.value = 'Bread';
    box.form!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/lists/1/items', expect.objectContaining({ method: 'POST' }));
    expect(card('Groceries').querySelector('.item')?.textContent).toContain('Bread');
    expect(box.value).toBe('');
  });

  it('clears a standard list instead of deleting it', async () => {
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    card('Groceries').querySelector<HTMLButtonElement>('.delete')!.click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/lists/1/items', expect.objectContaining({ method: 'DELETE' }));
    expect(card('Groceries')).toBeTruthy();
    expect(card('Groceries').querySelectorAll('.item').length).toBe(0);
  });

  it('deletes a list the user made', async () => {
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    card('Halloween').querySelector<HTMLButtonElement>('.delete')!.click();
    await settle();
    expect(fetchMock).toHaveBeenCalledWith('/api/lists/3', expect.objectContaining({ method: 'DELETE' }));
    expect(card('Halloween')).toBeUndefined();
  });
});
