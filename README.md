# My Khata

Khata book PWA (udhaar, stock, expense, WhatsApp share) ke saath chhota backend:
login, products ka share, aur stores ki list jo aap ke IP ke hisab se sab se kareeb upar aati hai.

## Folder

| File | Kaam |
|---|---|
| `index.html`, `script.js`, `cloud.js` | Main app (UI wahi hai) |
| `service-worker.js`, `manifest.json`, `icon*` | PWA: offline aur install |
| `login.html` | Account banana (username IP se: PK 001) aur login |
| `customer.html` | Customer ke liye: products (total, stock, price) aur stores |
| `khata-theme.css` | App ka hi style, naye pages ke liye |
| `server.js` | Backend (Node 18+, koi npm package nahi) |
| `test/api.test.js` | Automated tests |

## Chalana (apne computer par)

1. Node.js 18 ya naya install karein.
2. Is folder mein jayein aur chalayein:

   ```
   node server.js
   ```

3. Browser mein kholein: http://localhost:8080
4. Test chalane ke liye: `npm test`

Phone par same Wi-Fi se kholne ke liye computer ka IP use karein (jaise `http://192.168.1.10:8080`).
PWA install aur fingerprint ke liye HTTPS chahiye, isliye live site HTTPS par hi chalayein.

## Environment variables (sab optional)

| Variable | Default | Matlab |
|---|---|---|
| `PORT` | `8080` | Server ka port (hosting platform aksar khud deta hai) |
| `DATA_DIR` | `./data` | Yahan `data.json` save hota hai. Production mein persistent disk ka path dein |
| `DEFAULT_CC` | `PK` | Agar IP location na mile to yeh country code use hoga |
| `GEO_URL` | `https://ipapi.co/{ip}/json/` | IP location ka provider |
| `TRUST_PROXY` | `0` | `1` sirf reverse proxy (Render, nginx) ke peechhe ho tab |

## Deploy

Render, Railway ya kisi VPS par: start command `node server.js`, aur `DATA_DIR` ko
persistent disk par rakhein. Proxy ke peechhe `TRUST_PROXY=1` lagayein, warna sab users
ka IP proxy ka IP maana jayega aur location ghalat aayegi.

## API

| Method | Route | Kaam |
|---|---|---|
| GET | `/api/health` | Server status |
| POST | `/api/register` | `{password}` bhejein, username aur token milega |
| POST | `/api/login` | `{username, password}` |
| GET | `/api/me` | Login user ki info (Bearer token) |
| PUT | `/api/sync` | `{shopName, products:[{name, qty, price}]}` (Bearer token) |
| GET | `/api/shop/:username` | Customer ke liye products list |
| GET | `/api/stores` | Sab stores, aap ke IP ki distance ke hisab se sorted |

## Security

- Password `scrypt` se hash hote hain. Token ka sirf SHA-256 hash save hota hai.
- Cost price (kharid) server tak nahi jata, sirf naam, stock aur bechne ka rate.
- Login par ek IP se rate limit, aur 5 galat koshishon ke baad account 15 minute ke liye lock.
- Body size limit (1 MB), input validation, aur sirf frontend ki files public hain.

## Limitations

- Data ek JSON file mein hai. Chhote shops ke liye theek hai. Bade scale par SQLite ya Postgres lein.
- Backup: `data/data.json` ki copy rakhte rahein.
- IP location approximate hoti hai (mobile data, VPN par ghalat ho sakti hai).
- Password reset abhi nahi hai.
