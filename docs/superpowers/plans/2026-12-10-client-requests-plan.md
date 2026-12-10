# 客人 7 項新要求：分析同工作計劃（2026-12-10）

> 純計劃，未改任何 code。分支：`docs/client-requests-2026-12-plan`（由 `main` e452ce1 開）。
> 數據來源：`prisma/vercel/schema.prisma`、`docs/agents/*`、`CLAUDE.md`、11 月網站報告（`client-documents/harbourhair/harbourhair-website-report-2026-11.html`）。

## 決定紀錄（2026-12-10，Hillman 轉達客人）

| # | 決定 |
|---|---|
| 1 | VIP 要做。**所有客人都可以有等級**，唔限 Google 帳戶（email 註冊、職員入單嘅 walk-in 客都包）。 |
| 2 | 照計劃做；Q2.x 跟建議。 |
| 3 | 照計劃做。**加長時間撞到下一個客：只警告 admin，唔通知客人。** |
| 4 | 照計劃做（R2 EU、Q4.x 跟建議）。 |
| 5 | 登入 / 註冊要簡單；**登入之後返去原來嗰頁、原來嗰步，唔使重新揀**。客人問：要唔要幫空檔時段加時限？（分析見 §5 A0、A0b） |
| 6 | OK，跟建議。 |
| 7 | **暫時唔轉 stack**。分析保留喺 §7，作日後參考。 |

**第二輪答覆（2026-12-10）：**

| Q | 答覆 |
|---|---|
| 1.1 | VIP **唔同** NHS / 學生價疊加（揀其中一個較平嗰個）。 |
| 1.2 | 熟客：暫時**只係免付款**（冇訂金、冇諮詢費），treatment 冇自動折扣。要平啲就由 admin 用 #3 改價。 |
| 1.3 | 熟客落單**一定要職員批**。 |
| 1.5 | 職員喺 Admin 入單，**自動計 VIP 折扣**（可以用 #3 手動改）。 |
| 3.1 | 所有 admin 都改得價。 |
| 3.2 | 客人喺「我的預約」**睇到**加咗嘅項目同新總價。 |
| 5.1 | **拎走**主頁 Fresha / Treatwell 掣。 |
| 5.2 | 網站價錢**直接定平過**平台，由 admin 改價。要確保 admin 改價 → 公開頁 → 預約 → Square 訂金全程正確（見 §5 A1）。 |
| 5.3 | 未決定（已解釋，等答覆）。 |
| 5.4 | 唔做（leave it）。 |
| 5.5 | **24 小時**，職員未接受就自動失效，**放返 / 退返訂金**（見 §5 A0b）。已查：而家**冇**呢個期限（見下）。 |
| 6.1 | 數字格放「今日」頁同 Users 頁。 |

## 0. 先講結論

| # | 要求 | 難度 | 估計工時 | 需要 DB migration | 建議次序 |
|---|---|---|---|---|---|
| 3 | Admin 改價錢 / 加項目 | 中高 | 3–4 日 | 要（`AppointmentItem`） | **1**（2、6 都靠佢） |
| 2 | 今日客人、已付、仲差幾多 | 中 | 2–3 日 | 要（`AppointmentPayment`） | 2 |
| 6 | 頂部數字格：註冊人數、總收入 | 低 | 0.5 日 | 唔使 | 3（同 2 一齊做） |
| 1 | VIP 1 / VIP 2 / 熟客 | 中高 | 3–4 日 | 要（`User.customerTier`） | 4 |
| 4 | 客人紀錄 + 相 / 片 | 中高 | 4–5 日 | 要（`TreatmentRecord`、`TreatmentMedia`） | 5 |
| 5 | SEO / 由 Fresha、Treatwell、WhatsApp 拉客 | 持續 | code 4–5 日（含登入續接 + 請求時限）+ 每月營運 | 唔使 | 同時進行 |
| 7 | 轉 Cloudflare / AWS | 高 | spike 2 日 + 搬 6–8 日 | 唔使（DB 唔搬） | **暫緩（2026-12-10 決定）**，只作紀錄 |

唔計 #7，總共大約 **16–22 個開發日**（未計 #5 每月內容工作）。每項都要做中英文 UI（`completeness.test.ts`），三套 `prisma/*/schema.prisma` 都要加 migration，preview DB 要手動 migrate。

---

## 1. VIP 等級（VIP 1 −10%、VIP 2 −20%、熟客免訂金免諮詢費）

### 現況
- `User.role` 只有 `USER` / `ADMIN`，冇等級欄位。
- Admin → Users（`src/app/[locale]/admin/users/page.tsx`）就係你講嘅「Google login 頁」：佢只列 **有 Google 帳戶嘅客人**，用 email 註冊嘅客人唔喺度。
- 價錢由 `services/pricing/quote.ts` 計，**而家所有折扣都鎖住**（`DISCOUNTS_PAUSED = true`），而 `/offers`、`/booking-terms` 寫明「唔可以同 NHS / 學生價或其他優惠一齊用」。
- 訂金：`services/deposit-quote.ts`，按價錢 50%，Square 卡 hold。
- 諮詢費：`isConsultation` / `isPatchTest` 服務本身有價錢，之後 6 個月內可以當 credit 扣返（`consultation-credit.ts`）。

### 做法
1. **Schema**：`User.customerTier String @default("NONE")`，值 `NONE | VIP1 | VIP2 | CLOSE`（跟 repo 慣例用 string，唔用 enum）。另加 `customerTierSetAt`、`customerTierSetById`。
2. **邊個可以改**：只有 admin，喺 Admin → Users 每行加一個下拉選單。**（已決定）所有客人都適用**：Users 頁要改成列晒全部客人（Google、email 註冊、walk-in），加篩選「全部 / Google / Email / Walk-in / 有 VIP」；#4 客人檔案頁同 Admin 預約對話框都可以睇到同改等級。已刪除（erased）嘅帳戶唔顯示。Server action `setCustomerTier` 要 `requireAdmin` + audit（`USER.TIER_CHANGED`，記舊值新值）。客人自己永遠改唔到。
3. **價錢**：`buildQuote` 加 `tierDiscount`：
   - VIP1：標準價 −10%；VIP2：標準價 −20%。
   - 落單一刻將等級同折扣 **snapshot** 落 `Appointment`（`tierAtBooking`、`tierDiscountPence`），之後改等級唔會改舊單。`priceAtBooking` 保持原價，唔改（現有規則）。
   - 折扣永遠由 server 喺 DB 讀等級計，唔信瀏覽器。
   - 「由 £X 起」（要諮詢先定價）嘅服務：折扣喺職員定最終價時先計（同 #3 一齊）。
4. **熟客（CLOSE）**：
   - 訂金 = 0：唔經 Square，唔建 `PaymentAttempt`，直接建預約請求。
   - 諮詢 / 皮膚測試：價錢當 £0。
   - 48 小時取消規則對佢冇意義（冇訂金），但 late-arrival 自動取消照用。
   - **（已決定）**treatment 本身冇自動折扣，要平啲就由 admin 用 #3 改價。熟客落單一樣要職員批，一樣受 24 小時回覆期限限制。
5. **顯示**：預約流程、確認 email、提醒 email、我的預約、Admin 時間表都顯示「VIP 1 −£X」；Admin 時間表加等級小標籤，職員一眼見到。
6. **條款**：`/booking-terms`、私隱聲明要加一段（等級由髮廊決定、點樣用、唔可以轉讓）。

### 要客人決定（未答之前唔好開工）
- Q1.1 VIP 可唔可以同 NHS / 學生價疊加？**建議：唔疊加，取較平嗰個。**
- Q1.2 熟客做 treatment 本身有冇折？定只係免訂金 + 免諮詢費？（「in all price」唔清楚）
- Q1.3 熟客「just book」係咪即刻確認、唔使職員批？**建議：仍然要職員批**，因為 Fresha / Treatwell 撞時間要人睇。
- ~~Q1.4 VIP 只限 Google 帳戶？~~ **已答：全部客人都得（2026-12-10）。**
- Q1.5 職員喺 Admin 入單時，VIP 折扣自動計？**建議：自動計，職員可以喺 #3 再改。**

### 測試
`quote.test.ts`（每個等級 × NHS × 要諮詢服務）、`deposit-quote.test.ts`（CLOSE = 0）、`booking-deposit.test.ts`（CLOSE 唔叫 Square）、權限測試（非 admin 改唔到）。

---

## 2. Admin「今日客人」頁：客人、已付、仲差幾多

### 現況
- Admin 首頁係時間表（`admin/page.tsx`），有到達名單（`LateArrivalPanel`），但 **冇「收咗幾多錢」概念**。
- 網站只知道 Square 網上訂金（`PaymentAttempt` CAPTURED − `PaymentRefund`）。舖頭現場收嘅現金 / 卡機錢，系統完全唔知（Square webhook 收到卡機交易會直接忽略）。

### 做法
1. **新表 `AppointmentPayment`**：`appointmentId`、`amountPence`、`method`（`CASH | CARD_TERMINAL | BANK_TRANSFER | OTHER`）、`takenById`、`note`、`createdAt`、`voidedAt`（錯咗唔刪，作廢）。
2. **新頁 Admin →「今日」**（`/admin/today`，可以揀其他日子）：每行一個客人：
   | 時間 | 客人（VIP 標籤） | 髮型師 | 項目（#3） | 總價 | VIP 折扣 | 諮詢 credit | 網上訂金 | 現場已收 | **仲差** | 狀態 |
   - **仲差 = 項目總和 − VIP 折扣 − 諮詢 credit − 已收訂金（扣退款）− 現場已收**，全部 server 計。
   - 每行「收錢」按鈕：輸入金額 + 方式（預設填「仲差」金額）。收齊自動提示「標記完成」。
   - 頁底合計：今日預計收入、已收、未收；按方式分（現金 / 卡）。
   - Fresha / Treatwell 嘅預約（只有 busy 時段、冇價錢）顯示成灰色「其他平台」行，職員可以手動補價錢（可選，見 Q2.2）。
3. **權限**：`requireAdmin`；每次收錢 / 作廢都 audit。
4. **Neon 用量**：只係 admin 開頁先讀，一次查詢，冇新 cron，唔影響免費額度。

### 要客人決定
- Q2.1 收錢係咪任何 admin 都可以入？要唔要日結（鎖定當日數）？
- Q2.2 Fresha / Treatwell 嘅客人要唔要喺呢頁記錢？（記嘅話 #6 總收入先完整）
- Q2.3 第二階段：用 Square 卡機嘅交易自動配對預約？（技術上做到，但要客人每次喺卡機揀返預約，複雜，**建議先做手動版**）

---

## 3. Admin 預約可以改價錢、加項目

### 現況
- 一張預約只有 **一個** `serviceId`，價錢係 `priceAtBooking` + `quoteJson`，設計上「永遠唔改」。
- `AppointmentDialog.tsx` 只可以換服務；換服務會用新服務嘅標價，唔可以自己打價錢，亦唔可以加第二樣嘢。

### 做法
1. **新表 `AppointmentItem`**（帳單明細）：`appointmentId`、`kind`（`BOOKED | ADDED | CUSTOM | ADJUSTMENT`）、`serviceId?`（自訂項目可以冇）、`label`（名 snapshot，中英）、`pricePence`、`durationMin`、`addedById`、`reason?`、`createdAt`、`removedAt?`。
2. **舊資料**：migration 為每張現有預約建一行 `BOOKED`，價錢 = `priceAtBooking`。`Appointment.serviceId` 保留做「主服務」（日曆顏色、Treatwell、提醒 email 照用），咁改動範圍最細。
3. **Admin 對話框加「項目」區**：
   - 「＋ 加項目」：由服務表揀（自動填價錢同時間，可改），或者自己打名 + 價錢（例：「加染 £45」）。
   - 每個項目價錢可以改，改價要填原因（例：「長髮加錢」）。
   - 可以加負數調整（例：「老客 −£5」）。
   - 加咗時間嘅話，預約結束時間跟住延長；撞到下一個客 **只會警告 admin**（沿用 `admin-move-clashes.ts`），admin 可以照樣儲存。**唔會通知客人**，被撞嗰位客人都唔會收到任何嘢（2026-12-10 決定）。
   - 延長之後 Google Calendar、iCal busy feed 自動更新（現有 push 機制）。
4. **錢**：網上訂金唔變（已經收咗），「仲差」自動加。預設 **唔 email 客人**；可以剔「寄更新咗嘅帳單俾客人」。
5. **安全**：全部喺 server Serializable transaction 入面寫，記 audit；`DISCOUNTS_PAUSED` 唔影響（呢啲係職員手動定價，唔係優惠碼）。

### 要客人決定
- Q3.1 所有 admin 都可以改價？定要老闆先可以？
- Q3.2 客人喺「我的預約」睇唔睇到加咗嘅項目同新總價？**建議：睇到**，減少收錢時爭拗。

---

## 4. 客人歷史紀錄 + 相 / 片（含 stack、位置、價錢）

### 現況
- Admin 有搜尋客人（`searchAdminCustomers`），但冇「客人檔案」頁；預約有 `notes` 一格文字，冇相。
- walk-in / 電話客會建一個 placeholder email 嘅 User（`walk-in-customer.ts`），所以佢哋都可以有檔案。Fresha / Treatwell 客人喺系統冇 User，職員要手動開。

### 做法
1. **新頁 Admin → 客人 → 客人檔案**（`/admin/customers/[id]`）：
   - 聯絡資料、VIP 等級、第一次 / 最近一次嚟、總消費、來咗幾多次。
   - **時間線**：每次預約（日期、髮型師、項目、價錢、付咗幾多）+ 該次 treatment 紀錄 + 相 / 片縮圖。
   - 長期備註（例：「對 PPD 敏感」、「鍾意短啲」）。
2. **入口**：預約對話框加「睇客人紀錄」，同埋一行摘要「上次：2026-11-16 Ivan 剪髮 · 3 張相」。
3. **新表**：
   - `TreatmentRecord`：`userId`、`appointmentId?`、`stylistId?`、`date`、`summary`、`formula`（染膏配方、雙氧奶 %、時間）、`notes`、`createdById`。
   - `TreatmentMedia`：`recordId`、`storageKey`、`kind`（`PHOTO | VIDEO`）、`mimeType`、`bytes`、`width/height/durationSec`、`createdById`、`createdAt`、`deletedAt`。
   - `User.mediaConsentAt`、`mediaConsentBy`（客人同意影相紀錄）。

### 儲存 stack 比較

| 選擇 | 儲存費 | 下載費 | 適合程度 |
|---|---|---|---|
| **Cloudflare R2（建議）** | US$0.015/GB/月，**頭 10 GB 免費** | **免費** | 最平；同 #7 搬 Cloudflare 一致；S3 兼容 API |
| AWS S3（London `eu-west-2`） | 約 US$0.024/GB/月 | 每月頭 100 GB 免費，之後要錢 | 都得，但貴少少 |
| Vercel Blob | 比 R2 貴，下載收費 | 收費 | 綁死 Vercel，唔建議 |
| 放入 Neon DB | — | — | **唔得**：免費版只有 1 GB 兼食 egress |

**用量估算**：每日 10 個客 × 2 張相（瀏覽器壓縮到 ~1600px，約 300 KB）≈ 2.2 GB/年；每星期 2 條 15 秒短片（約 30 MB）≈ 3 GB/年。**合共約 5 GB/年 → 頭兩年喺 R2 免費額度內，之後每月都係幾毫子美金。**

**「位置 / area」**：R2 bucket 揀 **EU jurisdiction**（資料留喺歐盟，GDPR 好交代）。如果客人要求英國本地，就用 AWS S3 `eu-west-2`（London）。

### 技術要點
- **Bucket 唔公開**。上載：server action 驗 admin → 發 5 分鐘有效嘅 presigned PUT URL → 瀏覽器直接上載去 R2（避開 Vercel function 4.5 MB body 限制）→ 完成後先寫 `TreatmentMedia`。
- 睇相：server 發 5 分鐘 presigned GET URL；永遠唔放公開連結，唔俾 Google 索引。
- 限制：相 ≤ 15 MB（上載前壓縮）、片 ≤ 60 秒 / ≤ 100 MB；接受 JPEG / HEIC / PNG / MP4 / MOV。
  iPhone 預設 HEVC 片喺部分 Windows Chrome 播唔到：第一版接受，如果職員反映先考慮 Cloudflare Stream（US$5 / 1000 分鐘儲存，另計播放）。
- **GDPR（必須）**：
  - 客人相係個人資料：要客人同意（店內口頭同意 + 系統記錄 `mediaConsentAt`），私隱聲明要加一段。
  - 保存期限：建議 **最後一次嚟之後 2 年自動刪**（housekeeping cron 每日跑，已經有，唔使新 cron）。
  - `admin-erasure.ts` 刪客人時要一併刪 R2 檔案（先刪檔再刪 row，失敗要重試）。
  - 只有 admin 睇到；建議開 MFA（系統已經支援）。

### 要客人決定
- Q4.1 職員用咩機影？（iPad / 自己手機 → 影響 HEIC / HEVC 處理）
- Q4.2 客人自己喺「我的預約」睇唔睇到自己嘅相？**建議：第一版唔俾**，之後再加。
- Q4.3 保存幾耐？（建議 2 年）
- Q4.4 需唔需要匯入 Fresha 嘅客人歷史？（Fresha 可以 export CSV 客人名單，但冇相）

---

## 5. SEO 同「將所有新客人轉去網站」

### 現況（11 月報告數字）
- 30 日 977 次瀏覽、約 306 訪客，比之前 +42%。**Google 搜尋只佔 15%**。
- 技術 SEO 其實已經唔差：sitemap、robots、JSON-LD（主頁、服務、髮型師、blog、聯絡）、`/hair-salon-leeds-city-centre` 落地頁、中英 hreflang。
- **真正問題係轉化，唔係流量**：
  - 64 個人開過預約頁，只有 21 次行到揀日子 —— **要先登入先見到時間**，大部分人喺呢步走咗。
  - 網站主頁自己有「去 Fresha / Treatwell 預約」掣，30 日內被撳咗 33 次 —— **網站親手將客送去收佣平台**。
- 老實講：「**每一個**未來客人都經網站」做唔到 100%。Fresha / Treatwell 本身係搵新客嘅市集；現實目標係：**新客第一次可以喺平台嚟，第二次開始全部返網站。**

### A0. 登入 / 註冊要簡單，登入後返回原位（2026-12-10 決定要做，約 2–3 日）

**而家嘅問題（睇過 code）：**
- `/book` 一開始就要登入：未登入即刻跳去 `/auth/signin?redirect=/book`，乜都未見到（`src/app/[locale]/book/page.tsx`）。
- 登入之後只係返 `/book` 第一步：揀咗嘅服務、髮型師、日子、時間**全部冇咗**。
- Email 註冊仲要驗證 email：客人要走去開 email 撳連結，返嚟嗰陣又係由頭揀過（`verify-email` 頁條連結都係去 `/book`）。
- Google 登入已經識得帶 `redirectTo` 返嚟（`postSignInPath`），呢部分係好嘅，可以沿用。

**做法：**
1. **未登入都可以揀晒**：服務 → 髮型師 → 日子 → 時間，全部唔使登入。去到最後「確認」嗰步先要登入。
   - 查空檔要讀 DB：公開 lookup 加 rate limit（Upstash，已經有）同 60 秒短 cache，按 `neon-budget.md` 量度，預計仍然喺免費額度。
2. **揀咗嘅嘢記喺 URL**（`/book?service=…&stylist=…&date=…&time=…&step=confirm`），sessionStorage 再存一份做後備。所有登入方法都會帶住呢條完整 URL 返嚟：
   - Google：沿用 OAuth `state.redirectTo`（已經 sanitize）。
   - Email + 密碼：`redirect` 參數帶完整 path + query（`sanitizeRedirect` 要准 query string，同時繼續擋外部網址）。
   - 註冊：驗證 email 嘅連結都帶住條 URL。客人喺另一部機開 email 都得，因為資料喺 URL 入面。
3. **喺頁面入面登入，唔使轉頁**：確認步驟直接出一個登入框：
   - 最大個掣：「用 Google 繼續」（一撳就搞掂，14 個新客入面有 9 個用 Google）。
   - 細字：「用 email 登入」/「開新帳戶」。註冊只問名、email、電話、密碼（電話本身預約都要）。
4. **Email 驗證改用 6 位數字碼**（建議）：寄碼去 email，客人喺同一頁輸入，唔使離開。舊嘅驗證連結繼續用得。驗證要求唔可以拎走，因為收訂金同防 spam 要靠佢。
5. **返嚟之後即刻再檢查個時段**：仲得就直接去確認 / 俾訂金；俾人搶咗就保留晒其他選擇，列出同一日、同一位髮型師最近嘅 3 個時間俾客人揀。
6. **其他頁都一樣**：全站「登入」掣都帶住當前頁（例如「我的預約」、寫 review），登入後返原位。Admin 帳戶照舊去 `/admin`。
7. **測試**：`post-auth-redirect` 測試（query 保留、擋外部網址、擋 `//evil.com`）、Google callback、註冊 → 驗證 → 返回、時段被搶。

### A0b. 空檔時段要唔要加時限？（客人問題）

「時限」可以有兩種意思，分開講：

**(a) 客人揀咗時段、登入或者入卡嗰陣，暫時「霸住」幾分鐘（好似買飛網站咁）**
- **建議：暫時唔做。**
  - 而家流量好低（11 月 10–28 日只有 3 單網上預約），兩個人同時搶同一個時段嘅機會幾乎係零。
  - 霸位要寫 DB，又要定時清走過期嘅霸位：會多咗 Neon 用量，又多咗出錯嘅位。
  - Fresha / Treatwell 每 5 分鐘以上先讀一次我哋嘅 busy feed，10 分鐘嘅霸位佢哋根本睇唔到，保護唔到乜。
  - 有人霸咗唔落單，反而會擋住真客人。
- 代替做法：提交一刻喺 transaction 入面再檢查（**而家已經有**），俾人搶咗就即刻出最近嘅選擇（A0 第 5 點）。
- 如果日後網上預約多過每星期 20 單左右，或者真係有人投訴撞時段，先再諗。

**(b) 客人提交咗、職員未回覆（PENDING）嘅請求，可以霸住個時段幾耐**
- **而家冇時限**：PENDING 請求會一直霸住個時段（亦會出現喺 busy feed，擋住 Fresha / Treatwell），直到以下其中一樣發生：
  - 職員回覆
  - Square 嘅卡 hold 到期
  - 預約時間到咗（`pending-request-lapse.ts`）
- 即係話，兩星期之後嘅預約，如果職員唔覆，可以霸住個位好多日。
- **已查（2026-12-10）：新預約請求而家冇 24 小時回覆期限。** Code 入面嘅「24 小時」係另外兩條規則：
  - 網上取消 / 改期要喺預約前 24 小時做（`ONLINE_CANCEL_NOTICE_HOURS`）。
  - 改期請求喺**新時間前 24 小時**未確認就失效（emails 文案）。
  - 新請求而家只會喺三種情況失效：預約時間到咗、Square hold 到期（最長 7 日，`docs/square-payments-setup.md`），或者 hold 被取消（`pending-request-lapse.ts`）。
- **已決定：加 24 小時回覆期限（約 1 日工作）**。「退訂金」其實係**放返 hold**：未確認嘅請求，訂金只係 hold 住，從未扣過錢，所以失效時係 void，唔係 refund。客人張卡個 pending 金額會消失，幾時消失睇銀行，通常 1–5 日。萬一 Square 已經扣咗（`PAYMENT_CAPTURED_NOT_CONFIRMED`），就行現有全額退款流程。
  - 職員自己入嘅 PENDING（「pencil in」）唔計呢個期限。
  - 24 小時係真實時間，唔計營業時間：星期六晚 8 點嘅請求，星期日晚 8 點就會失效。所以 12 小時嗰陣嘅提醒要寄去髮廊 email 同 Google diary。
  - 原本嘅設計細節：
  - 請求提交後 **N 小時**職員都未回覆，就自動失效，以較早者為準：
    - 提交後 N 小時
    - 預約開始前 2 小時
  - 失效之後：放返卡 hold（唔扣錢）、釋放時段、email 通知客人「髮廊未能及時確認，時段已釋放，歡迎再約」。
  - 去到一半時間（N/2）email 提醒職員：「有請求等緊你回覆」。
  - 用現有每 30 分鐘嘅 notifications cron，唔加新 cron，唔影響 Neon。
  - N 由 Admin → Settings 設定，**建議預設 24 小時**。
  - 熟客（#1 CLOSE）冇訂金，一樣用同一個期限。
  - `/booking-terms` 同確認 email 要寫明「髮廊會喺 N 小時內確認」。
- 要客人決定：**Q5.5 N 定幾多小時？（建議 24）**

### A1. 網站價錢平過平台：確保改價全程正確（Q5.2，約 1 日驗證 + 修補）

**而家嘅流程（睇過 code，設計上已經正確）：**
1. Admin → Services 雙語編輯器改價 → 儲存草稿 → 發佈（#103 之後，淨改價錢可以直接發佈）。
2. 發佈之後 `service-price.ts` 更新 `price`，**`priceVersion` 加一**。有 surcharge 嘅組合價（例如長髮加錢）會一齊更新。
3. `refreshServicePages()` 重新整理 `/`、`/services`、各分類頁、`/book`、sitemap，中英文都做。
4. 預約時 server 由 DB 重新計價錢（`buildQuote`），同客人畫面見到嘅 `priceVersion` 比較。唔同嘅話就拒絕，叫客人確認新價（`quote.ts` `QuoteExpectation`）。
5. 訂金（50%）由 server 用新價計（`deposit-quote.ts`），Square hold 嘅金額都係 server 計，瀏覽器改唔到。
6. Admin 入單（`AppointmentDialog`）都用同一套檢查：對話框開住期間價錢變咗，會顯示新價等職員確認。

**要做嘅嘢：**
- **端到端驗收**：喺 Preview + Square sandbox 逐步試，寫低結果：
  - 改價、發佈之後，主頁、服務頁、分類頁、`/book` 中英文都顯示新價（ISR 有冇延遲）。
  - 落單：Square sandbox hold 嘅金額 = 新價 × 50%。
  - 舊價畫面開住先改價：提交時出「價錢已更新」，確認後 hold 金額正確。
  - 改價之前已經落咗嘅單：價錢同訂金都唔變（`priceAtBooking` snapshot）。
  - VIP（#1）客人：訂金按折扣後價錢計。
  - 確認 email、提醒 email、我的預約都顯示新價。
- **補一個自動測試**：發佈價錢 → `priceVersion` +1 → 舊 expectation 被拒 → 新 quote 嘅訂金正確。
- **⚠️ 防止價錢被改返 Treatwell 價**：`prisma/price-catalog/apply-price-catalog.ts` 同 `prisma/seed.ts` 會將價錢設返 Treatwell 價（2026-12-03 先做過一次「同步 Treatwell 價」，#104）。
  - 網站價錢獨立之後，呢個 script 要加保護（預設唔覆蓋已發佈價錢），或者喺文件寫明唔好再跑。
  - `CLAUDE.md` / `docs/pricing/` 要記低：網站價錢自 2026-12 起由 admin 定，**唔再跟 Treatwell**。
- **⚠️ 文字入面寫死咗嘅價錢**：部分頁面文案直接寫咗價錢，例如電髮頁（`prisma/content-translations/zh-HK.json`、FAQ、blog）。改價之後要搵出嚟一齊改，或者改成由服務價錢自動帶入。
- **⚠️ 合約**：老闆要自己確認 Treatwell / Fresha 合約冇「價格一致」條款。有嘅話，公開平過平台可能違約。

### A. 改網站（code，約 2–3 日）
1. **未登入都睇到時間**：詳細做法見上面 A0。
2. **主頁移除 / 降低 Fresha、Treatwell 掣**，換成「網上預約」+ WhatsApp。（要老闆同意）
3. **網站專屬好處**（同 #1 VIP 共用同一套折扣機制）：例如「網站第二次預約起自動 VIP 1」或「網站預約送護髮」。
   > ⚠️ 開始之前要老闆查 **Treatwell / Fresha 合約有冇「價格一致（rate parity）」條款**。有嘅話唔可以公開寫網站平啲，要改用「送嘢」或「會員價（登入先見）」。
4. **WhatsApp 掣**（click-to-chat，預填「我想預約」）+ UTM 追蹤。
5. **回頭客提醒 email**：完成服務 N 星期後（剪髮 6 週、染髮 8 週）寄一封「再預約」連結。用現有 notifications cron，唔加新 cron。
6. **重開 Google review 邀請 email**（2026-10-18 停咗）：完成後寄一封，連去 Google 地圖。Review 越多，本地搜尋越靠前。（要老闆決定）
7. **追蹤**：每月自動計「網站 vs Fresha vs Treatwell vs 職員入單」嘅比例（`ExternalBusyBlock` 同 Google diary 已經有來源），放喺 Admin，睇住呢個 KPI 做決定。

### B. 店內 / 平台營運（唔使 code，每月持續）
1. **Fresha / Treatwell 客人到店時**：收銀枱放 QR code 卡（「下次網站預約享 ___」）；職員結帳時當場幫佢用網站約下次。
2. **WhatsApp Business**：設自動回覆 + 快速回覆，附網站預約連結；唔再喺 WhatsApp 手動約時間。
3. **Google 商家檔案**：「預約」連結改做網站 `/book?utm_source=gbp`；每星期出一個 post + 相；服務同價錢填齊。
4. **Instagram bio**：用 `?utm_source=instagram` 連結（報告建議過）。
5. **小紅書**：Leeds 有大量中國 / 香港學生，「Leeds 香港髮型師」「Leeds 剪頭」係真實搜尋 —— 呢度係我哋最大優勢，建議每星期 1–2 篇作品帖連網站。
6. **其他目錄**：Bing Places、Apple Business Connect、Yell —— 名、地址、電話要同網站一致。

### C. 內容 SEO（每月 2–4 篇 blog / 落地頁）
- 目標關鍵字：`hong kong hairdresser leeds`、`asian hair salon leeds`、`korean perm leeds`、`balayage leeds`、`cantonese speaking hairdresser leeds`、`student haircut leeds`，加中文版。
- 每個主要服務（電髮、染、漂、男士剪）一個有作品相、價錢、FAQ 嘅落地頁（`ServiceCategoryContent` 已經支援，主要係寫內容）。
- 確認 Google Search Console 已驗證（`SiteSettings.gscVerification`）同提交 sitemap；Bing Webmaster 都提交。

### 要客人決定
- Q5.1 可唔可以拎走主頁嘅 Fresha / Treatwell 掣？
- Q5.2 網站專屬好處係咩？（折扣 / 送護髮 / 自動 VIP）——先查合約 rate parity。
- Q5.3 重開 Google review email？
- Q5.4 邊個負責寫 blog / 小紅書？（我哋寫草稿，老闆供相？）

---

## 6. Admin 頂部數字格：總註冊人數、總收入

### 做法
- 一排 2–4 個數字格（數字唔加圖），放喺客人指定嗰頁（**建議：新「今日」頁 + Users 頁**）：
  1. **註冊客人總數**：`role = USER`，**唔計** walk-in placeholder（`walk-in.harbourhair.invalid`）同已刪除（erased）帳戶。另顯示「本月新增」。
  2. **總收入**：網上訂金實收（CAPTURED − 退款）**+** #2 現場收款。
     > ⚠️ 未做 #2 之前，系統只知網上訂金（11 月底先 £35），個數會好細、會誤導。所以 #6 應該同 #2 一齊上。
  3. （可選）本月收入、今日收入。
- 時間範圍：全部 / 今個月 / 今日。admin 開頁先查，唔影響 Neon。

### 要客人決定
- Q6.1 放喺邊一頁？
- Q6.2 「總收入」計唔計 Fresha / Treatwell 嘅單？（計嘅話要職員喺 #2 入）

---

## 7. 轉 stack：Vercel + Neon → Cloudflare 或 AWS？

> **2026-12-10 決定：暫時唔轉，維持 Vercel + Neon。** 以下分析保留作日後參考。將來重新考慮嘅時機：
> - Neon 一個月用超過約 85 CU-h；
> - 客人要自己擁有主機帳戶；
> - 開發者唔再需要 Vercel Pro；
> - 或者 #4 嘅媒體檔案多到要用 Cloudflare 嘅其他服務。
>
> 到時先做 2 日 spike。注意：#4 揀咗 Cloudflare R2，所以 Harbour 會開始有一個 Cloudflare 帳戶。將來真係要搬，呢一步已經做咗。

### 先澄清「business allowed」
- **而家已經係商業合法**：Vercel **Pro**（US$20/月）准商業用途；只有 Hobby（免費版）唔准。Neon Free 都准商業用途。
- 但注意：**Vercel Pro 係開發者自己個 team**，同時養緊其他項目；Harbour 自己只用咗約 US$1.26 usage。即係：如果淨係搬走 Harbour，**開發者嗰邊 US$20 唔會減**；如果客人要自己擁有帳戶，佢自己開 Vercel Pro 就要 US$20/月。
- 而家每月：Vercel US$20 + Neon US$0 + Upstash US$0 + Resend US$0 + Square 手續費。

### 方案比較

| 方案 | 每月 | 工作量 | 風險 | 評語 |
|---|---|---|---|---|
| **A. Cloudflare Workers Paid + 保留 Neon Postgres（建議）** | **約 US$5**（Workers Paid）+ R2（#4，免費額度內） | spike 2 日 + 搬 6–8 日 | 中 | 最平；DB 唔搬，錢嘅邏輯唔使改 |
| B. Cloudflare Workers + D1（SQLite） | 約 US$5 | 好大 | **高** | Prisma 喺 D1 **唔支援 interactive transaction**；我哋嘅訂金 / 退款靠 Serializable transaction 保證唔重複扣錢，要全部重寫。**唔建議** |
| C. AWS（Amplify / Lambda + RDS Postgres） | RDS 最細 db.t4g.micro 已經約 US$12–15，加 Amplify / Lambda、備份 | 8–12 日 | 中高 | 更貴、更多維護；除非有 AWS credits，否則唔抵 |
| D. 唔搬，客人自己開 Vercel Pro | US$20 | 1 日 | 低 | 最安全，但最貴 |

### 方案 A 要處理嘅嘢（呢啲就係工作量）
1. **Next.js 16 → Cloudflare**：用 `@opennextjs/cloudflare`（支援 Next 16）。
   > ⚠️ 要 spike 驗證：OpenNext 暫時 **唔支援 Node.js middleware**，我哋嘅 `src/middleware.ts` 負責 route 保護同中英文切換，要確認可以跑 edge runtime。Cloudflare 而家亦推 vinext，但仲新，唔建議用喺收錢嘅網站。
2. **Prisma**：Workers 冇 TCP 長連線，要改用 driver adapter（`@prisma/adapter-neon`，經 HTTP/WebSocket）。
   > ⚠️ 唔好用 Hyperdrive 連 Neon：Hyperdrive 會保持連線池，可能令 Neon 永遠唔休眠 → 燒晒 100 CU-h → **DB 被停**（`neon-budget.md` 8 月出過事）。spike 要量度。
3. **5 個 Vercel cron → Cloudflare Cron Triggers**（時間全部 UTC，同而家一樣）。
4. **快取**：`unstable_cache` / `updateTag` / ISR → OpenNext 嘅 R2 incremental cache + tag cache（有 18 個檔案用到）。
5. **`after()`**（8 個檔案）→ Workers `waitUntil`，OpenNext 已處理，要測。
6. **`VERCEL_ENV`（5 個檔案）**：`online-booking-lock.ts` 喺冇 `VERCEL_ENV` 時會 **鎖死網上預約**（fail closed，係刻意設計）。要換成自己嘅 `APP_ENV`，呢度一錯就係「收唔到錢」或者「preview 郁到真錢」，要逐行改同測。
7. **Analytics**：`@vercel/analytics` → Cloudflare Web Analytics（免費、無 cookie）。
8. **防火牆**：`infra/vercel-firewall/` 規則 → Cloudflare WAF。
9. **DNS**：Workers custom domain 要將域名 nameserver 由 IONOS 轉去 Cloudflare；Resend DKIM、DMARC、Google 驗證紀錄要照抄，唔可以漏。
10. **地區**：Vercel 鎖 London（`lhr1`）；Workers 喺全球邊緣跑，要開 Smart Placement 令佢靠近 Neon（`eu-west-2`），否則每個 DB query 都慢。
11. **部署**：`.github/workflows/deploy.yml` 改用 `wrangler deploy`；preview 環境 + sandbox Square key 要重新設；`production-build-guard.mjs` 要重寫。
12. **Bundle 大小**：Workers Paid 上限 10 MB（壓縮後），Next + Prisma 可能貼近，spike 要量。
13. **外部設定**：Square webhook URL、Google OAuth redirect、Google Calendar webhook、Fresha / Treatwell iCal URL —— 域名唔變就唔使改，但要逐個測。

### 搬遷步驟（揀 A 之後）
1. **Spike（2 日）**：喺 workers.dev 子域跑起成個網站（sandbox Square、preview DB），量 bundle、middleware、Neon 休眠、cold start。**唔過就停，留喺 Vercel。**
2. 改 code（4–6 日），全部測試過。
3. 平行運行 1 星期：Cloudflare 用 preview DB 做完整 Square sandbox 驗收（`docs/square-payments-setup.md` §4 清單）。
4. 揀最靜嘅時間（例如星期二早上 7 點前）切 DNS；Vercel 保留 2 星期做 rollback（DNS 切返即可）。
5. 穩定後先取消 Vercel 上嘅 Harbour project。

### 建議
- **#7 放最後**：先做 #1–#6，功能穩定先搬，唔好一次過兩樣大改動撞埋一齊。
- 如果客人嘅真正目的係「自己擁有帳戶 + 慳錢」→ 方案 A。
- 如果只係慳錢，而開發者 Vercel Pro 本身都要用 → 搬走 Harbour 實際慳唔到，**建議唔搬**。

### 要客人決定
- Q7.1 搬 stack 嘅真正原因：慳錢？自己擁有帳戶？定擔心 Vercel 條款？
- Q7.2 接唔接受 spike 失敗就留喺 Vercel？

---

## 7b.（新增 2026-12-10）Bug：客人已到達，撳「退還訂金」冇反應

### 發生咩事
職員撳咗「已到達」，想退返收錯咗嘅訂金，撳完「退還訂金」之後冇反應，亦冇顯示已退還。

### 原因（睇過 code，**係 bug / 設計漏洞**）
- `AppointmentDialog.tsx` 入面「退還 £X 訂金」其實係一個**剔格**，唔係掣。佢只會喺撳「**取消預約**」嗰陣生效（`cancelBooking` → `updateAppointmentStatus(..., 'CANCELLED', { refundDeposit })`）。
- 剔咗之後撳「**儲存**」（`submit` → `editAppointmentByAdmin`）**完全唔會讀呢個剔格**：冇退款、冇錯誤訊息，畫面亦冇任何改變。所以先會「冇反應」。
- 而且預約時間過咗之後，呢個剔格預設係唔剔（`visitPassed` → 「缺席一律不退訂金」嘅說明），令人更加以為要自己剔。
- 更根本嘅問題係：**系統根本冇「退訂金但係唔取消預約」嘅功能**。要退錢就一定要取消預約，但客人已經到咗店，唔應該取消。
- 如果職員改去 Square Dashboard 人手退款：webhook 會當佢係「認唔到嘅退款通知」（`square-webhook-events.ts` `UNMATCHED`），放入 Admin → Operations「需要處理」，**預約上面唔會顯示已退還**。

### 做法（約 1–1.5 日）
1. **新掣「退還訂金」**：喺預約對話框嘅訂金區，CONFIRMED / COMPLETED 預約、訂金已經收咗（PAID）先會出現。
   - 新 server action `refundDepositByAdmin(appointmentId, amountPence, reason)`：`requireAdmin`，預設退全數，可以退部分（唔可以多過已收金額），一定要填原因（例如「收錯訂金」）。
   - 用現有 `payment-refunds.ts`：先 claim 一行 SUBMITTING，之後先 call Square，用 idempotency key 防止重複退。**預約保持原狀，唔會取消。**
   - Audit：`PAYMENT.REFUNDED_BY_STAFF`。
   - 撳之前會彈確認：「確定退還 {客人} £X 訂金？預約唔會取消。」
2. **剔格搬位**：「退還訂金」剔格由對話框主體搬入「取消預約」嘅確認步驟。咁樣「儲存」旁邊就唔會再有睇落好似會退錢嘅嘢。
3. **即刻顯示結果**（Square 一接受就顯示）：
   - 訂金標籤：**「已退還 £X」**。
   - 說明：**「客人一般 2–3 個工作天內會見到退款；視乎銀行，最長可能要 7–10 個工作天。」** Square UK 嘅講法係：銀行 1–3 個工作天內出現 pending 退款，全部處理完要 2–7 個工作天。
   - `refundStatus.PENDING` 而家寫「Square 已接受，正退回給顧客」，改做「已退還（客人約 2–3 個工作天內收到）」；COMPLETED 改做「已退還」。
   - 「我的預約」都顯示「訂金已退還 £X」，用同一句說明。
   - 寄一封中英文 email 俾客人：「訂金 £X 已退還，一般 2–3 個工作天內到賬」。可以喺確認框剔走唔寄。
   - #2「今日」頁：已退訂金唔再當已付，「仲差」自動加返。
4. **Square Dashboard 人手退款都自動顯示**：webhook 收到一筆**全數**退款，而佢對應嘅網站訂金冇任何退款紀錄嘅話，就自動記錄做「已退還（Square Dashboard）」，唔再當 UNMATCHED。部分金額或者唔清楚嘅情況，照舊交俾職員處理。
5. **測試**：
   - 撳儲存唔會退款
   - 新掣退全數 / 退部分
   - 重複撳唔會退兩次
   - 已到達 / 已完成嘅預約都退得
   - 唔可以多過已收金額
   - 非 admin 用唔到
   - webhook 自動配對 Dashboard 退款
   - `pnpm test:square` 全部通過
6. **文件**：`docs/agents/booking-and-payments.md`、`docs/square-payments-setup.md`（員工操作）、`/booking-terms` 嘅退款時間。

### 今日嗰位客人點算（未修好之前）
- 喺 **Square Dashboard** 搵到嗰筆付款，按「Refund」退款，同客人講通常 2–3 個工作天到賬。
- 網站嗰邊會喺 Admin → Operations 出一條「認唔到嘅退款通知」，係正常嘅。修好第 4 點之後，以後就會自動顯示已退還。
- **唔好**為咗退錢而撳「取消預約」：客人已經到咗店，取消會釋放時段，亦會寄取消 email 俾客人。

## 8. 建議開工次序

0. **即刻（約 1–1.5 日，最優先，因為涉及客人嘅錢）**：§7b 退訂金 bug。
1. **第一批（約 1.5 星期）**：#3 改價 / 加項目 → #2 今日頁 + 收錢 → #6 數字格。（全部已批，可以開工）
2. **第二批（約 2 星期，已全部批）**：#5 A0 登入續接 → A0b 24 小時回覆期限 → A1 改價驗收 + 防覆蓋 → #1 VIP（所有客人）→ #5A 移走平台掣 + WhatsApp。Google review email 要等 Q5.3。
3. **第三批（約 1 星期）**：#4 客人檔案 + 相 / 片（已批；要先更新私隱聲明）。
4. **持續**：#5B / #5C 每月營運同內容。
5. **#7 暫緩**，只作紀錄。

### 仲未答嘅問題
- Q5.3 重唔重開 Google review 邀請 email？
  - 2026-10-18 之前，網站會喺客人做完之後寄一封 email 邀請寫 review，嗰日已經停咗（`reviewRequestSent`）。
  - 建議重開：每位客人每次做完（COMPLETED）寄**一封**，連結直接去 Google 地圖嘅 review 頁。
  - Google review 數量同評分係本地搜尋排名（「hair salon Leeds」）最重要嘅因素之一，而 Google 搜尋係網站最大嘅流量來源。
  - 成本：Resend 免費額度夠用；行現有 cron，唔加新 cron。
- 老闆要自己做：查 Treatwell / Fresha 合約有冇「價格一致」條款（§5 A1）。

每批一個 PR（或者每項一個），CI 過 + preview DB 手動 migrate 先 merge；每個 PR 同步更新 `CLAUDE.md`、`AGENTS.md`、`docs/agents/`、`LAUNCH.md`、`/booking-terms`、私隱聲明。
