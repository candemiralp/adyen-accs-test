/**
 * Tests for the Adyen redirect return. Every payment places its order before the redirect, so
 * the return only finishes the payment for that order; it never places one.
 */

// redirect.js caches the payment result in module state, as a real page load starts fresh.
// Each test loads its own copy of the module (and of its mocks) so that cache starts empty.
let adyenFetch;
let getUserTokenCookie;
let handleAdyenRedirect;

jest.mock('../../../scripts/initializers/index.js', () => ({
  getUserTokenCookie: jest.fn(() => undefined),
}));

jest.mock('../../../scripts/commerce.js', () => ({
  rootLink: jest.fn((path) => path),
}));

jest.mock('../../../scripts/initializers/checkout.js', () => ({}));

jest.mock('../../../scripts/adyen-auth.js', () => ({
  adyenFetch: jest.fn(),
}));

const BACKEND_URL = 'https://backend.example.com/api/v1/web/adyen/';
const CART_ID = 'masked-cart-abc';
const ORDER = {
  number: '000001234', email: 'shopper@example.com', token: 'order-token', id: 1234,
};

function seedStorage({ pendingOrder = ORDER, paymentResult = { cartId: CART_ID } } = {}) {
  window.localStorage.clear();
  window.localStorage.setItem('adyen_integration_url', JSON.stringify({
    value: BACKEND_URL,
    ':expiry': Math.round(Date.now() / 1000) + 3600,
  }));
  if (pendingOrder) {
    window.localStorage.setItem('adyen_pending_order', JSON.stringify(pendingOrder));
  }
  if (paymentResult) {
    window.localStorage.setItem('adyen_payment_result', JSON.stringify(paymentResult));
  }
}

function detailsResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) };
}

function setReturnUrl(query) {
  window.history.pushState({}, '', `/adyen-redirect?${query}`);
}

const removeOverlaySpinner = jest.fn();

beforeEach(() => {
  jest.resetModules();
  ({ adyenFetch } = require('../../../scripts/adyen-auth.js'));
  ({ getUserTokenCookie } = require('../../../scripts/initializers/index.js'));
  ({ handleAdyenRedirect } = require('../redirect.js'));
  seedStorage();
  setReturnUrl('redirectResult=abc123');
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('handleAdyenRedirect', () => {
  it('submits the redirect result for the placed order, authenticated for the cart it was placed from', async () => {
    adyenFetch.mockResolvedValue(detailsResponse(200, { resultCode: 'Authorised' }));

    await handleAdyenRedirect({ removeOverlaySpinner });

    const [endpoint, init, authContext] = adyenFetch.mock.calls[0];
    expect(endpoint).toBe(`${BACKEND_URL}payments-details`);
    expect(JSON.parse(init.body)).toEqual({ cartId: CART_ID, details: { redirectResult: 'abc123' } });
    expect(authContext).toEqual({ backendUrl: BACKEND_URL, cartId: CART_ID, isGuest: true });
  });

  it('authenticates a signed-in shopper as a customer', async () => {
    getUserTokenCookie.mockReturnValue('customer-token');
    adyenFetch.mockResolvedValue(detailsResponse(200, { resultCode: 'Authorised' }));

    await handleAdyenRedirect({ removeOverlaySpinner });

    expect(adyenFetch.mock.calls[0][2]).toMatchObject({ isGuest: false });
  });

  it.each(['Authorised', 'Pending', 'Received'])(
    'shows the confirmation of the placed order when the payment is %s',
    async (resultCode) => {
      adyenFetch.mockResolvedValue(detailsResponse(200, { resultCode, pspReference: 'PSP-1' }));

      const result = await handleAdyenRedirect({ removeOverlaySpinner });

      expect(result).toEqual({ success: true, orderData: ORDER });
      expect(window.localStorage.getItem('adyen_pending_order')).toBeNull();
      expect(removeOverlaySpinner).toHaveBeenCalled();
    },
  );

  it.each(['Refused', 'Cancelled', 'Error'])(
    'reports the placed order as declined, with the cart to recover, when the payment is %s',
    async (resultCode) => {
      adyenFetch.mockResolvedValue(detailsResponse(200, { resultCode }));

      const result = await handleAdyenRedirect({ removeOverlaySpinner });

      expect(result).toEqual({
        success: false, paymentDeclined: true, orderData: ORDER, cartId: CART_ID, resultCode,
      });
      expect(window.localStorage.getItem('adyen_pending_order')).toBeNull();
    },
  );

  it('does not report a decline for an outcome that is not a failure', async () => {
    adyenFetch.mockResolvedValue(detailsResponse(200, { resultCode: 'RedirectShopper' }));

    const result = await handleAdyenRedirect({ removeOverlaySpinner });

    expect(result).toMatchObject({ success: false, paymentFailed: true, orderData: ORDER });
    expect(result).not.toHaveProperty('paymentDeclined');
  });

  it('does not report a decline when payments-details answers an error status', async () => {
    adyenFetch.mockResolvedValue(detailsResponse(401, { error: 'Unauthorized' }));

    const result = await handleAdyenRedirect({ removeOverlaySpinner });

    expect(result).toMatchObject({ success: false, paymentFailed: true, orderData: ORDER });
    expect(result).not.toHaveProperty('paymentDeclined');
  });

  it('sends the shopper back to checkout without calling the backend when there is no placed order', async () => {
    seedStorage({ pendingOrder: null });

    const result = await handleAdyenRedirect({ removeOverlaySpinner });

    expect(adyenFetch).not.toHaveBeenCalled();
    expect(result).toEqual({ success: false, redirect: '/checkout' });
  });

  it('sends the shopper back to checkout when the return carries no redirect result', async () => {
    setReturnUrl('');

    const result = await handleAdyenRedirect({ removeOverlaySpinner });

    expect(adyenFetch).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, redirect: '/checkout' });
  });
});
