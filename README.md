# Tutorial de instalacion - WhatsApp Sound Sticker Bot

Este bot corre en Node.js (usando Baileys y FFmpeg) para generar stickers con `!s` y stickers con sonido con `!ss` desde la carpeta `whatsapp-sound`.

---

## 1. Instalacion en Termux (Android)

1. Actualiza los paquetes e instala `git`, `nodejs` y `ffmpeg`:
```bash
pkg update && pkg upgrade -y
pkg install git nodejs ffmpeg -y

```


2. Clona el repositorio y entra a la carpeta `whatsapp-sound`:
```bash
git clone https://github.com/MotoG72/whatsapp-sound.git
cd whatsapp-sound

```


3. Instala las dependencias del proyecto:
```bash
npm install

```


4. Inicia el bot:
```bash
npm start

```



---

## 2. Instalacion en Windows

1. Instala los requisitos previos:
* Node.js (version LTS): descargalo e instalalo desde `[https://nodejs.org/](https://nodejs.org/)`.
* Git: descargalo e instalalo desde `[https://git-scm.com/](https://git-scm.com/)`.
* FFmpeg: abri PowerShell o CMD y ejecuta:
```powershell
winget install Gyan.FFmpeg

```


(Cerra y volve a abrir la terminal despues de instalarlo para que reconozca `ffmpeg`).


2. Clona el repositorio y entra a la carpeta `whatsapp-sound`:
```powershell
git clone https://github.com/MotoG72/whatsapp-sound.git
cd whatsapp-sound

```


3. Instala las dependencias del proyecto:
```powershell
npm install

```


4. Inicia el bot:
```powershell
npm start

```



---

## 3. Vincular WhatsApp y usar el bot

1. Al correr `npm start`, se mostrara un codigo QR en la consola.
2. En WhatsApp, entra a Dispositivos vinculados -> Vincular un dispositivo y escanea el QR.
3. Una vez conectado, usa `!s` (imagen o video) para stickers comunes o `!ss` (video) para stickers con sonido.
4. Para detener el bot, presiona `Ctrl + C`. La sesion se guarda en `auth_info` para no tener que escanear el QR en futuros inicios.
