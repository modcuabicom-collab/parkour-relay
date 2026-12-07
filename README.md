# Parkour WebSocket Relay Server (Render)

Bu klasör Godot 4 parkur oyununun **Online Çok Oyunculu & Sesli Sohbet** sunucusudur.

## GitHub & Render Kurulumu
1. `relay-server` klasörünü GitHub'a yükle.
2. [Render.com](https://render.com) üzerinden **New → Web Service** seç ve GitHub reponu bağla.
3. Ayarlar:
   - **Root Directory:** `relay-server` (eğer tüm projeyi yüklediysen)
   - **Environment:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
4. Deploy tamamlandıktan sonra Render'ın verdiği adresi (ör. `wss://parkour-relay.onrender.com`) oyundaki **Online → Sunucu Adresi** kutusuna yapıştır.
