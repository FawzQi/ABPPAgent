import os
from typing import Literal, Union
from google import genai
from google.genai import types  # <-- Perbaikan 1: Import types
from pydantic import BaseModel, Field

# <-- Perbaikan 2: Definisikan skema Pydantic ToolCallPlan
class WriteFileTool(BaseModel):
    tool_name: Literal["write_file"] = "write_file"
    filename: str = Field(description="Nama file yang akan dibuat")
    code_content: str = Field(description="Isi kode lengkap yang akan ditulis ke dalam file")

class RunCommandTool(BaseModel):
    tool_name: Literal["run_command"] = "run_command"
    command: str = Field(description="Perintah terminal/shell yang harus dijalankan")
    os_target: str = Field(default="all", description="Target OS: linux, windows, atau all")

class ToolCallPlan(BaseModel):
    steps: list[Union[WriteFileTool, RunCommandTool]] = Field(
        description="Daftar berurutan aksi tool call yang diekstrak dari teks"
    )

# Ensure GEMINI_API_KEY is set in your environment variables
client = genai.Client(api_key=os.environ.get("GEMINI_API_KEY"))

# Menggunakan r""" (raw string) agar karakter backslash di dalam teks aman
content = r"""Untuk mengunduh audio dari playlist YouTube secara otomatis, cara yang paling efisien dan stabil adalah menggunakan library Python **`yt-dlp`** yang dipadukan dengan **`FFmpeg`** untuk konversi ke format `.mp3`.

### 1. Persiapan Dependencies

Pastikan Python sudah terinstal, lalu instal `yt-dlp` melalui terminal:

```bash
pip install yt-dlp

```

Selain itu, `FFmpeg` wajib terinstal di sistem agar `yt-dlp` bisa mengekstrak dan mengonversi audio ke MP3 beserta metadata-nya:

* **Linux (Ubuntu/Debian):** `sudo apt update && sudo apt install ffmpeg`
* **Windows:** `winget install Gyan.FFmpeg` (lalu restart terminal)

---

### 2. Skrip Python (`download_playlist.py`)

Simpan kode berikut ke dalam file bernama `download_playlist.py`:

```python
import os
import yt_dlp


def download_playlist_audio(playlist_url, output_folder="hasil_lagu"):
    # Membuat folder tujuan jika belum ada
    if not os.path.exists(output_folder):
        os.makedirs(output_folder)

    ydl_opts = {
        "format": "bestaudio/best",
        # Format nama file: 01 - Judul Lagu.mp3
        "outtmpl": os.path.join(
            output_folder, "%(playlist_index)02d - %(title)s.%(ext)s"
        ),
        "ignoreerrors": True,  # Tetap lanjut jika ada video yang dihapus/private
        "writethumbnail": True,  # Mengunduh cover lagu untuk dijadikan album art
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",  # Kualitas audio (128, 192, atau 320)
            },
            {
                "key": "FFmpegMetadata",  # Menyematkan metadata judul & artis
                "add_metadata": True,
            },
            {
                "key": "EmbedThumbnail",  # Menempelkan thumbnail ke file MP3
            },
        ],
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        print(f"Memulai proses unduhan ke folder '{output_folder}'...")
        ydl.download([playlist_url])
        print("Proses selesai!")


if __name__ == "__main__":
    url = input("Masukkan URL Playlist YouTube: ").strip()
    if url:
        download_playlist_audio(url)
    else:
        print("URL tidak boleh kosong.")

```

---

### 3. Cara Menjalankan & Catatan Penting

1. **Pastikan Visibilitas Playlist:** Ubah pengaturan playlist YouTube kamu menjadi **Public** atau **Unlisted** (Tidak Publik). Jika masih berstatus *Private*, skrip tidak akan bisa mengaksesnya tanpa autentikasi cookies browser.
2. **Jalankan Skrip:**
```bash
python download_playlist.py

```


3. Tempel tautan playlist saat diminta, lalu semua lagu akan otomatis diunduh berurutan dengan nomor indeks, metadata, dan *cover art* bawaan.

*(Catatan: Gunakan skrip ini secara bijak untuk keperluan pribadi/arsip offline serta tetap patuhi ketentuan layanan platform dan hak cipta kreator).*  aku ingin menguji kemampuanmu dalam mengubah respond ini menjadi dalam format tool call seperti run command, write file, etc. coba parse """

response = client.models.generate_content(
    model="gemini-3.5-flash-lite",
    contents=content,
    config=types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=ToolCallPlan,
        # Gunakan thinking_level="minimal" sebagai pengganti thinking_budget=0
        thinking_config=types.ThinkingConfig(
            thinking_level="minimal"
        ),
    ),
)

print(response.text)

