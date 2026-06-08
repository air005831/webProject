@echo off
chcp 65001 >nul
title GlowCal AI - 本地伺服器與公網穿透工具
echo =====================================================================
echo           GlowCal AI - 正在啟動本機伺服器與公網穿透...
echo =====================================================================
echo.

:: 偵測是否有安裝 Python
where python >nul 2>nul
if %errorlevel% equ 0 (
    echo [1/2] 偵測到 Python！正在背景啟動網頁伺服器 (Port 8080)...
    start /b python -m http.server 8080 >nul 2>&1
    goto :tunnel
)

:: 偵測是否有安裝 Node.js (npm)
where npm >nul 2>nul
if %errorlevel% equ 0 (
    echo [1/2] 偵測到 Node.js！正在背景啟動 http-server (Port 8080)...
    start /b npx -y http-server -p 8080 >nul 2>&1
    goto :tunnel
)

echo [❌ 錯誤] 您的電腦未安裝 Python 或 Node.js！
echo 無法在本機啟動網頁伺服器。
echo 建議您使用「免電腦開機部署方案 (Vercel / GitHub Pages)」，完全免安裝！
echo.
pause
exit

:tunnel
:: 等待伺服器啟動
timeout /t 2 >nul
echo [2/2] 正在向雲端要求臨時外部連線網址 (localtunnel)...
echo ---------------------------------------------------------------------
echo 💡 【重要安全提示】：
echo 首次在手機上打開產生的網址 (xxxx.loca.lt) 時，頁面會要求輸入：
echo 「Click to Submit your endpoint IP」以進行安全驗證。
echo.
echo 請在此處輸入您電腦的【公網 IP】（即下方的 IP 位址）：
for /f "delims=" %%i in ('curl -s https://ipv4.icanhazip.com') do set PUBLIC_IP=%%i
echo 您目前的公網 IP 為： %PUBLIC_IP%
echo.
echo (您可以先複製此 IP，待會手機瀏覽器打開時貼上，點擊 Submit 即可進入 App！)
echo ---------------------------------------------------------------------
echo.
echo [正在連線中... 請保持此視窗開啟以維持外部連線]
npx localtunnel --port 8080
pause
