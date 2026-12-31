import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractHubImageUrl,
  buildHubImageLookup,
  resolveHubImageWithParent,
  fetchLiveProductHubTemplates,
  getAllProducts,
} from '../services/productService.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('Product Hub image & pagination helpers', () => {
  it('extracts image from image, attachment.url, and prefixes relative paths', () => {
    assert.equal(
      extractHubImageUrl({ image: 'https://cdn.example.com/a.jpg' }),
      'https://cdn.example.com/a.jpg'
    );
    assert.equal(
      extractHubImageUrl({ image: null, attachment: { url: 'https://cdn.example.com/att.jpg' } }),
      'https://cdn.example.com/att.jpg'
    );
    assert.equal(
      extractHubImageUrl({ image: '/uploads/pkg.png' }),
      'https://dpdlab1.slt.lk:703/uploads/pkg.png'
    );
    assert.equal(extractHubImageUrl({ image: null }), '');
  });

  it('inherits nearest ancestor image from categoryPath when child has no image', () => {
    const items = [
      {
        productName: 'Fibre Broadband',
        image: 'https://cdn.example.com/fibre-broadband.jpg',
        categoryPath: ['SLT Product Catalogue', 'Broadband Services', 'Fibre Broadband'],
      },
      {
        productName: 'Fibre',
        image: 'https://cdn.example.com/fibre.jpg',
        categoryPath: ['SLT Product Catalogue', 'Broadband Services', 'Fibre Broadband', 'Fibre'],
      },
      {
        productName: 'QA Deep L3',
        image: null,
        categoryPath: ['SLT Product Catalogue', 'Broadband Services', 'Fibre Broadband', 'Fibre', 'QA Deep L3'],
      },
      {
        productName: 'Unimaged Standalone',
        image: null,
        categoryPath: ['SLT Product Catalogue', 'Other'],
      },
    ];

    const lookup = buildHubImageLookup(items);
    assert.equal(
      resolveHubImageWithParent(items[2], lookup),
      'https://cdn.example.com/fibre.jpg'
    );
    assert.equal(resolveHubImageWithParent(items[3], lookup), '');
  });

  it('fetches all pages from Product Hub and preserves null-priced products as 0', async () => {
    const page1 = {
      items: [
        {
          id: 'p1',
          productName: 'Fibre',
          price: null,
          image: 'https://cdn.example.com/fibre.jpg',
          categoryPath: ['SLT Product Catalogue', 'Fibre Broadband', 'Fibre'],
        },
        {
          id: 'p2',
          productName: 'QA Deep L3',
          price: 2700,
          image: null,
          categoryPath: ['SLT Product Catalogue', 'Fibre Broadband', 'Fibre', 'QA Deep L3'],
        },
      ],
      pagination: { total: 3, page: 1, limit: 2, totalPages: 2 },
    };
    const page2 = {
      items: [
        {
          id: 'p3',
          productName: 'Voice Megaline',
          price: null,
          attachment: { url: 'https://cdn.example.com/voice.jpg' },
          categoryPath: ['SLT Product Catalogue', 'Voice', 'Voice Megaline'],
        },
      ],
      pagination: { total: 3, page: 2, limit: 2, totalPages: 2 },
    };

    const requestedUrls = [];
    globalThis.fetch = async (url) => {
      requestedUrls.push(String(url));
      const payload = String(url).includes('page=2') ? page2 : page1;
      return {
        ok: true,
        status: 200,
        json: async () => payload,
      };
    };

    const templates = await fetchLiveProductHubTemplates();
    assert.equal(requestedUrls.length, 2);
    assert.equal(templates.length, 3);

    const qa = templates.find((p) => p.name === 'QA Deep L3');
    assert.equal(qa.monthlyPrice, 2700);
    assert.equal(qa.image, 'https://cdn.example.com/fibre.jpg');

    const voice = templates.find((p) => p.name === 'Voice Megaline');
    assert.equal(voice.monthlyPrice, 0);
    assert.equal(voice.category, 'Voice');
    assert.equal(voice.image, 'https://cdn.example.com/voice.jpg');

    const result = await getAllProducts({ limit: 100 });
    assert.equal(result.source, 'LIVE_PRODUCT_HUB');
    assert.equal(result.products.length, 3);
  });
});
