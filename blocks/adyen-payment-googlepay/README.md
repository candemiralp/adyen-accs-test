# Adyen Google Pay Block

Renders the Adyen Google Pay Web Component inside the EDS checkout. Integrates with the shared `adyen-payment` singleton. When the shopper confirms in the Google Pay sheet, the shared submit handler places the Commerce order with the Google Pay token; the order-placement webhook (`process-order-payment`) authorises the payment.

## How it works

1. Awaits the shared `getAdyenCheckout()` singleton from `../adyen-payment/index.js`.
2. Instantiates `window.AdyenWeb.GooglePay` with `showPayButton: true` (Google Pay renders its own branded button).
3. Defines no component-level `onSubmit`: the SDK uses the checkout instance's `createDefaultOnSubmit`, which saves the Google Pay state with `setPaymentMethod`, calls `placeOrder`, reads the recorded result from `order-result` and resolves the sheet with that `resultCode` (a failed result fails the sheet). The `order/placed` event that `placeOrder` emits then makes the checkout block show the success page, mount a 3DS2 challenge, or recover the cart, using that same result.
4. Calls `setActiveComponent(paymentMethod)` so the checkout block can orchestrate the flow.

## Block structure

```
blocks/adyen-payment-googlepay/
├── adyen-payment-googlepay.js   # Block entry point
└── README.md
```

## Submission flow

The Google Pay sheet only collects the shopper's payment token; the payment is authorised by the backend after the order exists. The flow is:

```
Shopper clicks Google Pay button
  └─ Google Pay sheet opens (handled by Adyen SDK)
       └─ Shopper authenticates in sheet
            └─ onSubmit (createDefaultOnSubmit) fires with the Google Pay token
                 └─ setPaymentMethod (state) → placeOrder
                      └─ process-order-payment authorises with Adyen
                           └─ order-result → sheet resolved with the resultCode
                                └─ order/placed → success page / 3DS2 / cart recovery
```

The `checkout__place-order` button is hidden by the shared module for `adyen_googlepay` (the Google Pay button acts as the submit trigger).

## Configuration

No block-level `data-*` attributes are read. All configuration is managed by the shared `adyen-payment` module.

## Error handling

| Situation | Message |
|---|---|
| `getAdyenCheckout()` rejects | `Failed to load payment form. Please refresh the page.` |
| `onPaymentFailed` callback | `Payment failed. Please try again.` |
| Component `onError` | `<error.message>` or `An error occurred.` |

## Testing

Google Pay has a dedicated spec: `cypress/src/tests/e2eTests/verifyAdyenGooglePay.spec.js` (7 suites).

| Suite | What it covers |
|---|---|
| Google Pay – container structure | Block mounts `#adyen-googlepay-container` with `showPayButton: true` |
| Google Pay – no error on successful initialization | No error UI rendered on clean init |
| Google Pay – error state when Adyen config request fails | Error message shown when `public-configuration` request fails |
| Google Pay – error state when payment-methods request fails | Error message shown when `payments-methods` request fails |
| Google Pay – onSubmit resolves with Backend result code | `onSubmit` calls `triggerPlaceOrder()` and resolves `{ resultCode: 'Backend' }` |
| Google Pay – shared module hides the place-order button | `checkout__place-order--hidden` applied when `adyen_googlepay` is active |
| Google Pay – block present on checkout page | Block element exists in the DOM on the checkout page |

## References

- [Adyen Google Pay Web Component](https://docs.adyen.com/payment-methods/google-pay/web-component)
- Shared module: `blocks/adyen-payment/index.js`
