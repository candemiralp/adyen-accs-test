/**
 * Return the shopper to checkout after the payment for a placed order did not go through.
 *
 * Shared by the checkout block (declined payment, closed 3DS modal) and the redirect return page.
 */

import { STORAGE_KEYS } from './storage.js';

export const DECLINE_MESSAGE = "We're sorry, your payment was declined. Please try again or use a different payment method.";

/**
 * Rebuild the cart (when `recover` is given), then reload checkout with the decline message and
 * the guest's email and name pre-filled. These are read from the placed order, which stays
 * correct after placeOrder has reset the checkout data.
 * @param {Object} orderData - The placed order (email, billingAddress)
 * @param {Function} [recover] - Rebuilds the cart; awaited before checkout is reloaded
 */
export async function returnToCheckoutAfterDecline(orderData, recover) {
  if (recover) {
    await recover();
  }

  try {
    sessionStorage.setItem(STORAGE_KEYS.PAYMENT_ERROR, DECLINE_MESSAGE);
    if (orderData.email) {
      sessionStorage.setItem(STORAGE_KEYS.GUEST_EMAIL, orderData.email);
    }
    if (orderData.billingAddress?.firstName) {
      sessionStorage.setItem(STORAGE_KEYS.GUEST_FIRSTNAME, orderData.billingAddress.firstName);
    }
    if (orderData.billingAddress?.lastName) {
      sessionStorage.setItem(STORAGE_KEYS.GUEST_LASTNAME, orderData.billingAddress.lastName);
    }
  } catch {
    // Ignore sessionStorage errors
  }

  window.location.href = '/checkout';
}
