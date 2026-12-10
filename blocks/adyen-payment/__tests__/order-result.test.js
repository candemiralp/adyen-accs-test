/**
 * Tests for the shared order-result reader used by checkout and the redirect return.
 */

import { adyenFetch } from '../../../scripts/adyen-auth.js';
import { requestOrderResult, readOrderResult } from '../order-result.js';

jest.mock('../../../scripts/adyen-auth.js', () => ({
  adyenFetch: jest.fn(),
}));

const PARAMS = {
  backendUrl: 'https://backend.example.com/api/v1/web/adyen/',
  incrementId: '000001234',
  email: 'shopper@example.com',
  cartId: 'masked-cart-abc',
  orderToken: 'order-token',
  isGuest: true,
};

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('requestOrderResult', () => {
  it('posts the order, its cart and its order token to order-result', async () => {
    adyenFetch.mockResolvedValue(response(200, {}));

    await requestOrderResult(PARAMS);

    const [endpoint, init, authContext] = adyenFetch.mock.calls[0];
    expect(endpoint).toBe('https://backend.example.com/api/v1/web/adyen/order-result');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      incrementId: '000001234',
      customerEmail: 'shopper@example.com',
      cartId: 'masked-cart-abc',
      orderToken: 'order-token',
    });
    expect(authContext).toEqual({
      backendUrl: PARAMS.backendUrl,
      cartId: 'masked-cart-abc',
      isGuest: true,
    });
  });

  it('omits an absent order token instead of sending a claim that can never resolve', async () => {
    adyenFetch.mockResolvedValue(response(200, {}));

    await requestOrderResult({ ...PARAMS, orderToken: undefined });

    expect(JSON.parse(adyenFetch.mock.calls[0][1].body)).not.toHaveProperty('orderToken');
  });

  it('accepts a backend URL without a trailing slash', async () => {
    adyenFetch.mockResolvedValue(response(200, {}));

    await requestOrderResult({ ...PARAMS, backendUrl: 'https://backend.example.com/api/v1/web/adyen' });

    expect(adyenFetch.mock.calls[0][0]).toBe('https://backend.example.com/api/v1/web/adyen/order-result');
  });
});

describe('readOrderResult', () => {
  it('returns the recorded result', async () => {
    adyenFetch.mockResolvedValue(response(200, { resultCode: 'Authorised', pspReference: 'PSP-1' }));

    await expect(readOrderResult(PARAMS)).resolves.toEqual({ resultCode: 'Authorised', pspReference: 'PSP-1' });
  });

  it.each([401, 403, 404, 500])('returns null when order-result answers %i', async (status) => {
    adyenFetch.mockResolvedValue(response(status, { error: 'nope' }));

    await expect(readOrderResult(PARAMS)).resolves.toBeNull();
  });

  it('returns null instead of throwing when order-result is unreachable', async () => {
    adyenFetch.mockRejectedValue(new Error('Network down'));

    await expect(readOrderResult(PARAMS)).resolves.toBeNull();
  });

  it.each([
    ['no backend URL', { backendUrl: null }],
    ['no order number', { incrementId: undefined }],
  ])('returns null without calling order-result when there is %s', async (_label, overrides) => {
    await expect(readOrderResult({ ...PARAMS, ...overrides })).resolves.toBeNull();

    expect(adyenFetch).not.toHaveBeenCalled();
  });
});
