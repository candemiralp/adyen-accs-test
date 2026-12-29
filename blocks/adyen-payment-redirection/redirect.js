/**
 * Adyen Redirect Handler Module
 *
 * Handles return from Adyen redirect flows (3DS, iDEAL, Bancontact, etc.)
 *
 * This module is self-contained and relies only on localStorage data.
 * No checkout/cart initialization is required.
 */

import { getUserTokenCookie } from '../../scripts/initializers/index.js';
import { rootLink } from '../../scripts/commerce.js';
import '../../scripts/initializers/checkout.js';
import { adyenFetch } from '../../scripts/adyen-auth.js';

// ============================================================================
// STORAGE HELPERS (self-contained to avoid circular dependencies)
// ============================================================================

const STORAGE_KEYS = {
  PAYMENT_RESULT: 'adyen_payment_result',
  PENDING_ORDER: 'adyen_pending_order',
  INTEGRATION_URL: 'adyen_integration_url',
};

function getItem(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setItem(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore localStorage errors
  }
}

function removeItem(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore localStorage errors
  }
}

function getJSON(key) {
  const stored = getItem(key);
  if (!stored) return null;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

function setJSON(key, value) {
  setItem(key, JSON.stringify(value));
}

// ============================================================================
// STATE HELPERS
// ============================================================================

let paymentResultCache = null;

function setPaymentResult(result) {
  paymentResultCache = result;
  setJSON(STORAGE_KEYS.PAYMENT_RESULT, result);
}

function getPaymentResultSync() {
  if (paymentResultCache) {
    return paymentResultCache;
  }
  const stored = getJSON(STORAGE_KEYS.PAYMENT_RESULT);
  if (stored) {
    paymentResultCache = stored;
    return paymentResultCache;
  }
  return null;
}

function clearPaymentResult() {
  paymentResultCache = null;
  removeItem(STORAGE_KEYS.PAYMENT_RESULT);
}

function getPendingOrderData() {
  return getJSON(STORAGE_KEYS.PENDING_ORDER);
}

function clearPendingOrderData() {
  removeItem(STORAGE_KEYS.PENDING_ORDER);
}

function getBackendIntegrationUrl() {
  const entry = getJSON(STORAGE_KEYS.INTEGRATION_URL);
  if (!entry) return null;

  const now = Math.round(Date.now() / 1000);
  const expired = entry[':expiry'] && entry[':expiry'] < now;

  if (expired) {
    return null;
  }

  return entry.value;
}

// Payment outcomes after which the backend cancels the order, so the cart can be recovered.
const FAILURE_RESULT_CODES = ['Refused', 'Cancelled', 'Error'];

// ============================================================================
// URL HELPERS
// ============================================================================

/**
 * Build the order-details URL with appropriate parameters.
 * @param {Object} orderData - Order data containing number and token
 * @returns {string}
 */
export function buildOrderDetailsUrl(orderData) {
  const token = getUserTokenCookie();
  const orderRef = token ? orderData.number : orderData.token;
  const orderNumber = orderData.number;
  const { email } = orderData;
  const encodedOrderRef = encodeURIComponent(orderRef);
  const encodedOrderNumber = encodeURIComponent(orderNumber);
  const encodedEmail = encodeURIComponent(email);

  return token
    ? rootLink(`/order-details?orderRef=${encodedOrderRef}`)
    : rootLink(`/order-details?orderRef=${encodedOrderRef}&orderNumber=${encodedOrderNumber}&email=${encodedEmail}`);
}

// ============================================================================
// REDIRECT HANDLER
// ============================================================================

/**
 * @typedef {Object} RedirectResult
 * @property {boolean} success - Whether the redirect was handled successfully
 * @property {string} [redirect] - URL to redirect to (if applicable)
 * @property {boolean} [paymentDeclined] - Adyen refused the payment; the order is cancelled
 * @property {boolean} [paymentFailed] - The payment's outcome could not be established
 * @property {Object} [orderData] - The placed order, when the payment did not succeed
 * @property {string} [cartId] - The cart the order was placed from, for cart recovery
 * @property {string} [resultCode] - The failed resultCode, when declined
 * @property {string} [error] - Error message (if any)
 */

/**
 * Handle return from Adyen redirect (3DS, iDEAL, Bancontact, Klarna, Affirm, etc.)
 *
 * Every payment places its Commerce order before the shopper is redirected, so the
 * order exists and pendingOrderData identifies it. The redirectResult is submitted to
 * finish the payment for that order, and the shopper lands on its confirmation.
 *
 * Without pendingOrderData (another device, cleared storage) there is no order to
 * finish here: the shopper is sent back to checkout. The payment's outcome still
 * reaches the order through the Adyen webhook.
 *
 * @param {Object} params
 * @param {Function} params.removeOverlaySpinner - Hide loading spinner
 * @returns {Promise<RedirectResult>} Result of the redirect handling
 */
export async function handleAdyenRedirect({
  removeOverlaySpinner,
}) {
  const urlParams = new URLSearchParams(window.location.search);
  const redirectResultParam = urlParams.get('redirectResult');

  if (!redirectResultParam) {
    return { success: true, redirect: '/checkout' };
  }

  const storedPendingOrder = getPendingOrderData();
  // The cart the order was placed from, recorded with the payment result before the
  // redirect. The guest token is bound to it (without it payments-details answers 401),
  // and cart recovery needs it after a decline.
  const cartId = getPaymentResultSync()?.cartId;

  try {
    if (!storedPendingOrder) {
      return { success: false, redirect: '/checkout' };
    }

    const backendUrl = getBackendIntegrationUrl();
    if (!backendUrl) {
      throw new Error('Backend integration URL not found in cache');
    }

    const response = await adyenFetch(`${backendUrl}payments-details`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cartId, details: { redirectResult: redirectResultParam } }),
    }, { backendUrl, cartId, isGuest: !getUserTokenCookie() });

    if (!response.ok) {
      throw new Error(`Payment details request failed: ${response.status}`);
    }

    const paymentResult = await response.json();

    if (paymentResult.resultCode === 'Authorised'
      || paymentResult.resultCode === 'Pending'
      || paymentResult.resultCode === 'Received') {
      setPaymentResult({
        pspReference: paymentResult.pspReference,
        merchantReference: paymentResult.merchantReference,
        paymentMethod: paymentResult.paymentMethod,
        donationToken: paymentResult.donationToken,
        action: paymentResult.action,
        resultCode: paymentResult.resultCode,
      });

      clearPendingOrderData();
      return { success: true, orderData: storedPendingOrder };
    }

    clearPaymentResult();
    clearPendingOrderData();
    console.warn('Adyen redirect payment failed for existing order:', paymentResult.resultCode);
    if (FAILURE_RESULT_CODES.includes(paymentResult.resultCode)) {
      return {
        success: false,
        paymentDeclined: true,
        orderData: storedPendingOrder,
        cartId,
        resultCode: paymentResult.resultCode,
      };
    }
    return {
      success: false,
      paymentFailed: true,
      orderData: storedPendingOrder,
      error: paymentResult.resultCode,
    };
  } catch (error) {
    clearPaymentResult();
    clearPendingOrderData();
    console.debug('Adyen redirect handling error:', error);
    return {
      success: false,
      paymentFailed: true,
      orderData: storedPendingOrder,
      error: error.message,
    };
  } finally {
    removeOverlaySpinner();
  }
}
