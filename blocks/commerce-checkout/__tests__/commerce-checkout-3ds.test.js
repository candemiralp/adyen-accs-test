/**
 * Tests the post-order 3DS2 flow across commerce-checkout and the Adyen handlers: placeOrder
 * emits order/placed, the order's 3DS2 action is mounted, and onAdditionalDetails emits
 * order/placed again once payments-details has answered. The second order/placed must show the
 * result of the challenge, not read the order result again: the backend still holds the
 * pre-challenge action, and mounting it again re-submits a spent paymentData.
 */

import { events } from '@dropins/tools/event-bus.js';
import { adyenFetch } from '../../../scripts/adyen-auth.js';
import { fetchOrderResult, mountNative3DSComponent } from '../../adyen-payment/index.js';
import { createDefaultOnAdditionalDetails } from '../../adyen-payment/handlers.js';
import {
  clearPaymentResult,
  clearPendingOrderData,
  setPaymentResult,
} from '../../adyen-payment/state.js';
import { renderCheckoutSuccess } from '../../commerce-checkout-success/commerce-checkout-success.js';
import decorate from '../commerce-checkout.js';

function mockElement() {
  return document.createElement('div');
}

function mockFragment() {
  return document.createDocumentFragment();
}

jest.mock('@dropins/tools/event-bus.js', () => {
  const listeners = {};
  const payloads = {};
  return {
    events: {
      on: jest.fn((name, handler) => {
        (listeners[name] ||= []).push(handler);
        return { off: () => { listeners[name] = listeners[name].filter((h) => h !== handler); } };
      }),
      emit: jest.fn((name, payload) => {
        payloads[name] = payload;
        [...(listeners[name] || [])].forEach((handler) => handler(payload));
      }),
      lastPayload: jest.fn((name) => payloads[name]),
      reset: () => {
        Object.keys(listeners).forEach((name) => delete listeners[name]);
        Object.keys(payloads).forEach((name) => delete payloads[name]);
      },
    },
  };
});
jest.mock('@dropins/tools/recaptcha.js', () => ({ initReCaptcha: jest.fn() }));
jest.mock('@dropins/storefront-order/api.js', () => ({
  placeOrder: jest.fn(),
  cancelOrder: jest.fn(),
  requestGuestOrderCancel: jest.fn(),
}));
jest.mock('@dropins/storefront-checkout/api.js', () => ({
  setPaymentMethod: jest.fn(),
  setGuestEmailOnCart: jest.fn(),
}));
jest.mock('@dropins/storefront-checkout/lib/utils.js', () => ({
  createScopedSelector: () => () => mockElement(),
  isVirtualCart: jest.fn(() => false),
  setMetaTags: jest.fn(),
  validateForms: jest.fn(() => true),
}));
jest.mock('@dropins/storefront-payment-services/api.js', () => ({
  PaymentMethodCode: { CREDIT_CARD: 'payment_services_paypal_hosted_fields' },
}));
jest.mock('../utils.js', () => ({
  buildOrderDetailsUrl: jest.fn(() => '/order-details'),
  displayOverlaySpinner: jest.fn(() => Promise.resolve()),
  removeOverlaySpinner: jest.fn(),
}));
jest.mock('../fragments.js', () => ({
  createCheckoutFragment: () => mockFragment(),
  selectors: { checkout: {} },
}));
jest.mock('../containers.js', () => {
  const rendered = () => jest.fn(() => Promise.resolve({ remove: jest.fn() }));
  return {
    renderAddressForm: rendered(),
    renderBillingAddressFormSkeleton: rendered(),
    renderBillToShippingAddress: rendered(),
    renderCartSummaryList: rendered(),
    renderCheckoutHeader: rendered(),
    renderCustomerBillingAddresses: rendered(),
    renderCustomerShippingAddresses: rendered(),
    renderGiftOptions: rendered(),
    renderLoginForm: rendered(),
    renderMergedCartBanner: rendered(),
    renderOrderSummary: rendered(),
    renderOutOfStock: rendered(),
    renderPaymentMethods: rendered(),
    renderPlaceOrder: rendered(),
    renderServerError: rendered(),
    renderShippingAddressFormSkeleton: rendered(),
    renderShippingMethods: rendered(),
    renderTermsAndConditions: rendered(),
  };
});
jest.mock('../../../scripts/commerce.js', () => ({ rootLink: (path) => path }));
jest.mock('../../../scripts/initializers/account.js', () => ({}), { virtual: true });
jest.mock('../../../scripts/initializers/checkout.js', () => ({}));
jest.mock('../../../scripts/initializers/order.js', () => ({}));
jest.mock('../../../scripts/initializers/index.js', () => ({ getUserTokenCookie: jest.fn(() => null) }));
jest.mock('../../../scripts/adyen-auth.js', () => ({ adyenFetch: jest.fn() }));
jest.mock('../../adyen-payment/order-result.js', () => ({ readOrderResult: jest.fn() }));
jest.mock('../../adyen-payment/utils.js', () => ({
  commerceToAdyenBillingAddress: jest.fn(),
  commerceToAdyenShippingAddress: jest.fn(),
  formatAmount: jest.fn(),
  isNative3DSAction: (action) => action?.type === 'threeDS2',
  showError: jest.fn(),
}));
// The Adyen block's state is real; only the backend read and the 3DS2 mount are replaced. The
// read stores what order-result returns for the order: the backend keeps the pre-challenge
// IdentifyShopper and its action until the AUTHORISATION webhook arrives.
jest.mock('../../adyen-payment/index.js', () => {
  const state = jest.requireActual('../../adyen-payment/state.js');
  return {
    ...state,
    fetchOrderResult: jest.fn(() => {
      state.setPaymentResultFetchPromise(Promise.resolve().then(() => state.setPaymentResult({
        resultCode: 'IdentifyShopper',
        pspReference: 'PSP-3DS',
        paymentMethod: { type: 'scheme' },
        action: { type: 'threeDS2', paymentData: 'pre-challenge-payment-data' },
      })));
    }),
    mountNative3DSComponent: jest.fn(),
    recoverCart: jest.fn(),
    resumePendingRecovery: jest.fn(() => Promise.resolve(false)),
    setRecoveryStartCallback: jest.fn(),
    getAdyenConfiguration: jest.fn(() => Promise.resolve({})),
  };
});
jest.mock('../../adyen-payment-additional-action/adyen-payment-additional-action.js', () => ({
  renderAction: jest.fn(),
}));
jest.mock('../../adyen-payment/decline.js', () => ({ returnToCheckoutAfterDecline: jest.fn() }));
jest.mock('../../commerce-checkout-success/commerce-checkout-success.js', () => ({
  renderCheckoutSuccess: jest.fn(() => Promise.resolve()),
  preloadCheckoutSuccess: jest.fn(),
}));

const BACKEND_URL = 'https://backend.example.com/api/v1/web/adyen/';
const ORDER = {
  number: '000002087', email: 'shopper@example.com', token: 'order-token', id: 'b3JkZXI=',
};

const flush = async () => {
  for (let i = 0; i < 50; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
};

async function placeOrderNeeding3DS(block) {
  await decorate(block);
  // The order drop-in emits order/placed once placeOrder resolves.
  setPaymentResult({ paymentMethod: { type: 'scheme' } });
  events.emit('order/placed', ORDER);
  await flush();
}

async function complete3DS(resultCode) {
  adyenFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ resultCode, pspReference: 'PSP-3DS', paymentMethod: { type: 'scheme' } }),
  });
  const actions = { resolve: jest.fn(), reject: jest.fn() };
  await createDefaultOnAdditionalDetails(BACKEND_URL, () => null)(
    { data: { details: { threeDSResult: 'r' } } },
    { props: {} },
    actions,
  );
  await flush();
  return actions;
}

describe('commerce-checkout — 3DS2 after the order is placed', () => {
  let block;
  let teardown;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    events.reset();
    localStorage.clear();
    sessionStorage.clear();
    clearPaymentResult();
    clearPendingOrderData();
    teardown = jest.fn();
    mountNative3DSComponent.mockResolvedValue(teardown);
    block = document.createElement('div');
    ['info', 'debug', 'warn', 'error'].forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('mounts the 3DS2 action the order result holds for the placed order', async () => {
    await placeOrderNeeding3DS(block);

    expect(fetchOrderResult).toHaveBeenCalledTimes(1);
    expect(mountNative3DSComponent).toHaveBeenCalledWith(
      { type: 'threeDS2', paymentData: 'pre-challenge-payment-data' },
      ORDER,
      expect.any(Object),
    );
    expect(renderCheckoutSuccess).not.toHaveBeenCalled();
  });

  it('shows the order confirmation after an authorised challenge, without reading the order result or mounting 3DS2 again', async () => {
    await placeOrderNeeding3DS(block);

    await complete3DS('Authorised');

    expect(teardown).toHaveBeenCalled();
    expect(fetchOrderResult).toHaveBeenCalledTimes(1);
    expect(mountNative3DSComponent).toHaveBeenCalledTimes(1);
    expect(adyenFetch).toHaveBeenCalledTimes(1);
    expect(renderCheckoutSuccess).toHaveBeenCalledWith(block, { orderData: ORDER });
  });

  it('does not show the order confirmation after a refused challenge', async () => {
    await placeOrderNeeding3DS(block);

    const actions = await complete3DS('Refused');

    expect(actions.reject).toHaveBeenCalled();
    expect(fetchOrderResult).toHaveBeenCalledTimes(1);
    expect(mountNative3DSComponent).toHaveBeenCalledTimes(1);
    expect(renderCheckoutSuccess).not.toHaveBeenCalled();
  });
});
