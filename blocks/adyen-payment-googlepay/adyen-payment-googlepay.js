/**
 * Adyen Google Pay Payment Method Block
 *
 * Google Pay is paid through the checkout-instance-level createDefaultOnSubmit handler,
 * which places the Commerce order with the Google Pay state. The order-placement webhook
 * authorises the payment, and the sheet is resolved from the backend's recorded result.
 *
 * The component-level onSubmit is intentionally omitted — when absent, the Adyen SDK
 * delegates fully to the checkout instance's onSubmit (createDefaultOnSubmit).
 */

import {
  showLoading,
  hideLoading,
  showError,
  clearError,
} from '../adyen-payment/utils.js';
import {
  getAdyenCheckout,
  setActiveComponent,
  validateCheckoutForms,
} from '../adyen-payment/index.js';

export default async function decorate(block) {
  const container = document.createElement('div');
  block.appendChild(container);

  try {
    showLoading(block);

    // Get checkout and create a payment method
    const checkout = await getAdyenCheckout();
    const paymentMethod = new window.AdyenWeb.GooglePay(checkout, {
      showPayButton: true,
      // Validate the checkout forms before the Google Pay sheet opens.
      onClick: (resolve, reject) => (validateCheckoutForms() ? resolve() : reject()),
      onPaymentFailed: () => showError(container, 'Payment failed. Please try again.'),
      onError: (error) => showError(container, error.message || 'An error occurred.'),
    });

    clearError(container);
    // Google Pay is not hidden by browser: isAvailable() decides whether it can be used here.
    paymentMethod.isAvailable().then(() => {
      paymentMethod.mount(container);
      setActiveComponent(paymentMethod);
    }).catch(() => {
      showError(container, 'Google Pay is not available on this device or browser. Please choose another payment method.');
    });
  } catch (error) {
    console.debug('Failed to initialize payment method:', error);
    showError(
      container,
      'Failed to load payment form. Please refresh the page.',
    );
  } finally {
    hideLoading(block);
  }
}
