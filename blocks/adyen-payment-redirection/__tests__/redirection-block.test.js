/**
 * Tests that the redirect return page recovers the cart after a declined payment, and only then:
 * an outcome it could not establish may still be paid, so that order is left alone.
 */

import { handleAdyenRedirect } from '../redirect.js';
import { recoverCart, setPaymentResult } from '../../adyen-payment/index.js';
import decorate from '../adyen-payment-redirection.js';

jest.mock('../../../scripts/aem.js', () => ({ readBlockConfig: jest.fn(() => ({})) }));

jest.mock('../redirect.js', () => ({
  handleAdyenRedirect: jest.fn(),
  buildOrderDetailsUrl: jest.fn(() => '/order-details'),
}));

jest.mock('../../commerce-checkout-success/commerce-checkout-success.js', () => ({
  preloadCheckoutSuccess: jest.fn(),
  renderCheckoutSuccess: jest.fn(),
}));

jest.mock('../../adyen-payment/index.js', () => ({
  restoreFromSnapshot: jest.fn(),
  recoverCart: jest.fn(),
  setPaymentResult: jest.fn(),
}));

const ORDER = {
  number: '000001234',
  email: 'shopper@example.com',
  token: 'order-token',
  id: 'b3JkZXI=',
  billingAddress: { firstName: 'Jane', lastName: 'Doe' },
};

beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  recoverCart.mockResolvedValue(undefined);
});

describe('adyen-payment-redirection block', () => {
  it('recovers the cart the order was placed from after a declined payment', async () => {
    handleAdyenRedirect.mockResolvedValue({
      success: false, paymentDeclined: true, orderData: ORDER, cartId: 'masked-cart-abc', resultCode: 'Refused',
    });

    await decorate(document.createElement('div'));

    expect(setPaymentResult).toHaveBeenCalledWith({ resultCode: 'Refused', cartId: 'masked-cart-abc' });
    expect(setPaymentResult.mock.invocationCallOrder[0])
      .toBeLessThan(recoverCart.mock.invocationCallOrder[0]);
    expect(recoverCart).toHaveBeenCalledWith(ORDER.number, ORDER.email, 'Refused', {
      orderToken: ORDER.token,
      orderId: ORDER.id,
      comment: 'Payment declined by Adyen: Refused',
    });
    expect(sessionStorage.getItem('adyen_payment_error')).toContain('declined');
  });

  it('shows the payment error, without recovering the cart, when the outcome is unknown', async () => {
    handleAdyenRedirect.mockResolvedValue({
      success: false, paymentFailed: true, orderData: ORDER, error: 'Payment details request failed: 500',
    });
    const block = document.createElement('div');

    await decorate(block);

    expect(recoverCart).not.toHaveBeenCalled();
    expect(block.querySelector('.adyen-payment-error')).not.toBeNull();
  });
});
