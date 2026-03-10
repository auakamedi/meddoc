---
description: Geliştirme workflow'u - tüm komutlar otomatik onaylanır
---

// turbo-all

## Geliştirme Adımları

1. Bağımlılıkları yükle

```bash
npm install
```

1. Sunucuyu başlat

```bash
npm run dev
```

1. Migration çalıştır

```bash
npm run migrate
```

1. Admin panel derle

```bash
npm run build:admin
```

1. Testleri çalıştır

```bash
npm test
```
