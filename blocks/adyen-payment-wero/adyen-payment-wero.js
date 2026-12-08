/**
 * Adyen Wero Payment Method Block
 */

import {
  showLoading, hideLoading, showError, clearError,
} from '../adyen-payment/utils.js';
import { getAdyenCheckout, setActiveComponent } from '../adyen-payment/index.js';

export default async function decorate(block) {
  const container = document.createElement('div');
  container.className = 'adyen-wero-container';
  block.appendChild(container);

  try {
    showLoading(block);

    const checkout = await getAdyenCheckout();
    const component = new window.AdyenWeb.Redirect(checkout, {
      type: 'wero',
      onPaymentFailed: () => showError(container, 'Payment failed. Please try again.'),
      onError: (error) => showError(container, error.message || 'An error occurred.'),
      showPayButton: false,
    });

    clearError(container);
    component.mount(container);
    setActiveComponent(component);
  } catch (error) {
    console.debug('Failed to initialize Wero payment:', error);
    showError(container, 'Failed to load payment form. Please refresh the page.');
  } finally {
    hideLoading(block);
  }
}
