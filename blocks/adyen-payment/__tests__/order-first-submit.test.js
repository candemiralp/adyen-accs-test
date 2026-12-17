/**
 * Tests that a component's own submit (Google Pay / Apple Pay sheet, BACS / SEPA / ACH pay
 * button) pays by placing the Commerce order instead of calling /payments from the browser,
 * and resolves the Adyen SDK from the backend's recorded result. PayPal is the one method that
 * still authorises through /payments.
 */

import { events } from '@dropins/tools/event-bus.js';
import { placeOrder } from '@dropins/storefront-order/api.js';
import * as checkoutApi from '@dropins/storefront-checkout/api.js';
import { adyenFetch } from '../../../scripts/adyen-auth.js';
import { readOrderResult } from '../order-result.js';
import { createDefaultOnSubmit } from '../handlers.js';
import { getPaymentResultSync, clearPaymentResult, getPlacedOrderCartId } from '../state.js';

jest.mock('@dropins/tools/event-bus.js', () => ({
  events: { emit: jest.fn(), on: jest.fn() },
}));

jest.mock('@dropins/storefront-order/api.js', () => ({
  placeOrder: jest.fn(),
  cancelOrder: jest.fn(),
  requestGuestOrderCancel: jest.fn(),
}));

jest.mock('@dropins/storefront-checkout/api.js', () => ({
  setPaymentMethod: jest.fn(),
}));

jest.mock('../utils.js', () => ({
  commerceToAdyenBillingAddress: jest.fn((addr) => addr),
  commerceToAdyenShippingAddress: jest.fn((addr) => addr),
  formatAmount: jest.fn((value, currency) => ({ value: Math.round(value * 100), currency })),
  isNative3DSAction: jest.fn(() => false),
  showError: jest.fn(),
}));

jest.mock('../order-result.js', () => ({
  readOrderResult: jest.fn(),
}));

jest.mock('../../../scripts/adyen-auth.js', () => ({
  adyenFetch: jest.fn(),
}));

const BACKEND_URL = 'https://backend.example.com/api/v1/web/adyen/';
const CART = {
  id: 'masked-cart-abc',
  isVirtual: false,
  total: { includingTax: { value: 121, currency: 'EUR' } },
  items: [{
    uid: 'item-1', name: 'Shirt', quantity: 1, total: { value: 121, currency: 'EUR' },
  }],
};
const CHECKOUT = {
  isGuest: true,
  email: 'shopper@example.com',
  selectedPaymentMethod: { code: 'adyen_googlepay' },
  billingAddress: { telephone: '0612345678', country: { code: 'NL' } },
  shippingAddresses: [{ firstName: 'Jane', lastName: 'Doe' }],
};
const ORDER = {
  number: '000002087', email: 'shopper@example.com', token: 'order-token', id: 'b3JkZXI=',
};
const GOOGLE_PAY_STATE = {
  data: {
    paymentMethod: { type: 'googlepay', googlePayToken: '{"signature":"secret-token"}' },
    browserInfo: { userAgent: 'jest' },
  },
};

function submit(state = GOOGLE_PAY_STATE, checkout = CHECKOUT) {
  const actions = { resolve: jest.fn(), reject: jest.fn() };
  const component = { props: { onError: jest.fn() } };
  const onSubmit = createDefaultOnSubmit(BACKEND_URL, () => CART, () => checkout, 'default');
  return onSubmit(state, component, actions).then(() => ({ actions, component }));
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  clearPaymentResult();
  checkoutApi.setPaymentMethod.mockResolvedValue({});
  placeOrder.mockResolvedValue(ORDER);
  readOrderResult.mockResolvedValue({ resultCode: 'Authorised', pspReference: 'PSP-1' });
  jest.spyOn(console, 'debug').mockImplementation(() => {});
});

describe('createDefaultOnSubmit — order-first payment', () => {
  it.each(['googlepay', 'applepay', 'directdebit_GB', 'sepadirectdebit', 'ach'])(
    'places the order for %s instead of calling /payments from the browser',
    async (type) => {
      await submit({ data: { paymentMethod: { type } } }, { ...CHECKOUT, selectedPaymentMethod: { code: `adyen_${type}` } });

      expect(adyenFetch).not.toHaveBeenCalled();
      expect(placeOrder).toHaveBeenCalledWith(CART.id);
    },
  );

  it('stores the component state on the cart under the selected Commerce payment method, then places the order', async () => {
    await submit(GOOGLE_PAY_STATE, { ...CHECKOUT, selectedPaymentMethod: { code: 'adyen_googlepay' } });

    expect(checkoutApi.setPaymentMethod).toHaveBeenCalledWith({
      code: 'adyen_googlepay',
      additional_data: [{ key: 'state', value: JSON.stringify(GOOGLE_PAY_STATE.data) }],
    });
    expect(checkoutApi.setPaymentMethod.mock.invocationCallOrder[0])
      .toBeLessThan(placeOrder.mock.invocationCallOrder[0]);
    expect(getPlacedOrderCartId()).toBe(CART.id);
  });

  it('falls back to adyen_<type> when the selected method is not an Adyen one', async () => {
    await submit(GOOGLE_PAY_STATE, { ...CHECKOUT, selectedPaymentMethod: { code: 'checkmo' } });

    expect(checkoutApi.setPaymentMethod.mock.calls[0][0].code).toBe('adyen_googlepay');
  });

  it('reads the result of the order just placed, bound to its cart and order token', async () => {
    await submit();

    expect(readOrderResult).toHaveBeenCalledWith({
      backendUrl: BACKEND_URL,
      incrementId: ORDER.number,
      email: ORDER.email,
      cartId: CART.id,
      orderToken: ORDER.token,
      isGuest: true,
    });
  });

  it.each(['Authorised', 'Received', 'Pending', 'Refused', 'Error', 'Cancelled'])(
    'resolves the SDK with the recorded %s, then hands the order over to order/placed',
    async (resultCode) => {
      readOrderResult.mockResolvedValue({ resultCode, pspReference: 'PSP-1' });

      const { actions } = await submit();

      expect(actions.resolve).toHaveBeenCalledWith({ resultCode });
      expect(actions.reject).not.toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith('order/placed', ORDER);
    },
  );

  it('leaves a 3DS action to order/placed instead of handing it to the SDK', async () => {
    const action = { type: 'threeDS2', subtype: 'fingerprint', token: 'tkn' };
    readOrderResult.mockResolvedValue({ resultCode: 'IdentifyShopper', action });

    const { actions } = await submit();

    expect(actions.resolve).toHaveBeenCalledWith({ resultCode: 'IdentifyShopper' });
    expect(getPaymentResultSync()).toMatchObject({ orderNumber: ORDER.number, action });
  });

  it('stores the result tagged with its order, and only the payment method type, never the wallet token', async () => {
    readOrderResult.mockResolvedValue({
      resultCode: 'Authorised', pspReference: 'PSP-1', donationToken: 'donation',
    });

    await submit();

    expect(getPaymentResultSync()).toEqual({
      paymentMethod: { type: 'googlepay' },
      cartId: CART.id,
      orderNumber: ORDER.number,
      pspReference: 'PSP-1',
      resultCode: 'Authorised',
      donationToken: 'donation',
    });
    expect(localStorage.getItem('adyen_payment_result')).not.toContain('secret-token');
  });

  it('does not tag the stored result with the order when it could not be read, so order/placed reads it again', async () => {
    readOrderResult.mockResolvedValue(null);

    const { actions } = await submit();

    expect(getPaymentResultSync()).toEqual({ paymentMethod: { type: 'googlepay' }, cartId: CART.id });
    expect(actions.resolve).toHaveBeenCalledWith({ resultCode: undefined });
    expect(events.emit).toHaveBeenCalledWith('order/placed', ORDER);
  });

  it.each([
    ['setPaymentMethod', () => checkoutApi.setPaymentMethod.mockRejectedValue(new Error('Invalid state'))],
    ['placeOrder', () => placeOrder.mockRejectedValue(new Error('Webhook failed'))],
  ])('fails the sheet without reading a result or emitting order/placed when %s fails', async (_label, arrange) => {
    arrange();

    const { actions, component } = await submit();

    expect(actions.reject).toHaveBeenCalled();
    expect(component.props.onError).toHaveBeenCalled();
    expect(readOrderResult).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalled();
  });
});

describe('createDefaultOnSubmit — PayPal', () => {
  it('still authorises PayPal through /payments before the order exists', async () => {
    adyenFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ resultCode: 'Pending', action: { type: 'sdk', paymentData: 'pd' } }),
    });

    await submit({ data: { paymentMethod: { type: 'paypal', subtype: 'sdk' } } });

    expect(adyenFetch.mock.calls[0][0]).toBe(`${BACKEND_URL}payments`);
    expect(placeOrder).not.toHaveBeenCalled();
  });
});
