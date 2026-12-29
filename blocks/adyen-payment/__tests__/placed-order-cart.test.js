/**
 * Tests that the wallet handlers record the cart they place an order from. placeOrder resets
 * the cart, and order-result and donations authenticate a guest against the placed cart, so
 * without this record they are sent with no cartId and answer 401.
 */

import { events } from '@dropins/tools/event-bus.js';
import { placeOrder } from '@dropins/storefront-order/api.js';
import { adyenFetch } from '../../../scripts/adyen-auth.js';
import { createDefaultOnAdditionalDetails } from '../handlers.js';
import {
  getPlacedOrderCartId,
  setPlacedOrderCartId,
  clearPaymentResult,
} from '../state.js';

jest.mock('@dropins/tools/event-bus.js', () => ({
  events: {
    on: jest.fn(), off: jest.fn(), emit: jest.fn(), lastPayload: jest.fn(),
  },
}));
jest.mock('@dropins/storefront-order/api.js', () => ({
  placeOrder: jest.fn(),
  cancelOrder: jest.fn(),
  requestGuestOrderCancel: jest.fn(),
}));
jest.mock('@dropins/tools/lib/aem/configs.js', () => ({ getConfigValue: jest.fn() }));
jest.mock('@dropins/storefront-checkout/api.js', () => ({ setPaymentMethod: jest.fn() }));
jest.mock('../../../scripts/adyen-auth.js', () => ({ adyenFetch: jest.fn() }));

const BASE_URL = 'https://backend.example.com/api/v1/web/adyen/';
const CART_ID = 'wallet-cart-abc';
const ORDER = { number: '000001234', token: 'order-token' };

let cartIdSeenByPlaceOrder;

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  clearPaymentResult();
  setPlacedOrderCartId(null);
  cartIdSeenByPlaceOrder = undefined;
  placeOrder.mockImplementation(() => {
    cartIdSeenByPlaceOrder = getPlacedOrderCartId();
    return Promise.resolve(ORDER);
  });
});

describe('placed order cart', () => {
  it('is recorded by onAdditionalDetails before it places the order (PayPal)', async () => {
    adyenFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ resultCode: 'Authorised', pspReference: 'PSP2' }),
    });
    const onAdditionalDetails = createDefaultOnAdditionalDetails(BASE_URL, () => ({ id: CART_ID }));
    const actions = { resolve: jest.fn(), reject: jest.fn() };

    await onAdditionalDetails({ data: { details: { orderID: 'EC-1' }, paymentData: 'pd' } }, { props: {} }, actions);

    expect(placeOrder).toHaveBeenCalledWith(CART_ID);
    expect(cartIdSeenByPlaceOrder).toBe(CART_ID);
    expect(actions.resolve).toHaveBeenCalled();
  });

  it('leaves order/placed to the order drop-in after placing the order (PayPal)', async () => {
    adyenFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ resultCode: 'Authorised', pspReference: 'PSP2', paymentMethod: { type: 'paypal' } }),
    });
    const onAdditionalDetails = createDefaultOnAdditionalDetails(BASE_URL, () => ({ id: CART_ID }));
    const actions = { resolve: jest.fn(), reject: jest.fn() };

    await onAdditionalDetails({ data: { details: { orderID: 'EC-1' }, paymentData: 'pd' } }, { props: {} }, actions);

    expect(placeOrder).toHaveBeenCalledWith(CART_ID);
    expect(events.emit).not.toHaveBeenCalledWith('order/placed', expect.anything());
    expect(actions.resolve).toHaveBeenCalledWith({ resultCode: 'Authorised' });
  });

  it('authorises nothing from the browser when placeOrder fails (PayPal)', async () => {
    placeOrder.mockRejectedValue(new Error('Webhook failed'));
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    const onAdditionalDetails = createDefaultOnAdditionalDetails(BASE_URL, () => ({ id: CART_ID }));
    const actions = { resolve: jest.fn(), reject: jest.fn() };
    const component = { props: { onError: jest.fn() } };

    await onAdditionalDetails({ data: { details: { orderID: 'EC-1' }, paymentData: 'pd' } }, component, actions);

    expect(adyenFetch).not.toHaveBeenCalled();
    expect(actions.reject).toHaveBeenCalledWith(expect.stringContaining('Please try again'));
    expect(component.props.onError).toHaveBeenCalled();
  });

  it('authenticates the 3DS2 payments-details call with the cart the order was placed from', async () => {
    adyenFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ resultCode: 'Authorised', pspReference: 'PSP4' }),
    });
    setPlacedOrderCartId(CART_ID);
    window.localStorage.setItem('adyen_pending_order', JSON.stringify(ORDER));
    // placeOrder has reset the cart: the checkout now holds a new, empty one.
    const onAdditionalDetails = createDefaultOnAdditionalDetails(BASE_URL, () => ({ id: 'new-empty-cart' }));

    await onAdditionalDetails(
      { data: { details: { threeDSResult: 'r' } } },
      { props: {} },
      { resolve: jest.fn(), reject: jest.fn() },
    );

    const [endpoint, init, authContext] = adyenFetch.mock.calls[0];
    expect(endpoint).toBe(`${BASE_URL}payments-details`);
    expect(JSON.parse(init.body).cartId).toBe(CART_ID);
    expect(authContext).toMatchObject({ backendUrl: BASE_URL, cartId: CART_ID, isGuest: true });
    // No placeOrder runs for a 3DS2 step, so this handler emits order/placed for the placed order.
    expect(events.emit).toHaveBeenCalledWith('order/placed', ORDER);
    expect(placeOrder).not.toHaveBeenCalled();
  });
});
