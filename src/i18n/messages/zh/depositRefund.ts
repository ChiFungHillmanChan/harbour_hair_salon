import type { Localized, Messages } from '../types';

const depositRefund: Localized<Messages['depositRefund']> = {
  button: '退還訂金',
  timing: '客人一般會在 2–3 個工作天內看到退款；視乎銀行，最長可能需要 7–10 個工作天。',
  timingCustomer: '你一般會在 2–3 個工作天內收到退款；視乎銀行，最長可能需要 7–10 個工作天。',
  panel: {
    help: '退還全部或部分訂金，預約不會取消（例如收錯訂金）。最多可退 {amount}。',
    helpCancelled: '退還這個預約取消時保留的全部或部分訂金（例如遲取消或缺席後作為通融）。預約仍然取消。最多可退 {amount}。',
    amount: '退款金額（£）',
    note: '原因（只供職員參考，不會寄給客人）',
    notePlaceholder: '例如：收錯訂金',
    notify: '電郵通知客人訂金已退還',
    confirm: '確定退還 {customer} {amount} 訂金？預約不會取消。',
    confirmCancelled: '確定退還 {customer} {amount} 訂金？預約仍然取消。',
    submit: '退還 {amount}',
    sending: '正在退款…',
    back: '返回',
  },
  result: {
    refunded: '已退還 {amount}。預約維持不變。',
    emailed: '已電郵通知客人。',
    notEmailed: '沒有電郵通知客人。',
    unconfirmed: '{amount} 退款已提交至 Square，但 Square 尚未確認。系統會以同一冪等鍵自動重試，絕不會重複退款；請幾分鐘後按「重新檢查付款」。尚未電郵通知客人。',
    failed: 'Square 拒絕了這筆 {amount} 退款，因此沒有退款。請查看 Square Dashboard，或以其他方式退款給客人。',
    amountInvalid: '請輸入金額（英鎊），最少 £0.01。',
    noteRequired: '請填寫退款原因（最多 {max} 個字）。',
    tooMuch: '最多只可再退 {amount}。',
    nothingLeft: '此訂金已全數退還。',
    changed: '開啟對話框期間此訂金有變（可能剛剛已退款）。預約表已重新整理，請先查看再試。',
    notTaken: '此預約沒有已收取的訂金可以退還。',
    unavailable: '本網站已停用 Square 付款，或此訂金是以另一組 Square 憑證收取，因此不能在本網站退款。請在 Square Dashboard 退款。',
    notFound: '此預約已不存在。請關閉對話框並重新整理預約表。',
    error: '未能開始退款。沒有任何退款，請再試一次。',
  },
  email: {
    subject: '你的 {amount} 訂金已退還 — Harbour Hair Salon',
    preview: '我們已將 {amount} 退回你付款時使用的信用卡。',
    eyebrow: '訂金已退還',
    title: '你的訂金已退還',
    intro: '我們已將你的訂金 {amount} 退回你付款時使用的信用卡。',
    refundedLabel: '已退還',
    footnote: '這筆退款不會影響你的預約。',
    cta: '查看我的預約',
  },
};

export default depositRefund;
