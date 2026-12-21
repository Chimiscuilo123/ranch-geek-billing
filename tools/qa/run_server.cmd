@echo off
set RANCHGEEK_HOME=G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa
set PYTHONPATH=G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\Server
cd /d "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa"
"G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\Server\.venv\Scripts\python.exe" -m uvicorn backend.main:app --host 127.0.0.1 --port 8070 --log-level info > "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa\server.out.log" 2> "G:\respaldo\Desktop\PROYECTOS\SistemaCyberCafe-WebView2\_qa\server.err.log"
