import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SourceTestSearchCard } from '@/modules/agentic-ai/SourceTestSearchCard';

const testSourceSearchMock = vi.fn();

vi.mock('@/app/aiApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/aiApi')>();
  return {
    ...actual,
    getAiApi: () => ({
      testSourceSearch: testSourceSearchMock,
    }),
  };
});

describe('SourceTestSearchCard (H8)', () => {
  beforeEach(() => {
    testSourceSearchMock.mockReset();
  });

  it('shows multiple variants notice, similar products, store_refused, and not-checked-live badge', async () => {
    testSourceSearchMock.mockResolvedValue({
      parsed: {
        brand: 'zorvan',
        product_type: 'phone',
        model_tokens: ['nova', '17'],
        storage: '',
        ram: '',
        color: '',
        size: '',
        wants_accessory: false,
        is_non_product: false,
      },
      multiple_variants: true,
      live_checked: false,
      store_refused: true,
      checked_at: null,
      products: [
        {
          sku: 'ZOR-17-256',
          name: 'Zorvan Nova 17 256GB',
          price: '25000',
          currency: 'EGP',
          in_stock: 'yes',
          url: 'https://shop.example.test/nova-17',
          live_checked: false,
          as_of_label: 'Price as of 10:30',
        },
      ],
      similar: [{ sku: 'ZOR-16-256', name: 'Zorvan Nova 16 256GB' }],
    });

    render(<SourceTestSearchCard sourceId={42} />);
    fireEvent.change(screen.getByTestId('source-test-search-input'), {
      target: { value: 'Zorvan Nova 17' },
    });
    fireEvent.click(screen.getByTestId('source-test-search-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('source-test-search-results')).toBeTruthy();
    });
    expect(screen.getByTestId('source-test-search-multiple-variants')).toBeTruthy();
    expect(screen.getByTestId('source-test-search-store-refused')).toBeTruthy();
    expect(screen.getByTestId('source-test-search-similar').textContent).toContain('Zorvan Nova 16 256GB');
    expect(screen.getByTestId('source-test-search-results').textContent).toContain('Price not checked live');
  });
});
