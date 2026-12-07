# RetailOps

Perakende operasyonlarını tek panelden yönetmek için bir web uygulaması. Stok, sipariş ve tedarik takibi yapılır, raporlar alınır. Müşteri destek talepleri yapay zekâ ile sınıflandırılır, son kararı operatör verir.

**Canlı demo:** https://retails-ops.vercel.app

> **Not:** Backend ücretsiz bir sunucuda çalıştığı için bir süre kullanılmadığında uyku moduna geçer. İlk açılış 30–50 saniye sürebilir, sonrasında site normal hızda çalışır.

## Özellikler

- Ürün, depo ve stok takibi
- Sipariş ve tedarik siparişi yönetimi
- SQL tabanlı raporlar
- Yapay zekâ destekli müşteri destek triyajı (Gemini veya Claude)
- n8n / Zapier gibi araçlar için webhook desteği

## Teknolojiler

- **Frontend:** Next.js, React, TypeScript, Tailwind CSS
- **Backend:** Node.js, Express
- **Veritabanı:** PostgreSQL

## Kurulum

```bash
git clone https://github.com/Kubilay-web/retails-ops.git
cd retails-ops
```

**Backend**
```bash
cd backend
npm install
npm run db:init
npm run db:seed
npm run dev
```

**Frontend**
```bash
cd frontend
npm install
npm run dev
```

Çalıştırmadan önce `backend/.env` ve `frontend/.env` dosyalarına veritabanı adresini, API anahtarını ve API adresini (`API_URL`) gir.
