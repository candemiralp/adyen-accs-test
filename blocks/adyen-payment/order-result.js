/**
 * Adyen Order Result Module
 *
 * Reads the backend's recorded payment result for a placed order from the
 * order-result action. The backend is the authority on whether an order was
 * paid: placeOrder succeeds even when the order-placement webhook refuses or
 * cancels the payment.
 *
 * Self-contained (imports only adyen-auth.js) so redirect.js can use it
 * without pulling in adyen-payment/index.js.
 */

import { adyenFetch } from '../../scripts/adyen-auth.js';

/**
 * POST to the order-result action.
 *
 * @param {Object} params
 * @param {string} params.backendUrl - Backend integration URL
 * @param {string} params.incrementId - The order increment ID
 * @param {string} params.email - The customer email
 * @param {string|null} [params.cartId] - The cart the order was placed from
 * @param {string} [params.orderToken] - The Commerce order token (`orderV2.token`).
 *   Omitted rather than sent empty when absent: the backend treats a supplied token
 *   as a claim it must verify, so an empty string would be a claim that can never resolve.
 * @param {boolean} [params.isGuest] - Whether the shopper is a guest
 * @returns {Promise<Response>}
 */
export function requestOrderResult({
  backendUrl,
  incrementId,
  email,
  cartId,
  orderToken,
  isGuest,
}) {
  return adyenFetch(
    `${backendUrl.replace(/\/$/, '')}/order-result`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        incrementId,
        customerEmail: email,
        cartId,
        ...(orderToken && { orderToken }),
      }),
    },
    { backendUrl, cartId, isGuest },
  );
}

/**
 * Read the recorded payment result for an order.
 *
 * @param {Object} params - Same as requestOrderResult
 * @returns {Promise<Object|null>} The order result, or null when it cannot be read
 */
export async function readOrderResult(params) {
  try {
    if (!params?.backendUrl || !params.incrementId) return null;
    const response = await requestOrderResult(params);
    if (!response.ok) {
      console.warn(`order-result returned ${response.status} for order ${params.incrementId}`);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.warn(`order-result could not be read for order ${params?.incrementId}:`, error);
    return null;
  }
}
