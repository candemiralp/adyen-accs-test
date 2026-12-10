/**
 * Tests that an action rendered for a placed order is finished for that order. Every payment
 * places its order first, so a redirect return, a Klarna widget or a QR code must complete the
 * existing order rather than place a new one.
 */

import { events } from '@dropins/tools/event-bus.js';
import { getAdyenCheckout, setPendingOrderData, saveInstanceSnapshot } from '../../adyen-payment/index.js';
import decorate, { renderAction } from '../adyen-payment-additional-action.js';

jest.mock('@dropins/tools/event-bus.js', () => ({ events: { on: jest.fn() } }));

jest.mock('../../adyen-payment/index.js', () => ({
  getAdyenCheckout: jest.fn(),
  setPendingOrderData: jest.fn(),
  saveInstanceSnapshot: jest.fn(),
}));

const ORDER = { number: '000001234', email: 'shopper@example.com', token: 'order-token' };

let mount;

beforeEach(() => {
  jest.clearAllMocks();
  mount = jest.fn();
  getAdyenCheckout.mockResolvedValue({ createFromAction: jest.fn(() => ({ mount })) });
});

describe('renderAction', () => {
  it.each(['redirect', 'sdk', 'qrCode', 'await', 'voucher'])(
    'records the placed order before mounting a %s action',
    async (type) => {
      const container = document.createElement('div');

      await renderAction(container, { type }, ORDER);

      expect(setPendingOrderData).toHaveBeenCalledWith(ORDER);
      expect(setPendingOrderData.mock.invocationCallOrder[0])
        .toBeLessThan(mount.mock.invocationCallOrder[0]);
      expect(mount).toHaveBeenCalledWith(container);
    },
  );

  it('saves the checkout instance only before leaving the page for a redirect', async () => {
    await renderAction(document.createElement('div'), { type: 'redirect' }, ORDER);
    await renderAction(document.createElement('div'), { type: 'sdk' }, ORDER);

    expect(saveInstanceSnapshot).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite the pending order when no order is given', async () => {
    await renderAction(document.createElement('div'), { type: 'qrCode' });

    expect(setPendingOrderData).not.toHaveBeenCalled();
    expect(mount).toHaveBeenCalled();
  });

  it('renders nothing for a missing action', async () => {
    await renderAction(document.createElement('div'), undefined, ORDER);

    expect(setPendingOrderData).not.toHaveBeenCalled();
    expect(getAdyenCheckout).not.toHaveBeenCalled();
  });
});

describe('decorate', () => {
  async function emitOrderData(orderData) {
    const block = document.createElement('div');
    await decorate(block);
    const [eventName, handler] = events.on.mock.calls[0];
    expect(eventName).toBe('order/data');
    await handler(orderData);
    return block;
  }

  it.each([
    ['a JSON string', JSON.stringify({ action: { type: 'qrCode' } })],
    ['an object', { action: { type: 'sdk' } }],
  ])('records the order whose payment carries a non-redirect action as %s', async (_label, additionalAction) => {
    const orderData = {
      ...ORDER,
      payments: [{ additional_informations: { additional_action: additionalAction } }],
    };

    await emitOrderData(orderData);

    expect(setPendingOrderData).toHaveBeenCalledWith(orderData);
  });

  it('leaves an order without an action alone', async () => {
    await emitOrderData({ ...ORDER, payments: [{ additional_informations: {} }] });

    expect(setPendingOrderData).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
  });
});
