import type { Localized, Messages } from '../types';

const tiers: Localized<Messages['tiers']> = {
  label: {
    NONE: '一般顧客',
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: '熟客',
  },
  badge: {
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: '熟客',
  },
  discount: '{tier} 折扣 −{amount}',
  discountLabel: '{tier} 折扣',
  discountValue: '−{amount}',
  booking: {
    priceAfter: '你的價錢',
    noDeposit: '毋須訂金。你是本店熟客，現在毋須付款：費用於店內支付。髮廊會確認你的預約請求。',
    nhsIsLower: '你的 {tier} 折扣不會與 NHS 或學生價同時使用，收費以較低者為準：此處為 NHS 或學生價。',
    standardIsLower: '你的 {tier} 折扣不會與 NHS 或學生價同時使用，收費以較低者為準：此處為標準價減去你的 {tier} 折扣。',
  },
  users: {
    title: '顧客',
    intro: '所有顧客帳戶：Google、電郵註冊，以及職員輸入的 walk-in 顧客。已刪除資料的帳戶不會列出。只有管理員可以設定等級，顧客自己永遠不能更改。新等級只適用於之後的新預約。',
    filterLabel: '顯示',
    filters: { ALL: '全部', GOOGLE: 'Google', EMAIL: '電郵', WALK_IN: 'Walk-in', VIP1: 'VIP 1', VIP2: 'VIP 2', CLOSE: '熟客' },
    kinds: { GOOGLE: 'Google', EMAIL: '電郵', WALK_IN: 'Walk-in' },
    searchLabel: '搜尋顧客',
    searchPlaceholder: '姓名、電郵或電話',
    search: '搜尋',
    empty: '沒有符合的顧客。',
    noEmail: '沒有電郵',
    columns: { name: '姓名', contact: '聯絡', kind: '帳戶', tier: '等級', action: '操作' },
  },
  select: {
    label: '{name} 的等級',
    saving: '儲存中…',
    saved: '已儲存',
  },
  errors: {
    UNAUTHORIZED: '只有管理員可以更改等級。',
    INVALID: '無法儲存這個等級。請重新整理頁面再試。',
    NOT_FOUND: '這位顧客已不存在。',
    NOT_CUSTOMER: '等級只適用於顧客，不適用於管理員。',
    ERASED: '這位顧客的資料已刪除，所以沒有等級。',
    STALE: '剛剛有其他人更改了這個等級。請重新整理頁面再試。',
    FAILED: '無法儲存等級，請再試一次。',
  },
  terms: {
    title: '顧客等級',
    set: '本店可給予顧客一個等級：VIP 1、VIP 2 或熟客。等級只由本店設定或更改；你不能申請或自行更改，本店亦可隨時更改或取消。等級屬於你的帳戶，不能轉讓或出售。',
    vip: 'VIP 1 可享服務標價九折，VIP 2 可享八折。折扣於預約時計算，並在你確認前顯示；任何訂金均按折扣後的價錢計算。等級更改只適用於新預約，不影響已作出的預約。',
    close: '熟客於網上預約時毋須繳付訂金（不收預約費）。所有服務，包括諮詢及皮膚測試，均按正常價錢收費，於店內支付。每個預約請求仍由本店確認。',
    noCombine: '等級折扣不會與 NHS 或學生價同時使用。如你選擇 NHS 或學生價選項，收費以較低者為準：NHS 或學生價，或標準價減去你的等級折扣。等級折扣不可兌換現金。',
  },
  privacy: {
    use: '<b>用於套用你的顧客等級：</b>如本店給予你等級，我們會記錄該等級、設定時間及設定的職員，以及每個預約的折扣。依據：合約（等級決定你所預約服務的價錢）。',
  },
};

export default tiers;
