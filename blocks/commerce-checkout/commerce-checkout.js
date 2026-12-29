/* eslint-disable import/no-unresolved */
/* eslint-disable no-unused-vars */

// Dropin Tools
import { events } from '@dropins/tools/event-bus.js';
import { initReCaptcha } from '@dropins/tools/recaptcha.js';

// Order Dropin Modules
import * as orderApi from '@dropins/storefront-order/api.js';
import * as checkoutApi from '@dropins/storefront-checkout/api.js';

// Check out Dropin Libraries
import {
  createScopedSelector,
  isVirtualCart,
  setMetaTags,
  validateForms,
} from '@dropins/storefront-checkout/lib/utils.js';

// Payment Services Dropin
import { PaymentMethodCode } from '@dropins/storefront-payment-services/api.js';

// Block Utilities
import {
  buildOrderDetailsUrl,
  displayOverlaySpinner,
  removeOverlaySpinner,
} from './utils.js';

// Fragment functions
import { createCheckoutFragment, selectors } from './fragments.js';

// Container functions
import {
  renderAddressForm,
  renderBillingAddressFormSkeleton,
  renderBillToShippingAddress,
  renderCartSummaryList,
  renderCheckoutHeader,
  renderCustomerBillingAddresses,
  renderCustomerShippingAddresses,
  renderGiftOptions,
  renderLoginForm,
  renderMergedCartBanner,
  renderOrderSummary,
  renderOutOfStock,
  renderPaymentMethods,
  renderPlaceOrder,
  renderServerError,
  renderShippingAddressFormSkeleton,
  renderShippingMethods,
  renderTermsAndConditions,
} from './containers.js';

// Constants
import {
  BILLING_ADDRESS_DATA_KEY,
  BILLING_FORM_NAME,
  LOGIN_FORM_NAME,
  PURCHASE_ORDER_FORM_NAME,
  SHIPPING_ADDRESS_DATA_KEY,
  SHIPPING_FORM_NAME,
  TERMS_AND_CONDITIONS_FORM_NAME,
} from './constants.js';

import { rootLink } from '../../scripts/commerce.js';

// Initializers
import '../../scripts/initializers/account.js';
import '../../scripts/initializers/checkout.js';
import '../../scripts/initializers/order.js';
import {
  getActiveComponent,
  setPendingOrderData,
  clearPendingOrderData,
  clearPaymentResult,
  fetchOrderResult,
  getPaymentResult,
  getPaymentResultSync,
  setPaymentResult,
  mountNative3DSComponent,
  recoverCart,
  resumePendingRecovery,
  setRecoveryStartCallback,
  setPlacedOrderCartId,
  getPlacedOrderCartId,
  setCheckoutFormsValidator,
} from '../adyen-payment/index.js';
import { isNative3DSAction, showError } from '../adyen-payment/utils.js';
import { renderAction } from '../adyen-payment-additional-action/adyen-payment-additional-action.js';
import { STORAGE_KEYS } from '../adyen-payment/storage.js';
import { returnToCheckoutAfterDecline } from '../adyen-payment/decline.js';

// Checkout success block import
import {
  renderCheckoutSuccess,
  preloadCheckoutSuccess,
} from '../commerce-checkout-success/commerce-checkout-success.js';

function redirectToCartIfEmpty(cartData) {
  const isOrderPlaced = events.lastPayload('order/placed') !== undefined;

  if (!isOrderPlaced && (cartData === null || cartData?.items?.length === 0)) {
    window.location.href = rootLink('/cart');
  }
}

export default async function decorate(block) {
  setMetaTags('Checkout');
  document.title = 'Checkout';

  // A declined customer order whose cart recovery needs the customer to sign in:
  // either send them to sign in, or replay the recovery now that they have.
  if (await resumePendingRecovery()) return;

  // Capture whether this page load is a payment-failure recovery redirect.
  // The failure handler writes PAYMENT_ERROR to sessionStorage before
  // navigating here. Two things depend on this flag:
  //  - we must not reload on 'authenticated' — doing so would destroy the
  //    error banner injection before .checkout-payment-methods__content
  //    renders.
  //  - the recovery cart is a freshly-provisioned cart whose item
  //    restoration is best-effort and can legitimately come back empty
  //    (see recover-cart). redirectToCartIfEmpty must not treat that as a
  //    "customer browsed to checkout with nothing in their cart" and bounce
  //    them to /cart — that races with (and reliably wins against) the
  //    decline banner ever being shown.
  let isPaymentErrorRecovery = false;
  try {
    isPaymentErrorRecovery = !!sessionStorage.getItem(
      STORAGE_KEYS.PAYMENT_ERROR,
    );
  } catch {
    /* ignore */
  }

  const cartData = events.lastPayload('cart/initialized');
  if (!isPaymentErrorRecovery) {
    redirectToCartIfEmpty(cartData);
  }

  // Track whether the first 'authenticated' event has been received.
  // The auth dropin always emits 'authenticated' once on init (true for a
  // logged-in customer, false for a guest).  We must not reload on that
  // initial event — only on a transition from false→true that happens
  // after page load (i.e. the customer signs in mid-checkout).
  let firstAuthEventReceived = false;

  // Container and component references
  let shippingForm;
  let billingForm;
  let shippingAddresses;
  let billingAddresses;

  // Track the payment method code used when placing an order
  // Used to determine if pending order data should be stored for Adyen payments
  let lastPlacedOrderPaymentCode = null;

  // Preload the checkout-success block once the customer initiates checkout.
  // Called inside handlePlaceOrder, so it fires while the order is processing,
  // giving the browser time to fetch the CSS before it is necessary.
  let successPreloaded = false;
  const ensureSuccessPreloaded = () => {
    if (!successPreloaded) {
      successPreloaded = true;
      preloadCheckoutSuccess();
    }
  };

  // Guest email to restore after a payment failure redirect.
  // Set by restoreGuestFields() and consumed in handleCheckoutUpdated() once
  // checkout/initialized fires and the dropin has a valid cartId.
  let pendingGuestEmailRestore = null;

  const shippingFormRef = { current: null };
  const billingFormRef = { current: null };
  const creditCardFormRef = { current: null };
  const loaderRef = { current: null };
  // Set to true from the moment Place Order is clicked until the spinner is
  // legitimately handed off or removed.  Prevents checkout/updated (fired by
  // cart/reset after placeOrder) from calling removeOverlaySpinner and causing
  // the spinner to flicker off between placeOrder resolving and handleOrderPlaced
  // mounting the 3DS2 modal.
  let placingOrder = false;

  events.on('order/placed', () => {
    setMetaTags('Order Confirmation');
    document.title = 'Order Confirmation';
  });

  // Create the checkout layout using fragments
  const checkoutFragment = createCheckoutFragment();

  // Create a scoped selector for the checkout fragment
  const getElement = createScopedSelector(checkoutFragment);

  // Get all checkout elements using centralized selectors
  const $content = getElement(selectors.checkout.content);
  const $loader = getElement(selectors.checkout.loader);
  const $mergedCartBanner = getElement(selectors.checkout.mergedCartBanner);
  const $heading = getElement(selectors.checkout.heading);
  const $serverError = getElement(selectors.checkout.serverError);
  const $outOfStock = getElement(selectors.checkout.outOfStock);
  const $login = getElement(selectors.checkout.login);
  const $shippingForm = getElement(selectors.checkout.shippingForm);
  const $billToShipping = getElement(selectors.checkout.billToShipping);
  const $delivery = getElement(selectors.checkout.delivery);
  const $paymentMethods = getElement(selectors.checkout.paymentMethods);
  const $billingForm = getElement(selectors.checkout.billingForm);
  const $orderSummary = getElement(selectors.checkout.orderSummary);
  const $cartSummary = getElement(selectors.checkout.cartSummary);
  const $placeOrder = getElement(selectors.checkout.placeOrder);
  const $giftOptions = getElement(selectors.checkout.giftOptions);
  const $termsAndConditions = getElement(selectors.checkout.termsAndConditions);

  block.appendChild(checkoutFragment);

  // Fill the guest email input via the native setter, so Preact's controlled
  // component picks up the change.  Used both in restoreGuestFields (initial
  // DOM fill) and in handleCheckoutUpdated (re-fill after checkout/initialized
  // resets the Preact state to "").
  function fillGuestEmailInput(loginContainer, email) {
    if (!email) return;
    const emailInput = loginContainer.querySelector(
      'input[name="customer-email"]',
    );
    if (!emailInput) return;
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;
    if (nativeInputValueSetter) {
      nativeInputValueSetter.call(emailInput, email);
    } else {
      emailInput.value = email; // eslint-disable-line no-param-reassign
    }
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    emailInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const validateCheckoutForms = () => validateForms([
    { name: LOGIN_FORM_NAME },
    { name: SHIPPING_FORM_NAME, ref: shippingFormRef },
    { name: BILLING_FORM_NAME, ref: billingFormRef },
    { name: PURCHASE_ORDER_FORM_NAME },
    { name: TERMS_AND_CONDITIONS_FORM_NAME },
  ]);
  // Wallet buttons open their payment sheet without Place Order, so they run this
  // from onClick. Forms only: a wallet component is not valid until its sheet completes.
  setCheckoutFormsValidator(validateCheckoutForms);

  const handleValidation = () => {
    let success = validateCheckoutForms();

    const selectedRadio = $paymentMethods.querySelector(
      'input[type="radio"][name="payment-method"]:checked',
    );
    if (selectedRadio) {
      const isAdyenPayment = selectedRadio.value?.startsWith('adyen_');
      if (isAdyenPayment) {
        const component = getActiveComponent();
        if (component) {
          if (!component.isValid) {
            success = false;
            component.showValidation();
            $paymentMethods.scrollTo();
          }
        }
      }
    }
    return success;
  };

  // Reset order placement state variables
  const resetPlacingOrderState = () => {
    lastPlacedOrderPaymentCode = null;
    // Don't clear the placed order cart here - it's needed by the order success
    // page for donation component initialization. Instead, keep it in sessionStorage for
    // the order success page to access, and clear it only after rendering is complete.
  };

  const handlePlaceOrder = async ({ cartId, code }) => {
    console.info('[handlePlaceOrder] CALLED - Starting order placement:', {
      cartId,
      code,
      placingOrder,
      timestamp: new Date().toISOString(),
    });
    console.info('[handlePlaceOrder] Stack trace:');
    console.debug('Stack trace');

    ensureSuccessPreloaded();
    placingOrder = true;
    // Store the cartId before placeOrder is called, since cart/reset will clear sessionStorage
    setPlacedOrderCartId(cartId);
    await displayOverlaySpinner(loaderRef, $loader);
    // Clear any stale pendingOrderData from a previous redirect flow, so an action's
    // completion can only ever finish the order about to be placed.
    clearPendingOrderData();
    try {
      // Payment Services credit card
      if (code === PaymentMethodCode.CREDIT_CARD) {
        console.info('[handlePlaceOrder] Payment Services credit card path');
        if (!creditCardFormRef.current) {
          console.error('Credit card form not rendered.');
          placingOrder = false;
          removeOverlaySpinner(loaderRef, $loader);
          return;
        }
        if (!creditCardFormRef.current.validate()) {
          // Credit card form is invalid; abort order placement
          console.info('[handlePlaceOrder] Credit card form invalid, aborting');
          placingOrder = false;
          removeOverlaySpinner(loaderRef, $loader);
          return;
        }
        // Submit a Payment Services credit card form
        console.info('[handlePlaceOrder] Submitting credit card form');
        await creditCardFormRef.current.submit();
      } else if (code.startsWith('adyen_')) {
        // Adyen payment method
        console.info('[handlePlaceOrder] Adyen payment method:', code);
        const component = getActiveComponent();
        if (!component) {
          console.debug('Adyen payment component not found.');
          placingOrder = false;
          removeOverlaySpinner(loaderRef, $loader);
          return;
        }
        lastPlacedOrderPaymentCode = code;
        console.info('[handlePlaceOrder] Adyen method, proceeding with standard flow');
        // Set a payment method with the component state. The order-placement webhook
        // authorises the payment, including any 3DS2 authentication, after the order exists.
        console.info('[handlePlaceOrder] Setting payment method via setPaymentMethod API');
        await checkoutApi.setPaymentMethod({
          code,
          additional_data: [{ key: 'state', value: JSON.stringify(component.data) }],
        });
      }
      // Place order
      // eslint-disable-next-line no-console
      console.info(`[placeOrder] Starting placeOrder for cartId: ${cartId}`);
      // eslint-disable-next-line no-console
      console.info(`[placeOrder] Payment method code: ${code}`);
      const placeOrderStartTime = Date.now();
      try {
        await orderApi.placeOrder(cartId);
        const placeOrderDuration = Date.now() - placeOrderStartTime;
        // eslint-disable-next-line no-console
        console.info(
          `[placeOrder] SUCCESS after ${placeOrderDuration}ms for cartId: ${cartId}`,
        );
      } catch (placeOrderError) {
        const placeOrderDuration = Date.now() - placeOrderStartTime;
        // eslint-disable-next-line no-console
        console.error(
          `[placeOrder] FAILED after ${placeOrderDuration}ms for cartId: ${cartId}`,
          placeOrderError,
        );
        throw placeOrderError;
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('[handlePlaceOrder] Caught error:', error);
      placingOrder = false;
      removeOverlaySpinner(loaderRef, $loader);
      throw error;
    }
    // For non-Adyen payments the spinner is removed here (synchronously after
    // placeOrder resolves, before handleOrderPlaced fires via BroadcastChannel).
    // For Adyen payments handleOrderPlaced owns the spinner from this point —
    // removing it here would cause a visible flash because BroadcastChannel
    // delivers order/placed asynchronously (after this line runs).
    if (!code.startsWith('adyen_')) {
      placingOrder = false;
      removeOverlaySpinner(loaderRef, $loader);
    }
  };

  // First, render the place order component
  await renderPlaceOrder($placeOrder, { handleValidation, handlePlaceOrder });

  // Render the remaining containers
  const [
    _mergedCartBanner,
    _header,
    _serverError,
    _outOfStock,
    _loginForm,
    shippingFormSkeleton,
    _billToShipping,
    _shippingMethods,
    _paymentMethods,
    billingFormSkeleton,
    _orderSummary,
    _cartSummary,
    _termsAndConditions,
    _giftOptions,
  ] = await Promise.all([
    renderMergedCartBanner($mergedCartBanner),

    renderCheckoutHeader($heading, 'Checkout'),

    renderServerError($serverError, $content),

    renderOutOfStock($outOfStock),

    renderLoginForm($login),

    renderShippingAddressFormSkeleton($shippingForm),

    renderBillToShippingAddress($billToShipping),

    renderShippingMethods($delivery),

    renderPaymentMethods($paymentMethods, creditCardFormRef),

    renderBillingAddressFormSkeleton($billingForm),

    renderOrderSummary($orderSummary),

    renderCartSummaryList($cartSummary),

    renderTermsAndConditions($termsAndConditions),

    renderGiftOptions($giftOptions),
  ]);

  async function initializeCheckout(data) {
    await initReCaptcha(0);
    if (data.isGuest) await displayGuestAddressForms(data);
    else {
      // Do not remove the spinner if a place-order flow is in progress —
      // cart/reset (emitted by placeOrder) triggers checkout/updated which
      // calls here, but the spinner must stay up until the 3DS2 modal appears
      // (or until handleOrderPlaced takes over and removes it via onMounted).
      if (!placingOrder) removeOverlaySpinner(loaderRef, $loader);
      await displayCustomerAddressForms(data);
    }
  }

  async function displayGuestAddressForms(data) {
    if (isVirtualCart(data)) {
      shippingForm?.remove();
      shippingForm = null;
      $shippingForm.innerHTML = '';
    } else if (!shippingForm) {
      shippingFormSkeleton.remove();

      shippingForm = await renderAddressForm(
        $shippingForm,
        shippingFormRef,
        data,
        'shipping',
      );
    }

    if (!billingForm) {
      billingFormSkeleton.remove();

      billingForm = await renderAddressForm(
        $billingForm,
        billingFormRef,
        data,
        'billing',
      );
    }
  }

  async function displayCustomerAddressForms(data) {
    if (isVirtualCart(data)) {
      shippingAddresses?.remove();
      shippingAddresses = null;
      $shippingForm.innerHTML = '';
    } else if (!shippingAddresses) {
      shippingForm?.remove();
      shippingForm = null;
      shippingFormRef.current = null;

      shippingAddresses = await renderCustomerShippingAddresses(
        $shippingForm,
        shippingFormRef,
        data,
      );
    }

    if (!billingAddresses) {
      billingForm?.remove();
      billingForm = null;
      billingFormRef.current = null;

      billingAddresses = await renderCustomerBillingAddresses(
        $billingForm,
        billingFormRef,
        data,
      );
    }
  }

  async function handleCheckoutUpdated(data) {
    if (!data) return;

    // If a guest email was saved before a payment-failure redirect, set it on
    // the new cart now that the dropin has initialized (cartId is valid).
    // checkout/initialized fires with email:"" on the freshly recovered cart;
    // the LoginForm's internal listener resets the Preact state to "" at that
    // point.  We call setGuestEmailOnCart here so the subsequent checkout/updated
    // (triggered by the mutation) carries email:guestEmail and the LoginForm
    // corrects its state automatically.  We also re-fill the DOM input immediately,
    // so the field is not visibly blank in the window between checkout/initialized
    // clearing it and checkout/updated restoring it.
    if (pendingGuestEmailRestore && data.isGuest) {
      const emailToRestore = pendingGuestEmailRestore;
      pendingGuestEmailRestore = null; // consume once
      checkoutApi.setGuestEmailOnCart(emailToRestore).catch((err) => {
        console.warn('handleCheckoutUpdated: setGuestEmailOnCart failed:', err);
      });
      // Re-fill the DOM input immediately — checkout/initialized has already
      // reset the controlled Preact input to "".
      fillGuestEmailInput($login, emailToRestore);
    }

    await initializeCheckout(data);
  }

  function handleAuthenticated(authenticated) {
    // The first event is always the initial auth state on page load — skip it.
    if (!firstAuthEventReceived) {
      firstAuthEventReceived = true;
      return;
    }

    if (!authenticated) return;

    // When a customer creates an account on the checkout success page and then
    // signs in, they will be redirected to the order details page with the order
    // number as orderRef, allowing the order details to be displayed
    const orderData = events.lastPayload('order/placed');
    if (orderData) {
      const url = buildOrderDetailsUrl(orderData);
      window.history.pushState({}, '', url);
    }

    // Only reload when the user signs in *during* the current page session.
    // If this page load is a 3DS2 payment failure recovery redirect (indicated
    // by PAYMENT_ERROR in sessionStorage), a reload is destructive: it fires
    // before the payment-methods dropin renders, preventing the decline error
    // banner from being displayed to the customer.
    if (!isPaymentErrorRecovery) {
      window.location.reload();
    }
  }

  function handleCheckoutValues(payload) {
    const { isBillToShipping } = payload;
    $billingForm.style.display = isBillToShipping ? 'none' : 'block';
  }

  /**
   * The payment for a placed order did not go through. Rebuild the cart (unless the
   * backend already did), and send the shopper back to checkout.
   * @param {Object} orderData - The placed order
   * @param {string} resultCode - The failed or abandoned result
   * @param {Object} [options]
   * @param {boolean} [options.recover=true] - Whether to call recover-cart
   */
  async function declineAndReturnToCheckout(orderData, resultCode, { recover = true } = {}) {
    // Remove loader before recovery — we will redirect back to checkout
    removeOverlaySpinner(loaderRef, $loader);
    placingOrder = false;
    resetPlacingOrderState();
    await returnToCheckoutAfterDecline(orderData, recover ? () => {
      console.info('[handleOrderPlaced] TRIGGERING RECOVERY - calling recoverCart');
      return recoverCart(orderData.number, orderData.email, resultCode, {
        orderToken: orderData.token,
        orderId: orderData.id,
        comment: `Payment declined by Adyen: ${resultCode}`,
      });
    } : undefined);
  }

  async function handleOrderPlaced(orderData) {
    console.info('[handleOrderPlaced] Called with orderData:', {
      number: orderData?.number,
      email: orderData?.email,
      id: orderData?.id,
      token: orderData?.token,
    });

    // lastPlacedOrderPaymentCode is set when the storefront Place Order button is
    // clicked (server-side card flow, Google Pay). For wallet payments that bypass
    // the Place Order button (Apple Pay), it remains null — fall back to the stored
    // payment result which is always written before order/placed is emitted.
    const isAdyenPayment = lastPlacedOrderPaymentCode?.startsWith('adyen_')
      || getPaymentResultSync()?.paymentMethod?.type != null;

    console.info('[handleOrderPlaced] isAdyenPayment:', isAdyenPayment);
    console.info('[handleOrderPlaced] lastPlacedOrderPaymentCode:', lastPlacedOrderPaymentCode);
    console.info('[handleOrderPlaced] paymentResultSync:', getPaymentResultSync());

    if (isAdyenPayment) {
      console.info('[handleOrderPlaced] Adyen payment - displaying spinner and fetching result');
      await displayOverlaySpinner(loaderRef, $loader);

      // Always read the outcome from the backend, even when a wallet already received
      // 'Authorised' from /payments. The order-placement webhook can still reject that payment
      // for this order (and cancel the order), and only order-result knows. The webhook runs
      // inside placeOrder, so its result is stored before order/placed fires.
      // Pass the stored cartId so it's available even after cart/reset has cleared sessionStorage
      console.info('[handleOrderPlaced] Fetching order result for:', {
        orderNumber: orderData.number,
        email: orderData.email,
        cartId: getPlacedOrderCartId(),
        hasOrderToken: !!orderData.token,
      });
      // orderData.token is the Commerce order token for this specific order — the same anchor
      // already sent to recover-cart. Guest orders carry it; authenticated orders do not, and
      // the backend binds those to the account instead.
      // A component's own submit (wallet sheet, pay button) starts reading the result for this
      // order before order/placed is delivered; getPaymentResult waits for that read, and the
      // result is fetched here only when no read for this order succeeded.
      let result = await getPaymentResult();
      if (result?.orderNumber !== orderData.number) {
        fetchOrderResult(
          orderData.number,
          orderData.email,
          getPlacedOrderCartId(),
          orderData.token,
        );
        result = await getPaymentResult();
      }

      console.info('[handleOrderPlaced] Payment result received:', {
        resultCode: result?.resultCode,
        pspReference: result?.pspReference,
        newCartId: result?.newCartId,
        action: result?.action ? 'has 3DS action' : 'no action',
        keys: result ? Object.keys(result) : [],
      });

      // Cart recovery: if payment failed and no cart was yet created,
      // call the backend recover-cart action to create a new cart so the
      // customer can retry checkout.
      const FAILURE_RESULT_CODES = ['Refused', 'Error', 'Cancelled'];
      console.info('[handleOrderPlaced] Checking recovery conditions:', {
        hasResultCode: !!result?.resultCode,
        isFailure: result?.resultCode && FAILURE_RESULT_CODES.includes(result.resultCode),
        hasNewCartId: !!result?.newCartId,
        shouldRecover:
        result?.resultCode
        && FAILURE_RESULT_CODES.includes(result.resultCode)
        && !result.newCartId,
      });

      if (result?.resultCode && FAILURE_RESULT_CODES.includes(result.resultCode)) {
        await declineAndReturnToCheckout(orderData, result.resultCode, {
          // The backend may already have recovered the cart and returned its id.
          recover: !result.newCartId,
        });
        return;
      }

      if (result?.action?.type === 'redirect') {
        // The shopper leaves the page to complete the payment, so do not show the order
        // confirmation first: keep the spinner up and start the redirect. renderAction records
        // the pending order and saves the checkout instance, so the return page can finish
        // the payment for this order and show the confirmation then.
        console.info('[handleOrderPlaced] Redirect action - redirecting without the success page');
        resetPlacingOrderState();
        const redirectContainer = document.createElement('div');
        redirectContainer.hidden = true;
        document.body.appendChild(redirectContainer);
        try {
          await renderAction(redirectContainer, result.action, orderData);
        } catch (redirectError) {
          console.error('[handleOrderPlaced] Redirect could not be started:', redirectError);
          placingOrder = false;
          removeOverlaySpinner(loaderRef, $loader);
          showError(
            document.body,
            'We could not open the payment page. Please try again or use a different payment method.',
          );
        }
        return;
      }

      if (result?.action && isNative3DSAction(result.action)) {
        console.info('[handleOrderPlaced] 3DS action detected - mounting modal');
        // Native 3DS: mount the 3DS component in a modal overlay and wait for it to complete.
        // mountNative3DSComponent returns a teardown function to remove the modal.
        // The onAdditionalDetails handler (createDefaultOnAdditionalDetails in handlers.js)
        // will call payments-details. The order is already placed at this point, so we store
        // orderData as pendingOrderData so onAdditionalDetails takes the server-side branch
        // (finds storedPendingOrder → emits order/placed directly, no second placeOrder call).
        // That second order/placed fires the subscription below which tears down the modal.
        // NOTE: the spinner is removed inside mountNative3DSComponent right after the modal
        // is appended to the DOM, so the transition is seamless (no bare-page flash).
        resetPlacingOrderState();
        setPendingOrderData(orderData);

        // Register the success listener BEFORE mounting to avoid a race condition where
        // 3DS completes (and order/placed fires) before the listener is registered.
        // teardownRef holds a reference updated as soon as mountNative3DSComponent
        // resolves — even if order/placed fires first, the subscription checks teardownRef
        // again after mount so the teardown is never missed.
        let subscriptionDone = false;
        const teardownRef = { current: null };
        const subscription = events.on('order/placed', () => {
          console.info('[handleOrderPlaced] 3DS subscription fired - second order/placed event');
          if (subscriptionDone) return;
          subscriptionDone = true;
          subscription.off();
          if (typeof teardownRef.current === 'function') {
            console.debug('[handleOrderPlaced] Calling teardown to remove 3DS modal');
            teardownRef.current();
          }
          // Clear the action so renderCheckoutSuccess does not call renderAction
          // (which would trigger a redirect). The second order/placed invocation of
          // handleOrderPlaced will call getPaymentResult() — by the time it does,
          // the action field will already be gone from the in-memory cache.
          const currentResult = getPaymentResultSync();
          if (currentResult) {
            const { action: _action, ...resultWithoutAction } = currentResult;
            setPaymentResult(resultWithoutAction);
          }
        });

        try {
          console.debug('[handleOrderPlaced] Calling mountNative3DSComponent...');
          teardownRef.current = await mountNative3DSComponent(
            result.action,
            orderData,
            {
              onMounted: () => {
                console.info('[handleOrderPlaced] 3DS Modal onMounted - setting placingOrder=false, keeping loader visible');
                placingOrder = false;
                // Keep loader visible during 3DS modal — it will be removed only
                // if there's an error, or stay visible during redirect to success.
                // Do NOT call removeOverlaySpinner here.
              },
              onDismiss: () => {
                console.info('[handleOrderPlaced] 3DS Modal onDismiss - shopper closed the modal');
                if (!subscriptionDone) {
                  subscriptionDone = true;
                  subscription.off();
                }
                clearPendingOrderData();
                // The order exists but its payment was never authorised: cancel it and
                // give the shopper their cart back, as for a declined payment.
                declineAndReturnToCheckout(orderData, 'Cancelled');
              },
            },
          );
          console.info('[handleOrderPlaced] mountNative3DSComponent completed');
          // If order/placed already fired while mountNative3DSComponent was awaiting
          // (e.g., silent fingerprint completed before mount resolved), subscriptionDone
          // will be true, but teardownRef.current was not yet set — tear down now.
          if (subscriptionDone && typeof teardownRef.current === 'function') {
            console.debug('[handleOrderPlaced] Teardown not yet called, calling now');
            teardownRef.current();
          }
        } catch (err) {
          console.error('[handleOrderPlaced] Error mounting 3DS component:', err);
          if (!subscriptionDone) {
            subscriptionDone = true;
            subscription.off();
          }
          throw err;
        }

        return;
      }
    }

    // Clear the tracked payment code after use (but NOT cartId - see)
    // NOTE: resetPlacingOrderState() now only clears payment code, not cartId
    lastPlacedOrderPaymentCode = null;

    // For success path: keep spinner visible during redirect to success page.
    // Do NOT remove loader — it stays up until page navigation completes.
    // This provides visual continuity from modal close through success page load.
    console.info('[handleOrderPlaced] SUCCESS PATH - rendering checkout success page');
    console.info('[handleOrderPlaced] LOADER STATUS - keeping spinner visible for success redirect', {
      loaderRefExists: !!loaderRef.current,
      placingOrder,
      loaderHTML: $loader?.innerHTML?.substring(0, 100),
    });
    placingOrder = false;
    // Keep loaderRef.current intact — page redirect will navigate away,
    // and the spinner provides visual feedback during the transition.
    // Do NOT call removeOverlaySpinner here.

    // LIFECYCLE MONITORING: Track loader visibility during success page render
    // and page navigation to identify when/why it disappears
    const loaderMonitorStartTime = Date.now();
    const loaderMonitorInterval = setInterval(() => {
      const elapsed = Date.now() - loaderMonitorStartTime;
      const loaderStyle = window.getComputedStyle($loader);
      const spinnerElement = $loader.querySelector('[class*="progress-spinner"]')
        || $loader.querySelector('[class*="ProgressSpinner"]')
        || $loader.firstChild;
      const spinnerStyle = spinnerElement ? window.getComputedStyle(spinnerElement) : null;

      console.debug(`[handleOrderPlaced] LOADER MONITOR +${elapsed}ms`, {
        loaderDisplay: loaderStyle.display,
        loaderVisibility: loaderStyle.visibility,
        loaderOpacity: loaderStyle.opacity,
        loaderChildren: $loader.children.length,
        spinnerFound: !!spinnerElement,
        spinnerDisplay: spinnerStyle?.display,
        spinnerOpacity: spinnerStyle?.opacity,
        spinnerHTML: spinnerElement?.innerHTML?.substring(0, 50),
      });

      if (elapsed > 5000) {
        clearInterval(loaderMonitorInterval);
        console.info('[handleOrderPlaced] LOADER MONITOR stopped after 5s');
      }
    }, 500);

    // Store interval ref to clear if needed
    loaderRef.monitorInterval = loaderMonitorInterval;

    // Clear address form data
    sessionStorage.removeItem(SHIPPING_ADDRESS_DATA_KEY);
    sessionStorage.removeItem(BILLING_ADDRESS_DATA_KEY);

    const url = buildOrderDetailsUrl(orderData);

    window.history.pushState({}, '', url);

    // CRITICAL: Before calling renderCheckoutSuccess, which will call container.replaceChildren(),
    // we MUST save and restore the loader so it doesn't get removed from the DOM.
    // The success page render clears all children of the block, including the loader.
    // However, on second order/placed event, the parent may have already been replaced.
    // Only save/restore if this is the first time through (loaderRef.current should exist).
    let savedLoader = null;
    let savedLoaderParent = null;
    let savedLoaderNextSibling = null;

    if (loaderRef.current && $loader.parentElement) {
      savedLoader = $loader.cloneNode(true);
      savedLoaderParent = $loader.parentElement;
      savedLoaderNextSibling = $loader.nextElementSibling;

      console.info('[handleOrderPlaced] SUCCESS PAGE RENDER START - saved loader before replaceChildren', {
        loaderParentClass: savedLoaderParent?.className,
        loaderNextSiblingClass: savedLoaderNextSibling?.className,
        savedLoaderHTML: savedLoader.innerHTML.substring(0, 50),
      });
    } else {
      console.info('[handleOrderPlaced] SUCCESS PAGE RENDER START - skipping save (loader not in DOM or no loaderRef)', {
        loaderRefExists: !!loaderRef.current,
        loaderInDOM: !!$loader.parentElement,
      });
    }

    await renderCheckoutSuccess(block, { orderData });

    console.info('[handleOrderPlaced] SUCCESS PAGE RENDER COMPLETE - cleaning up loader', {
      loaderExists: !!$loader,
      loaderParentStillExists: !!savedLoaderParent,
      currentBlockChildren: block.children.length,
      hasSavedLoader: !!savedLoader,
    });

    // Remove the loader from DOM after success page is rendered
    // The loader's job is done - it kept the user informed during async operations
    // Now we need to show the success page content without obstruction
    if ($loader && $loader.parentElement) {
      try {
        $loader.remove();
        console.info('[handleOrderPlaced] Loader removed from DOM to show success page');
      } catch (err) {
        console.error('[handleOrderPlaced] Error removing loader:', err.message);
      }
    }

    // Clear cartId AFTER order success page has been rendered,
    // since donation component initialization needs it
    setPlacedOrderCartId(null);
  }

  // Show a test mode warning banner for payment methods
  async function showPaymentMethodsTestModeWarning() {
    try {
      // Dynamically import Adyen configuration
      const { getAdyenConfiguration } = await import(
        '../adyen-payment/index.js'
      );
      const config = await getAdyenConfiguration();

      if (config?.environment?.toLowerCase() === 'test') {
        // Find the payment methods content container
        const paymentMethodsContent = $paymentMethods.querySelector(
          '.checkout-payment-methods__content',
        );

        if (paymentMethodsContent) {
          // Check if a warning already exists
          const existingWarning = paymentMethodsContent.querySelector(
            '.checkout-payment-methods-test-warning',
          );
          if (existingWarning) return;

          // Create a warning banner
          const warningBanner = document.createElement('div');
          warningBanner.className = 'checkout-payment-methods-test-warning';
          warningBanner.innerHTML = `
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M12 2L2 20h20L12 2z" fill="#ffc107"/>
              <path d="M11 10h2v5h-2v-5zm0 6h2v2h-2v-2z" fill="#000"/>
            </svg>
            <span><strong>TEST MODE</strong> - Payments are in test mode</span>
          `;

          // Insert at the beginning of payment methods content
          paymentMethodsContent.insertBefore(
            warningBanner,
            paymentMethodsContent.firstChild,
          );
        }
      }
    } catch (error) {
      console.debug('Failed to check Adyen test mode:', error);
    }
  }

  // Set up an observer to watch for payment methods content being rendered
  function setupPaymentMethodsTestModeWatcher() {
    const observer = new MutationObserver(() => {
      const paymentMethodsContent = $paymentMethods.querySelector(
        '.checkout-payment-methods__content',
      );
      if (paymentMethodsContent) {
        showPaymentMethodsTestModeWarning();
      }
    });

    observer.observe($paymentMethods, {
      childList: true,
      subtree: true,
    });

    // Also, check immediately in case it's already rendered
    showPaymentMethodsTestModeWarning();
  }

  setupPaymentMethodsTestModeWatcher();

  // If a 3DS2 payment failure caused a redirect back to this page, the error
  // message was saved to sessionStorage before the redirect. Display it now
  // so it survives Preact re-renders of the payment-methods dropin.
  //
  // Strategy: inject the banner directly into $paymentMethods as a sibling
  // *before* the Preact-managed content.  Preact only reconciles the nodes it
  // created (tracked by its internal fiber tree); later re-renders
  //  leave foreign nodes prepended to the container untouched.  This avoids
  // the previous approach of waiting for .checkout-payment-methods__content
  // and inserting inside it, which was unreliable because every
  // checkout/updated re-render wiped the manually injected banner.
  (function showPersistedPaymentError() {
    let errorMessage;
    try {
      errorMessage = sessionStorage.getItem(STORAGE_KEYS.PAYMENT_ERROR);
    } catch {
      /* ignore */
    }
    if (!errorMessage) return;

    try {
      sessionStorage.removeItem(STORAGE_KEYS.PAYMENT_ERROR);
    } catch {
      /* ignore */
    }

    // Build the banner the same way showError() does, but insert it as the
    // first child of $paymentMethods instead of inside the Preact subtree.
    const errorBanner = document.createElement('div');
    errorBanner.className = 'checkout-payment-methods-error';
    errorBanner.id = 'adyen-persisted-payment-error';
    errorBanner.setAttribute('role', 'alert');
    errorBanner.innerHTML = `
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="12" cy="12" r="10" fill="#dc3545"/>
        <path d="M12 7v6M12 17h.01" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <span>${errorMessage}</span>
    `;
    $paymentMethods.insertBefore(errorBanner, $paymentMethods.firstChild);
  }());

  // After a payment failure redirect, restore the guest email and name fields
  // so the customer does not have to re-type them.
  (function restoreGuestFields() {
    let guestEmail;
    let guestFirstname;
    let guestLastname;
    try {
      guestEmail = sessionStorage.getItem(STORAGE_KEYS.GUEST_EMAIL);
      guestFirstname = sessionStorage.getItem(STORAGE_KEYS.GUEST_FIRSTNAME);
      guestLastname = sessionStorage.getItem(STORAGE_KEYS.GUEST_LASTNAME);
    } catch {
      /* ignore */
    }
    if (!guestEmail && !guestFirstname && !guestLastname) return;

    // Remove from sessionStorage immediately — single-use.
    try {
      if (guestEmail) sessionStorage.removeItem(STORAGE_KEYS.GUEST_EMAIL);
      if (guestFirstname) sessionStorage.removeItem(STORAGE_KEYS.GUEST_FIRSTNAME);
      if (guestLastname) sessionStorage.removeItem(STORAGE_KEYS.GUEST_LASTNAME);
    } catch {
      /* ignore */
    }

    // Store the email for handleCheckoutUpdated to set on the Magento cart once
    // checkout/initialized fires and the dropin has a valid cartId.  We cannot
    // call setGuestEmailOnCart here because the dropin has not yet initialized
    // the new cart (m.cartId is empty / stale), so the mutation would fail or
    // operate on the wrong cart.
    if (guestEmail) {
      pendingGuestEmailRestore = guestEmail;
    }

    // Do an initial DOM fill in case the LoginForm input is already rendered.
    // If not, observe for it.  This gives immediate visual feedback before the
    // async setGuestEmailOnCart path takes over.
    function tryFill() {
      const emailInput = $login.querySelector('input[name="customer-email"]');
      if (!emailInput) return false;
      if (guestEmail) fillGuestEmailInput($login, guestEmail);
      return true;
    }

    // The LoginForm dropin may have already rendered by the time this runs
    // (because renderLoginForm is awaited above in Promise.all). Check first;
    // if the input is not yet present, observe for it.
    if (tryFill()) return;

    const observer = new MutationObserver(() => {
      if (tryFill()) observer.disconnect();
    });

    observer.observe($login, { childList: true, subtree: true });

    // Disconnect after 10 s to avoid memory leaks if the form never appears.
    setTimeout(() => observer.disconnect(), 10000);
  }());

  // Show the overlay spinner while cart recovery is in flight after a 3DS2
  // payment failure. The spinner stays up until the page navigates to /checkout.
  setRecoveryStartCallback(() => displayOverlaySpinner(loaderRef, $loader));

  events.on('authenticated', handleAuthenticated);
  events.on('checkout/initialized', handleCheckoutUpdated, { eager: true });
  events.on('checkout/updated', handleCheckoutUpdated);
  events.on('checkout/values', handleCheckoutValues);

  console.info('[commerce-checkout] Registering order/placed event listener for handleOrderPlaced');
  events.on('order/placed', (payload) => {
    console.info('[commerce-checkout] order/placed event fired:', {
      timestamp: new Date().toISOString(),
      hasPayload: !!payload,
    });
    handleOrderPlaced(payload);
  });

  // Clear stale payment results when a new cart is initialized.
  // This prevents preOrderPspReference from a previous checkout from being
  // reused in a new checkout session (guest checkout vulnerability).
  // The payment result should only be valid for the checkout session that created it.
  // Only clear if the cart ID has actually changed (new checkout session).
  events.on('cart/initialized', (newCartData) => {
    // Only clear payment result if this is a different cart (new checkout)
    if (newCartData?.id && newCartData.id !== getPlacedOrderCartId()) {
      clearPaymentResult();
      console.debug('[Commerce Checkout] Cleared stale payment result for new cart', {
        previousCartId: getPlacedOrderCartId(),
        newCartId: newCartData?.id,
      });
    }
    if (!isPaymentErrorRecovery) {
      redirectToCartIfEmpty(newCartData);
    }
  }, { eager: true });
  events.on('cart/data', (newCartData) => {
    if (!isPaymentErrorRecovery) {
      redirectToCartIfEmpty(newCartData);
    }
  });
}

// Export getter for the placed order cart so other components can access it
// Cart ID is needed by order success page for donation component
// initialization. It's cleared only after success page rendering is complete.
export function getLastPlacedOrderCartId() {
  const cartId = getPlacedOrderCartId();
  if (!cartId) {
    console.debug('[Commerce Checkout] getLastPlacedOrderCartId: no cart ID available for donation component');
  }
  return cartId;
}
