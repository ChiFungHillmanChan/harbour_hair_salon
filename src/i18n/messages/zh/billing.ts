import type { Localized, Messages } from '../types';

const billing: Localized<Messages['billing']> = {
  total: '總額',
  paid: '已付',
  leftToPay: '尚欠',
  overpaid: '多付了 {amount}',
  unknown: '價格未知',
  method: {
    CASH: '現金',
    CARD_TERMINAL: '刷卡（店內卡機）',
    BANK_TRANSFER: '銀行轉帳',
    OTHER: '其他',
  },
};

export default billing;
