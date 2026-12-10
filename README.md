# Tanto PRO Control

Aplikasi desktop (Windows) untuk mouse **Fantech Tanto PRO**, menggantikan web driver
https://qmk.top/v4/. Dibangun dengan Electron dan memakai WebHID bawaan Chromium, jadi
tidak butuh driver tambahan.

## Menjalankan

```powershell
npm install
npm start
```

Membuat file `.exe` (portable + installer) di folder `dist/`:

```powershell
npm run dist
```

Tes protokol: `npm test`

## Dua versi

| | Electron | Rust (Tauri) |
|---|---|---|
| File | `dist/Tanto PRO Control 1.0.0.exe` (portable) / `... Setup 1.0.0.exe` | `dist/Tanto PRO Control (Rust).exe` |
| Ukuran | ±71 MB | ±6 MB |
| Akses HID | WebHID bawaan Chromium | Rust `hidapi` (`rust/src/main.rs`) |

Tampilan dan protokol (`src/renderer/*`) **dipakai bersama**. Versi Rust memuat
`src/renderer/hid-tauri.js`, shim yang meniru `navigator.hid` di atas perintah Rust,
jadi perbaikan protokol cukup dilakukan sekali.

Build versi Rust (butuh Rust + Visual Studio Build Tools):

```powershell
cd rust
cargo test
cargo build --release
```

Hasilnya `rust/target/release/tanto-pro-control.exe`. File tampilan ikut ditanam di dalam exe,
jadi build ulang setiap kali `src/renderer` berubah.

## Fitur
- DPI 5 tahap (50–42000, kelipatan 50) + warna indikator dan DPI aktif
- Polling rate 125–1000 Hz (kabel) / sampai 8000 Hz (dongle 8K)
- LOD, debounce, angle snapping, ripple control
- 8 profil onboard
- Remap 7 tombol (nomor sama dengan web): klik, samping, roda, media, shortcut, nonaktif
- Combo Keys (1–3 tombol keyboard) dan Macro (rekam keyboard, mode ulang / on-off / selama ditekan, 50 slot)
- Sinkron otomatis saat DPI / polling / profil diganti lewat tombol fisik mouse
- Koneksi kabel, dongle 2.4G, dan Bluetooth
- Waktu tidur 2.4G/Bluetooth, reset pabrik
- Tab Log menampilkan semua paket HID mentah (untuk debug)

## Hasil analisa protokol (dari qmk.top/v4)

| Item | Nilai |
|---|---|
| VID / PID kabel | `0x3151` / `0x4026` (interface 2, usagePage `0xFFFF`, usage 2) |
| PID dongle 2.4G | `0x5007`, `0x503F`, `0x5040` (8K), `0x4027`, `0x5020`, `0x504B` (1K) |
| ID firmware Tanto PRO | `3109` (balasan perintah `0x8F`) |
| Chip / sensor | PAN1080 / PAW3950 |
| Transport | Feature report 64 byte. Byte 7 = `255 - (jumlah byte 0..6 & 0xFF)` |

Perintah utama (kelas `CommonMsPan1080` di web driver):

| Cmd | Fungsi |
|---|---|
| `0x8F` | Baca ID perangkat |
| `0x80` | Versi firmware |
| `0xD3` / `0x53` | Baca / tulis OPTION0: profil (b8), polling (b9), debounce (b10), flag ripple (b12 bit2), sleep (b40-47), LOD (b52), angle snap (b53) |
| `0xD4` / `0x54` | Baca / tulis DPI per profil: aktif (b2), jumlah (b3), X (b8+), Y (b24+), RGB (b40+) |
| `0xD0` / `0x09` | Baca / tulis matriks tombol (4 byte per tombol, tulis 2 paket 56 byte) |
| `0x16` | Tulis macro (header `16 idx halaman 38 akhir`, data 56 byte, maks 256 byte) |
| `0x02` | Reset pabrik |
| `0xF7` / `0xF6` | Khusus dongle: cek status (siap kirim/baca, baterai) / pilih mouse (`F6 05`) |

Kode polling: 8000=`0x81`, 4000=`0x82`, 2000=`0x84`, 1000=`1`, 500=`2`, 250=`4`, 125=`8`.

## Catatan
- Tutup tab qmk.top di browser sebelum memakai aplikasi ini, agar perangkat tidak dipakai dua aplikasi sekaligus.
- Silent Height (LOD): 0 = 0.7 mm, 1 = 1 mm, 2 = 2 mm (dicocokkan dengan tampilan web).
- Isi macro tidak bisa dibaca balik dari mouse (web driver juga menyimpannya di browser). Aplikasi ini menyimpan salinannya di komputer.
- Angle Adjustment tidak dibuat: di web driver tab itu muncul karena sensornya PAW3950, tapi kode untuk chip PAN1080 (Tanto PRO) tidak pernah mengirim nilainya ke mouse.
- Bluetooth: perintah = output report `55 + paket`, balasan = input report `55 + data`, notifikasi = `66 + event` (`0C xx 00` DPI, `02 xx 00` polling, `01` profil).
