# Adyen Wero Block

Renders the Adyen Wero Web Component inside the EDS checkout using the Adyen `Redirect` component with `type: 'wero'`. Integrates with the shared `adyen-payment` singleton.

## How it works

1. Awaits the shared `getAdyenCheckout()` singleton from `../adyen-payment/index.js`.
2. Instantiates `window.AdyenWeb.Redirect` with `type: 'wero'`.
3. Mounts the component into an `.adyen-wero-container` div.
4. Calls `setActiveComponent(component)` so the checkout block can validate and submit the payment.

When the shopper confirms, the Adyen SDK redirects the browser to the Wero payment page. On mobile the shopper picks their Wero wallet (the Wero app or their bank's app); on desktop they scan a QR code with it. After the shopper authenticates, the browser is redirected back to the configured `returnUrl`. The `adyen-payment-redirection` block on the return page handles the result.

Adyen captures Wero payments automatically after authorisation, so the method is registered with `capture_on_auth` and the order is invoiced when the `AUTHORISATION` webhook arrives.

## Block structure

```
blocks/adyen-payment-wero/
├── adyen-payment-wero.js   # Block entry point
├── wero.svg                # Checkout logo
└── README.md
```

## Configuration

No block-level `data-*` attributes are read. All configuration (country, amount, return URL) is managed by the shared `adyen-payment` module.

## Wero availability

Wero is available for shoppers in Belgium, Germany, France and the Netherlands (`countryCode: 'BE'`, `'DE'`, `'FR'` or `'NL'`) paying in EUR. It must be activated on the Adyen merchant account by the Adyen account manager. The payment method will not appear in the checkout if the backend does not return `wero` in the `payments-methods` response for the shopper's country.

Wero is a separate payment method from iDEAL | Wero (`ideal`). Both can be offered side by side in the Netherlands.

## Error handling

| Situation | Message |
|---|---|
| `getAdyenCheckout()` rejects | `Failed to load payment form. Please refresh the page.` |
| `onPaymentFailed` callback | `Payment failed. Please try again.` |
| Component `onError` | `<error.message>` or `An error occurred.` |

## References

- [Adyen Wero Web Component](https://docs.adyen.com/payment-methods/wero/web-component)
- Shared module: `blocks/adyen-payment/index.js`
- Redirection block: `blocks/adyen-payment-redirection/`
