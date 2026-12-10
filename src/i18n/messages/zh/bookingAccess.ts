import type { Localized, Messages } from '../types';

const bookingAccess: Localized<Messages['bookingAccess']> = {
  signInToConfirm: '請登入以確認你的預約',
  continueBooking: '繼續你的預約',
  panel: {
    intro: '你揀選的項目已經保留。請登入或建立帳戶以送出預約請求，完成後會直接返回這裡。',
    or: '或',
    useEmail: '以電郵登入',
    createAccount: '建立帳戶',
    haveAccount: '我已有帳戶',
    signIn: '登入並繼續',
    signingIn: '正在登入…',
    create: '建立帳戶並繼續',
    creating: '正在建立帳戶…',
    name: '姓名',
    phone: '電話號碼',
    phoneHelp: '髮廊會以此號碼致電或發短訊聯絡你有關預約的事宜。',
    passwordHelp: '最少 8 個字元。',
    forgotPassword: '忘記密碼？',
    privacy: '我們會使用你的資料處理你的預約。詳情請參閱<link>私隱聲明</link>。',
  },
  code: {
    title: '確認你的電郵地址',
    body: '我們已將 6 位數字確認碼寄到 {email}。請在此輸入，以送出你的預約請求。',
    linkToo: '你亦可以按該電郵內的按鈕，它會帶你返回這個預約。',
    label: '確認碼',
    submit: '確認並繼續',
    checking: '正在核對…',
    resend: '寄一個新的確認碼給我',
    sending: '正在寄出…',
    sent: '我們已將新的確認碼寄到 {email}，10 分鐘內有效。',
    FORMAT: '請輸入電郵內的 6 位數字。',
    WRONG: { other: '確認碼不正確。你還可以再試 {count} 次。' },
    TOO_MANY_ATTEMPTS: '錯誤次數太多，請索取新的確認碼。',
    EXPIRED: '此確認碼已失效或已被新的取代，請索取新的確認碼。',
    SEND_RATE_LIMITED: '索取確認碼的次數太多，請一小時後再試。',
    TRY_RATE_LIMITED: '嘗試次數太多，請 15 分鐘後再試。',
    SEND_FAILED: '暫時未能寄出電郵，請稍後再試，或致電髮廊預約。',
    CHECK_FAILED: '暫時未能核對確認碼，請稍後再試。',
  },
  nearest: {
    title: '最接近的空檔時間',
    choose: '選擇 {date} {time}',
  },
  home: {
    intro: '一分鐘網上預約，或致電、以 WhatsApp 聯絡我們。',
    bookOnline: '網上預約',
    whatsApp: 'WhatsApp 我們',
    whatsAppMessage: '我想預約',
  },
};

export default bookingAccess;
