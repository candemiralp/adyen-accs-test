/**
 * Tests that the checkout Place Order button is hidden while a wallet payment method is selected.
 * Wallets submit from their own button, so the shared module must hide Place Order as soon as
 * the checkout reports the selection, not only after the debounced checkout instance update.
 */

import { events } from '@dropins/tools/event-bus.js';
import '../index.js';

jest.mock('@dropins/tools/event-bus.js', () => ({
  events: {
    on: jest.fn(), off: jest.fn(), emit: jest.fn(), lastPayload: jest.fn(),
  },
}));
jest.mock('@dropins/storefront-checkout/api.js', () => ({ getStoreConfigCache: jest.fn() }));
jest.mock('@dropins/tools/lib/aem/configs.js', () => ({ getConfigValue: jest.fn() }));
jest.mock('../../../scripts/aem.js', () => ({ loadCSS: jest.fn() }));
jest.mock('../utils.js', () => ({
  formatAmount: jest.fn(),
  getAdyenCheckoutFactory: jest.fn(),
  loadAdyenWebSDK: jest.fn(),
}));
jest.mock('../handlers.js', () => ({
  manualSubmit: jest.fn(),
  createDefaultOnSubmit: jest.fn(),
  createDefaultOnAdditionalDetails: jest.fn(),
  createDefaultOnPaymentCompleted: jest.fn(),
  waitForOnSubmitResult: jest.fn(),
  setHandlePlaceOrderActive: jest.fn(),
}));
jest.mock('../config.js', () => ({
  getBackendIntegrationUrl: jest.fn(() => 'https://backend.example.com/api/v1/web/adyen/'),
  fetchPublicConfiguration: jest.fn(),
  fetchPaymentMethods: jest.fn(),
  buildStaticConfig: jest.fn(),
  buildBaseConfiguration: jest.fn(),
}));
jest.mock('../../../scripts/adyen-auth.js', () => ({ adyenFetch: jest.fn() }));
jest.mock('../../../scripts/initializers/index.js', () => ({ getUserTokenCookie: jest.fn() }));
jest.mock('../../../scripts/commerce.js', () => ({
  rootLink: jest.fn((path) => path),
  CUSTOMER_LOGIN_PATH: '/customer/login',
}));

// Captured at import time, before clearMocks resets events.on between tests.
const handlers = Object.fromEntries(events.on.mock.calls.map(([name, handler]) => [name, handler]));

const HIDDEN = 'checkout__place-order--hidden';

const checkoutWith = (code) => ({ selectedPaymentMethod: code ? { code } : null });

let wrapper;

beforeEach(() => {
  jest.useFakeTimers();
  document.body.innerHTML = '<div class="checkout__place-order"><button>Place Order</button></div>';
  wrapper = document.querySelector('.checkout__place-order');
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('Place Order visibility for wallet payment methods', () => {
  it.each([
    ['checkout/initialized', 'adyen_googlepay', true],
    ['checkout/initialized', 'adyen_applepay', true],
    ['checkout/initialized', 'adyen_paypal', true],
    ['checkout/initialized', 'adyen_scheme', false],
    ['checkout/values', 'adyen_googlepay', true],
    ['checkout/values', 'adyen_applepay', true],
    ['checkout/values', 'adyen_paypal', true],
    ['checkout/values', 'adyen_scheme', false],
    ['checkout/values', 'adyen_klarna', false],
    ['checkout/values', 'checkmo', false],
    ['checkout/updated', 'adyen_googlepay', true],
    ['checkout/updated', 'adyen_applepay', true],
    ['checkout/updated', 'adyen_paypal', true],
    ['checkout/updated', 'adyen_ideal', false],
    ['checkout/updated', null, false],
  ])('%s with %s selected sets hidden to %s without waiting for the checkout update', (event, code, hidden) => {
    handlers[event](checkoutWith(code));

    expect(wrapper.classList.contains(HIDDEN)).toBe(hidden);
  });

  it('shows Place Order again when the shopper switches from a wallet to a card', () => {
    handlers['checkout/values'](checkoutWith('adyen_applepay'));
    expect(wrapper.classList.contains(HIDDEN)).toBe(true);

    handlers['checkout/values'](checkoutWith('adyen_scheme'));
    expect(wrapper.classList.contains(HIDDEN)).toBe(false);
  });

  it('keeps Place Order hidden when the button is re-rendered inside the wrapper', () => {
    handlers['checkout/updated'](checkoutWith('adyen_googlepay'));

    wrapper.innerHTML = '<button>Place Order</button>';

    expect(wrapper.classList.contains(HIDDEN)).toBe(true);
  });

  it('does nothing when the Place Order container is not on the page', () => {
    document.body.innerHTML = '';

    expect(() => handlers['checkout/updated'](checkoutWith('adyen_paypal'))).not.toThrow();
  });
});
