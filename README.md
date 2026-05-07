# TonYield Backend v2

Clean-architecture Node.js backend for TonYield Mini App.

## Cấu trúc thư mục

```
tonyield-backend/
├── server.js                  ← Entry point
├── .env.example               ← Biến môi trường mẫu
├── package.json
│
├── routes/
│   ├── withdraw.js            ← POST /api/withdraw
│   ├── deposit.js             ← /api/deposit-wallet|reinvest|activate|collect
│   ├── user.js                ← /api/sync|register|referral-commission
│   └── admin.js               ← /api/admin-config|plans|update-user
│
├── services/
│   ├── withdrawalWorker.js    ← Tự động gửi TON khi có yêu cầu rút
│   └── profitWorker.js        ← Cộng lãi định kỳ cho investment
│
├── middleware/
│   └── auth.js                ← Verify Telegram initData, kiểm tra admin/banned
│
└── utils/
    ├── db.js                  ← Supabase client (service role)
    └── ton.js                 ← TON wallet helper (sendTon, parseAddress)
```

## Setup

### 1. Copy và điền .env

```bash
cp .env.example .env
```

Điền đầy đủ các biến:
- `SUPABASE_URL` — URL project Supabase
- `SUPABASE_SERVICE_KEY` — Service role key (**KHÔNG phải** anon key)
- `ADMIN_MNEMONIC` — 24 từ seed phrase ví admin
- `BOT_TOKEN` — Token bot Telegram (từ @BotFather)
- `TON_NETWORK` — `mainnet` hoặc `testnet`
- `ALLOWED_ORIGINS` — Domain frontend (vd: `https://your-app.com`)

### 2. Chạy schema SQL

Vào Supabase Dashboard → SQL Editor → chạy file `full_schema_v2.sql` (trong project frontend).

### 3. Cài dependencies

```bash
npm install
```

### 4. Chạy server

```bash
# Development (tự reload khi có thay đổi)
npm run dev

# Production
npm start

# Production với PM2
pm2 start server.js --name tonyield-backend
pm2 save
pm2 startup
```

## API Endpoints

| Method | Path | Mô tả |
|--------|------|-------|
| GET | `/api/health` | Kiểm tra server |
| POST | `/api/withdraw` | Yêu cầu rút TON |
| POST | `/api/deposit-wallet` | Đăng ký deposit qua ví |
| POST | `/api/deposit-reinvest` | Reinvest từ balance |
| POST | `/api/activate-investment` | Kích hoạt investment |
| POST | `/api/collect-profit` | Thu lợi nhuận |
| POST | `/api/sync` | Đồng bộ profile user |
| POST | `/api/register` | Đăng ký user mới |
| POST | `/api/referral-commission` | Cộng hoa hồng referral |
| GET | `/api/admin-config` | Lấy cấu hình admin |
| POST | `/api/admin-config` | Lưu cấu hình admin |
| POST | `/api/admin-plans` | Lưu plans |
| POST | `/api/admin-update-user` | Admin cập nhật user |

## Bảo mật

- Tất cả API write đều verify Telegram `initData` bằng HMAC-SHA256
- Financial fields (balance, total_deposit…) **không bao giờ** nhận từ frontend
- Frontend chỉ được đọc DB (anon key + RLS SELECT only)
- Rút tiền dùng atomic `.gte('balance', amt)` để chống race condition
- Ban user ngăn mọi write operation

## Workers

- **withdrawalWorker**: poll mỗi `POLL_INTERVAL_MS` (default 15s), xử lý withdrawal pending
- **profitWorker**: tick mỗi `PROFIT_INTERVAL_MS` (default 60s), cộng lãi cho active investments

Khi có withdrawal mới, worker được kích hoạt ngay lập tức (không chờ poll).
