/**
 * Tests that a shopper whose payment for a placed order did not go through gets their cart back
 * and lands on checkout with the decline message and their guest details pre-filled.
 */

import { DECLINE_MESSAGE, returnToCheckoutAfterDecline } from '../decline.js';

const ORDER = {
  number: '000001234',
  email: 'shopper@example.com',
  billingAddress: { firstName: 'Jane', lastName: 'Doe' },
};

beforeEach(() => {
  sessionStorage.clear();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('returnToCheckoutAfterDecline', () => {
  it('rebuilds the cart before saving the decline for checkout', async () => {
    const recover = jest.fn(async () => {
      expect(sessionStorage.getItem('adyen_payment_error')).toBeNull();
    });

    await returnToCheckoutAfterDecline(ORDER, recover);

    expect(recover).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('adyen_payment_error')).toBe(DECLINE_MESSAGE);
  });

  it('pre-fills the guest email and name from the placed order', async () => {
    await returnToCheckoutAfterDecline(ORDER);

    expect(sessionStorage.getItem('adyen_guest_email')).toBe('shopper@example.com');
    expect(sessionStorage.getItem('adyen_guest_firstname')).toBe('Jane');
    expect(sessionStorage.getItem('adyen_guest_lastname')).toBe('Doe');
  });

  it('skips guest details the order does not carry', async () => {
    await returnToCheckoutAfterDecline({ number: '000001234' });

    expect(sessionStorage.getItem('adyen_payment_error')).toBe(DECLINE_MESSAGE);
    expect(sessionStorage.getItem('adyen_guest_email')).toBeNull();
    expect(sessionStorage.getItem('adyen_guest_firstname')).toBeNull();
  });

  it('still returns to checkout when sessionStorage is unavailable', async () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    await expect(returnToCheckoutAfterDecline(ORDER)).resolves.toBeUndefined();
  });

  it('does not return to checkout when rebuilding the cart fails', async () => {
    const recover = jest.fn().mockRejectedValue(new Error('recover-cart unavailable'));

    await expect(returnToCheckoutAfterDecline(ORDER, recover)).rejects.toThrow('recover-cart unavailable');
    expect(sessionStorage.getItem('adyen_payment_error')).toBeNull();
  });
});
