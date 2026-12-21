; ============================================================================
;  Ranch-Geek Billing — Instalador único (Inno Setup 6)  ·  BETA 1.0.0
;  Trae Servidor + Administrador Y Cliente. El usuario elige el rol.
;
;  ROL SERVIDOR (todo-en-uno): instala también el launcher de bandeja
;  RanchGeekBilling.exe (raíz de {app}) que arranca Servidor + Administrador y
;  queda en la bandeja manteniendo el servidor. En ese modo se crea UN SOLO
;  acceso principal "Ranch-Geek" (escritorio + menú Inicio) apuntando al
;  launcher; los accesos separados de Servidor/Administrador ya no se crean
;  (queda un "Solo servidor" opcional dentro de la carpeta del menú).
;
;  El launcher se detecta automáticamente: {#LauncherDir}\RanchGeekBilling.exe
;  (onedir) o {#ExesDir}\RanchGeekBilling.exe (exe suelto). Si no está, el
;  instalador compila igual con los accesos clásicos (transición).
;
;  Compilar con:  installer\build_installer.ps1
;  o directo:     ISCC.exe /DAppVersion=1.1.1 installer\RanchGeek.iss
;
;  Salida: installer\build\RanchGeek-Setup-<version>.exe
; ============================================================================

#define AppName        "Ranch-Geek Billing"
#define AppShortName   "RanchGeek"
#define AppPublisher   "Ranch-Geek"
#define AppCopyright   "Copyright (C) 2026 Ranch-Geek"

#ifndef AppVersion
  #define AppVersion "1.1.1"
#endif

; Edición visible de esta tanda: BETA 1.0.0 (reinicio de numeración tras la serie 4.0.x).
#define AppEdition     "beta"

; Nombre VISIBLE (ARP, ventana del instalador, desinstalador): "Ranch-Geek Billing 1.0.0 (beta)".
; AppName sigue sin versión: NO cambia carpeta de menú, AppId ni accesos (upgrade sobre 4.0.8).
#define AppVerNameFull AppName + " " + AppVersion + " (" + AppEdition + ")"

; Carpeta con los onedir de PyInstaller: build\exes\...
; Se puede sobreescribir con /DExesDir=... o, por app, con /DServidorDir=...
; /DAdministradorDir=... /DClienteDir=...  (lo hace build_installer.ps1, que
; detecta el nombre real de cada carpeta: "servidor" o "RanchGeekServidor", etc.)
; Los overrides también se usan para probar el .iss sin los .exe reales.
#ifndef ExesDir
  #define ExesDir "build\exes"
#endif
#ifndef ServidorDir
  #define ServidorDir ExesDir + "\servidor"
#endif
#ifndef AdministradorDir
  #define AdministradorDir ExesDir + "\administrador"
#endif
#ifndef ClienteDir
  #define ClienteDir ExesDir + "\cliente"
#endif
; Launcher todo-en-uno (launcher + bandeja). Se puede sobreescribir con
; /DLauncherDir=...  Normalmente build_installer.ps1 lo detecta igual que los demás.
#ifndef LauncherDir
  #define LauncherDir ExesDir + "\launcher"
#endif

; ── Detección del launcher ──────────────────────────────────────────────────
; Onedir: {LauncherDir}\RanchGeekBilling.exe  |  Sueleto: {ExesDir}\RanchGeekBilling.exe
; Si existe, se activa el modo "acceso único". Si no, todo queda como antes.
#ifexist LauncherDir + "\RanchGeekBilling.exe"
  #define HaveLauncher
#else
  #ifexist ExesDir + "\RanchGeekBilling.exe"
    #define HaveLauncher
    #define LauncherIsSingle
  #endif
#endif

[Setup]
; AppId fijo: permite actualizar/desinstalar la misma instalación en vez de duplicarla
AppId={{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppVerNameFull}
AppPublisher={#AppPublisher}
AppCopyright={#AppCopyright}
VersionInfoVersion={#AppVersion}.0
VersionInfoDescription={#AppName} {#AppVersion} ({#AppEdition}) Setup
VersionInfoCompany={#AppPublisher}
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}

; Se necesitan admin para escribir en Archivos de programa y en HKLM
PrivilegesRequired=admin

; Por defecto Archivos de programa; si el rol es servidor se cambia a C:\RanchGeek
DefaultDirName={code:GetDefaultDir}
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
AllowNoIcons=yes

; La página de selección de componentes de Inno se reemplaza por la página de
; rol (botones excluyentes). Ver [Code].
OutputDir=build
OutputBaseFilename={#AppShortName}-Setup
SetupIconFile=assets\ranchgeek.ico
UninstallDisplayIcon={app}\ranchgeek.ico
UninstallDisplayName={#AppVerNameFull}

Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes

WizardStyle=modern
DisableWelcomePage=no
DisableReadyPage=no
DisableFinishedPage=no

ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

; Cerrar las apps antes de actualizar; no reiniciar la PC
CloseApplications=yes
RestartApplications=no
RestartIfNeededByRun=no

SetupLogging=yes
UsePreviousAppDir=yes

; NOTA IMPORTANTE: no hay sección [Types] a propósito.
; Si se declaran Types "fijos", Inno aplica el tipo por defecto y PISA el parámetro
; /COMPONENTS= de la línea de comandos (comprobado: con Types, /COMPONENTS=cliente
; instalaba igual el rol servidor). Sin Types, /COMPONENTS= funciona y la selección
; interactiva la hace la página de rol con WizardSelectComponents().
; Consecuencia: /TYPES= ya no se usa; el rol se pasa con /COMPONENTS=.

[Messages]
; Título de la ventana del instalador con la marca beta (AppName sigue sin versión).
SetupWindowTitle={#AppVerNameFull} - Instalación

[Components]
Name: "servidor"; Description: "Servidor y Administrador — API de facturación + panel del operador"
Name: "caja";     Description: "Caja adicional — sólo Administrador/POS, conectada al servidor"
Name: "cliente";  Description: "Cliente — lockscreen y panel de la PC del ciber"

[Files]
; ── Servidor + Administrador (mismo componente: van juntos en la máquina del local)
Source: "{#ServidorDir}\*";      DestDir: "{app}\Servidor";      Excludes: "logs\*"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: servidor
Source: "{#AdministradorDir}\*"; DestDir: "{app}\Administrador"; Excludes: "logs\*,.ranchgeek-webview\*"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: servidor caja

; ── Launcher todo-en-uno: arranca Servidor + Administrador y queda en bandeja.
;    Se instala en la RAÍZ de {app}: RanchGeekBilling.exe + su _internal (_MEIPASS)
;    + el .ico. NOTA: el onedir del launcher también trae copias de Servidor\ y
;    Administrador\ (para uso portable); acá NO se copian para evitar duplicar
;    ~335 MB y para que el server/admin instalado sea el de build\exes (versión
;    más nueva). El launcher resuelve los exes hermanos en {app}\Servidor y
;    {app}\Administrador, que instalan las líneas de arriba.
#ifdef HaveLauncher
  #ifdef LauncherIsSingle
Source: "{#ExesDir}\RanchGeekBilling.exe"; DestDir: "{app}"; Flags: ignoreversion; Components: servidor
  #else
Source: "{#LauncherDir}\RanchGeekBilling.exe"; DestDir: "{app}"; Flags: ignoreversion; Components: servidor
Source: "{#LauncherDir}\_internal\*";        DestDir: "{app}\_internal"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: servidor
Source: "{#LauncherDir}\*.ico";              DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist; Components: servidor
Source: "{#LauncherDir}\*.json";             DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist; Components: servidor
Source: "{#LauncherDir}\*.ini";              DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist; Components: servidor
  #endif
#endif

; ── Cliente (cada PC del ciber)
Source: "{#ClienteDir}\*";       DestDir: "{app}\Cliente";       Excludes: "logs\*,.ranchgeek-webview\*"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: cliente
Source: "client_update.ps1";     DestDir: "{app}\Cliente";       Flags: ignoreversion; Components: cliente
Source: "assets\RESTAURAR_SHELL.bat"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\RESTAURAR_USERINIT.bat"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\REPARAR_CLIENTE.bat"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "..\Server\REINICIAR_SERVIDOR.bat"; DestDir: "{app}\Servidor"; Flags: ignoreversion; Components: servidor
Source: "assets\RanchGeekBoot.exe"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\RESTAURAR_SHELL.bat"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\BRAND_BOOT.ps1"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\AUTOLOGON_REMOVE.ps1"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\AUTOLOGON_INSTALL.ps1"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\USERINIT_RESTORE.ps1"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\USERINIT_INSTALL.ps1"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "..\Cliente\ui\menu\media\branding\logo-ranch-geek.png"; DestDir: "{app}\Boot"; DestName: "brand.png"; Flags: ignoreversion; Components: cliente
Source: "assets\start_kiosk.cmd";      DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\REPARAR_WINDOWS.bat";  DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\DIAGNOSTICO.bat"; DestDir: "{app}\Cliente"; Flags: ignoreversion; Components: cliente
Source: "assets\start_kiosk.cmd";       DestDir: "{app}\Boot"; Flags: ignoreversion; Components: cliente

; ── Icono para el desinstalador y el menú
Source: "assets\ranchgeek.ico";       DestDir: "{app}";               Flags: ignoreversion
Source: "assets\ranchgeek-codesign.cer"; DestDir: "{app}";            Flags: ignoreversion
Source: "assets\INSTALAR_CERTIFICADO.bat"; DestDir: "{app}";          Flags: ignoreversion

[Dirs]
; Carpetas donde las apps escriben en tiempo de ejecución (logs, base, avatares).
; Se dan permisos de modificación a Usuarios para que un operador no-admin pueda
; escribir logs aunque la instalación quede en Archivos de programa.
Name: "{app}\Servidor";           Permissions: users-modify; Components: servidor
Name: "{app}\Servidor\logs";      Permissions: users-modify; Components: servidor
Name: "{app}\Servidor\backups";   Permissions: users-modify; Components: servidor
Name: "{app}\Servidor\static\avatars\public"; Permissions: users-modify; Components: servidor
Name: "{app}\Servidor\static\avatars\users"; Permissions: users-modify; Components: servidor
Name: "{app}\Administrador\logs"; Permissions: users-modify; Components: servidor caja
Name: "{app}";                    Permissions: users-modify; Components: caja
Name: "{app}\Cliente\logs";       Permissions: users-modify; Components: cliente
Name: "{app}\Boot"; Permissions: users-modify; Components: cliente
#ifdef HaveLauncher
; Carpeta de logs del launcher de bandeja (si la usa en tiempo de ejecución)
Name: "{app}\logs";               Permissions: users-modify; Components: servidor
#endif

[Tasks]
Name: "desktopicon"; Description: "Crear accesos directos en el Escritorio"; GroupDescription: "Accesos directos:"; Flags: checkedonce; Components: servidor caja
Name: "certificado"; Description: "Instalar el certificado de confianza de Ranch-Geek (recomendado)"; GroupDescription: "Firma digital:"; Flags: checkedonce
#ifdef HaveLauncher
; Arranque automático con Windows apuntando al LAUNCHER (no al servidor suelto).
; Opcional y desmarcado: no cambia el comportamiento por defecto.
Name: "autostartlauncher"; Description: "Iniciar Ranch-Geek con Windows (queda en la bandeja)"; GroupDescription: "Inicio automático:"; Flags: unchecked; Components: servidor
Name: "autostartclient"; Description: "Iniciar el cliente con Windows y volver a abrirlo si se cierra"; GroupDescription: "Inicio automático:"; Flags: checkedonce; Components: cliente
Name: "autologon"; Description: "Entrar solos a Windows con una cuenta del cliente (sin pedir contraseña)"; GroupDescription: "Inicio automático:"; Flags: unchecked; Components: cliente
#endif

[Icons]
; ── Menú Inicio
#ifdef HaveLauncher
; Acceso PRINCIPAL único: launcher todo-en-uno (servidor + administrador + bandeja)
Name: "{group}\Ranch-Geek";               Filename: "{app}\RanchGeekBilling.exe"; WorkingDir: "{app}"; Components: servidor; Comment: "Abre el sistema (servidor + administrador)"; IconFilename: "{app}\ranchgeek.ico"
; Arranque automático OPCIONAL (tarea desmarcada): acceso para todos los usuarios en la carpeta Inicio (lo quita el desinstalador).
Name: "{commonstartup}\Ranch-Geek";       Filename: "{app}\RanchGeekBilling.exe"; WorkingDir: "{app}"; Components: servidor; Tasks: autostartlauncher; Comment: "Inicia Ranch-Geek con Windows (bandeja)"; IconFilename: "{app}\ranchgeek.ico"
; Acceso corto opcional solo para arrancar la API sin el panel (dentro del menú, no en el escritorio)
Name: "{group}\Ranch-Geek · Solo servidor"; Filename: "{app}\Servidor\RanchGeekServidor.exe"; WorkingDir: "{app}\Servidor"; Components: servidor; Comment: "Solo la API de facturación (sin administrador)"; IconFilename: "{app}\ranchgeek.ico"
#else
Name: "{group}\Ranch-Geek Servidor";      Filename: "{app}\Servidor\RanchGeekServidor.exe";           WorkingDir: "{app}\Servidor";      Components: servidor; Comment: "API de facturación (cerrar esta ventana apaga el servidor)"
Name: "{group}\Ranch-Geek Administrador"; Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; WorkingDir: "{app}\Administrador"; Components: servidor; Comment: "Panel del operador"
#endif
Name: "{group}\Ranch-Geek Cliente";       Filename: "{app}\Cliente\RanchGeekCliente.exe";             WorkingDir: "{app}\Cliente";       Components: cliente;  Comment: "Lockscreen y panel del cliente"
Name: "{group}\Ranch-Geek Caja";           Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; WorkingDir: "{app}\Administrador"; Components: caja;     Comment: "Administrador/POS conectado al servidor (multi-caja)"
Name: "{group}\Desinstalar {#AppName}";   Filename: "{uninstallexe}"

; ── Escritorio
#ifdef HaveLauncher
; UN SOLO acceso en el escritorio: "Ranch-Geek" → launcher
Name: "{commondesktop}\Ranch-Geek"; Filename: "{app}\RanchGeekBilling.exe"; WorkingDir: "{app}"; Components: servidor; Tasks: desktopicon; Comment: "Abre el sistema (servidor + administrador)"; IconFilename: "{app}\ranchgeek.ico"
#else
Name: "{commondesktop}\Ranch-Geek Servidor";      Filename: "{app}\Servidor\RanchGeekServidor.exe";           WorkingDir: "{app}\Servidor";      Components: servidor; Tasks: desktopicon
Name: "{commondesktop}\Ranch-Geek Administrador"; Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; WorkingDir: "{app}\Administrador"; Components: servidor; Tasks: desktopicon
#endif
Name: "{commondesktop}\Ranch-Geek Caja";           Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; WorkingDir: "{app}\Administrador"; Components: caja;     Tasks: desktopicon

[Run]
; Certificado de confianza: el setup (elevado) lo instala en las tiendas de la
; máquina para que Windows muestre "Ranch-Geek" como editor y no "Unknown".
Filename: "{sys}\certutil.exe"; Parameters: "-addstore -f Root ""{app}\ranchgeek-codesign.cer"""; StatusMsg: "Instalando certificado de confianza (raíz)..."; Flags: runhidden waituntilterminated; Tasks: certificado
Filename: "{sys}\certutil.exe"; Parameters: "-addstore -f TrustedPublisher ""{app}\ranchgeek-codesign.cer"""; StatusMsg: "Instalando certificado de confianza (editor)..."; Flags: runhidden waituntilterminated; Tasks: certificado
; Sin estas reglas de firewall los clientes de la red NO pueden conectarse al
; servidor (Windows bloquea la entrada por defecto) y el monitor del cliente
; tampoco puede reportar hardware. Se crean para todos los perfiles.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Servidor (TCP 8060)"""; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Servidor (TCP 8060)"" dir=in action=allow protocol=TCP localport=8060 profile=any"; StatusMsg: "Habilitando el puerto 8060 en el firewall..."; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Servidor (UDP 34290)"""; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Servidor (UDP 34290)"" dir=in action=allow protocol=UDP localport=34290 profile=any"; StatusMsg: "Habilitando el beacon (UDP 34290)..."; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Admin (TCP 8765)"""; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Admin (TCP 8765)"" dir=in action=allow protocol=TCP localport=8765 profile=any"; StatusMsg: "Habilitando el panel en LAN (TCP 8765)..."; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Monitor (TCP 10099)"""; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Monitor (TCP 10099)"" dir=in action=allow protocol=TCP localport=10099 profile=any"; StatusMsg: "Habilitando el puerto 10099 en el firewall..."; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Servidor (programa)"""; Flags: runhidden waituntilterminated; Components: servidor caja
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Servidor (programa)"" dir=in action=allow program=""{app}\Servidor\RanchGeekServidor.exe"" enable=yes profile=any"; Flags: runhidden waituntilterminated; Components: servidor caja
; Vista previa del cliente: el administrador pide /frame al puerto 9987 de la PC.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Cliente (vista previa 9987)"""; Flags: runhidden waituntilterminated; Components: cliente
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Cliente (vista previa 9987)"" dir=in action=allow protocol=TCP localport=9987 profile=any"; StatusMsg: "Habilitando la vista previa (TCP 9987)..."; Flags: runhidden waituntilterminated; Components: cliente
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Ranch-Geek Cliente (programa)"""; Flags: runhidden waituntilterminated; Components: cliente
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Ranch-Geek Cliente (programa)"" dir=in action=allow program=""{app}\Cliente\RanchGeekCliente.exe"" enable=yes profile=any"; Flags: runhidden waituntilterminated; Components: cliente
; El servidor queda marcado por defecto; el resto no.
#ifdef HaveLauncher
; Postinstalación: abre el launcher (servidor + administrador en bandeja).
Filename: "{app}\RanchGeekBilling.exe";                     Description: "Abrir Ranch-Geek ahora (servidor + administrador en bandeja)"; Flags: nowait postinstall skipifsilent; Components: servidor
#else
Filename: "{app}\Servidor\RanchGeekServidor.exe";           Description: "Iniciar el servidor ahora";                          Flags: nowait postinstall skipifsilent; Components: servidor
Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; Description: "Abrir el administrador ahora";                       Flags: nowait postinstall skipifsilent unchecked; Components: servidor
#endif
Filename: "{app}\Cliente\RanchGeekCliente.exe";             Description: "Abrir el cliente ahora (al abrirlo te pide la IP del servidor)"; Flags: nowait postinstall skipifsilent unchecked; Components: cliente
Filename: "{app}\Administrador\RanchGeekAdministrador.exe"; Description: "Abrir el administrador de esta caja ahora"; Flags: nowait postinstall skipifsilent unchecked; Components: caja

[Registry]
Root: HKLM; Subkey: "Software\Ranch-Geek\Billing"; ValueType: string; ValueName: "InstallPath"; ValueData: "{app}";      Flags: uninsdeletekey
Root: HKLM; Subkey: "Software\Ranch-Geek\Billing"; ValueType: string; ValueName: "Version";     ValueData: "{#AppVersion}"; Flags: uninsdeletekey
; Arranque automático del cliente (sin tocar el shell de Windows: Explorer y barra de tareas siguen normales).
Root: HKLM; Subkey: "SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run"; ValueType: string; ValueName: "RanchGeekClienteStartup"; ValueData: """{app}\Cliente\RanchGeekCliente.exe"" --watchdog"; Flags: uninsdeletevalue; Tasks: autostartclient; Components: cliente
Root: HKLM; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "RanchGeekClienteStartup"; Flags: uninsdeletevalue; Tasks: autostartclient; Components: cliente
Root: HKLM; Subkey: "Software\Ranch-Geek\Billing"; ValueType: string; ValueName: "Role";        ValueData: "{code:GetRoleName}"; Flags: uninsdeletekey
; Sin mensajes de estado: Windows no muestra "Bienvenido / Administrador cargando" y pasa directo a nuestra pantalla.
#ifdef HaveLauncher
; Arranque automático OPCIONAL (tarea desmarcada): apunta al launcher todo-en-uno.
; (El arranque automático opcional se crea como acceso en {commonstartup}; ver [Icons].)
#endif

[UninstallRun]
; Nunca dejar Windows sin Explorer al desinstalar el cliente.
Filename: "{sys}\reg.exe"; Parameters: "add ""HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"" /v Shell /t REG_SZ /d explorer.exe /f"; Flags: runhidden; RunOnceId: "RestoreShell"
Filename: "{sys}\reg.exe"; Parameters: "add ""HKCU\Software\Microsoft\Windows\CurrentVersion\Policies\System"" /v DisableTaskMgr /t REG_DWORD /d 0 /f"; Flags: runhidden; RunOnceId: "RestoreTaskMgr"
Filename: "{sys}\reg.exe"; Parameters: "add ""HKCU\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"" /v NoWinKeys /t REG_DWORD /d 0 /f"; Flags: runhidden; RunOnceId: "RestoreWinKeys"
Filename: "{sys}\schtasks.exe"; Parameters: "/delete /tn ""RanchGeek Reparar Shell"" /f"; Flags: runhidden; RunOnceId: "RemoveShellGuard"
Filename: "{sys}\net.exe"; Parameters: "share RanchGeekCliente /delete"; Flags: runhidden; RunOnceId: "RemoveShare"

[InstallDelete]
; Limpiar recursos de ejemplo que ya no forman parte del producto.
Type: filesandordirs; Name: "{app}\Servidor\assets\Codigos\Pokemon"
Type: filesandordirs; Name: "{app}\Servidor\assets\images\avatars"

[UninstallDelete]
; Solo lo que genera el propio instalador/ejecución. La base de datos se pregunta
; aparte en CurUninstallStepChanged (no se borra sin confirmación).
Type: filesandordirs; Name: "{app}\Servidor\assets\Codigos\Pokemon"
Type: filesandordirs; Name: "{app}\Servidor\assets\images\avatars"
Type: files;          Name: "{app}\Servidor\setup.json"
Type: filesandordirs; Name: "{app}\Servidor\logs"
Type: filesandordirs; Name: "{app}\Administrador\logs"
Type: filesandordirs; Name: "{app}\Cliente\logs"
Type: dirifempty;     Name: "{app}\Servidor"
Type: dirifempty;     Name: "{app}\Administrador"
Type: dirifempty;     Name: "{app}\Cliente"
Type: dirifempty;     Name: "{app}"
#ifdef HaveLauncher
; Launcher: logs propios y accesos clásicos que hayan quedado de una instalación
; anterior (al unificar en "Ranch-Geek" ya no se crean).
Type: filesandordirs; Name: "{app}\logs"
Type: files;          Name: "{group}\Ranch-Geek Servidor.lnk"
Type: files;          Name: "{group}\Ranch-Geek Administrador.lnk"
Type: files;          Name: "{group}\Ranch-Geek · Solo servidor.lnk"
Type: files;          Name: "{group}\Ranch-Geek Caja.lnk"
Type: files;          Name: "{commondesktop}\Ranch-Geek Servidor.lnk"
Type: files;          Name: "{commondesktop}\Ranch-Geek Administrador.lnk"
Type: files;          Name: "{commondesktop}\Ranch-Geek Cliente.lnk"
Type: files;          Name: "{commondesktop}\Ranch-Geek Caja.lnk"
#endif

[Code]
{ ==========================================================================
  Constantes / estado
  ========================================================================== }
const
  SERVER_DEFAULT_DIR = 'C:\RanchGeek';
  CASH_DEFAULT_DIR   = 'C:\RanchGeekCaja';
  CLIENT_DEFAULT_DIR = 'C:\RanchGeekCliente';

var
  RolePage:   TWizardPage;
  MaintenancePage: TWizardPage;
  RadMaintainModify, RadMaintainRepair, RadMaintainRemove: TNewRadioButton;
  ConfigPage: TWizardPage;
  CajaPage:   TWizardPage;
  ClientPage: TWizardPage;
  RadServidor, RadCliente, RadCaja: TNewRadioButton;
  EdLocal, EdTarifa, EdUsuario, EdPass, EdPass2: TNewEdit;
  EdCajaServer, EdCajaNombre, EdCajaSector: TNewEdit;
  EdClientServer: TNewEdit;
  EdCajaLocalNombre: TNewEdit;
  EdCajaLocalSector: TNewEdit;
  CbMoneda: TNewComboBox;
  LblError, LblCajaError, LblClientError: TNewStaticText;

  { Valores efectivos de configuración. En modo silencioso salen de la línea de
    comandos; en modo interactivo, de la página de configuración. }
  gLocal:        String;
  gCurrencyCode: String;
  gCurrencySym:  String;
  gRate:         String;
  gAdminUser:    String;
  gAdminPass:    String;
  gCajaServer:   String;
  gCajaNombre:   String;
  gCajaSector:   String;
  gClientServer: String;
  gCajaLocalNombre: String;
  gCajaLocalSector: String;
  gRepairMode: Boolean;
  gExistingRole: String;
  gExistingDir: String;
  gMaintenanceMode: String;

{ ==========================================================================
  Utilidades de línea de comandos
  ========================================================================== }

{ Reemplaza un carácter por otro en todo el string. }
function ReplaceChar(const S: String; const FromCh, ToCh: Char): String;
var
  i: Integer;
begin
  Result := '';
  for i := 1 to Length(S) do
    if S[i] = FromCh then
      Result := Result + ToCh
    else
      Result := Result + S[i];
end;

{ Quita las comillas dobles (para /COMPONENTS="servidor"). }
function StripDoubleQuotes(const S: String): String;
var
  i: Integer;
begin
  Result := '';
  for i := 1 to Length(S) do
    if S[i] <> '"' then
      Result := Result + S[i];
end;

{ Devuelve el valor de un parámetro /NOMBRE=valor o /NOMBRE valor. }
function CmdValue(const Name: String): String;
var
  i, p: Integer;
  s, n: String;
begin
  Result := '';
  n := Uppercase(Name);
  for i := 1 to ParamCount do
  begin
    s := ParamStr(i);
    if (Length(s) > 1) and (s[1] = '/') then
    begin
      s := Copy(s, 2, Length(s) - 1);
      p := Pos('=', s);
      if p > 0 then
      begin
        if Uppercase(Copy(s, 1, p - 1)) = n then
        begin
          Result := Copy(s, p + 1, Length(s) - p);
          Exit;
        end;
      end
      else if Uppercase(s) = n then
      begin
        if i < ParamCount then
          Result := ParamStr(i + 1);
        Exit;
      end;
    end;
  end;
end;

function CmdDefault(const Name, Def: String): String;
begin
  Result := CmdValue(Name);
  if Trim(Result) = '' then
    Result := Def;
end;

{ Rol pedido por /COMPONENTS="servidor" | "cliente" (vacío si no vino). }
function CmdRole: String;
var
  c: String;
begin
  Result := '';
  c := Lowercase(StripDoubleQuotes(CmdValue('COMPONENTS')));
  if Pos('servidor', c) > 0 then
    Result := 'servidor'
  else if Pos('caja', c) > 0 then
    Result := 'caja'
  else if Pos('cliente', c) > 0 then
    Result := 'cliente';
end;

{ ==========================================================================
  Defaults de configuración
  ========================================================================== }

function GetUserDefaultLCID: DWORD; external 'GetUserDefaultLCID@kernel32.dll stdcall';

{ País/región del Windows → moneda inicial. El usuario puede cambiarla en la
  página de configuración o con /CURRENCY=... en modo silencioso. }
function CurrencyForLCID(LCID: DWORD): String;
var
  lang: DWORD;
begin
  lang := LCID and $3FF;
  case LCID of
    $080A: Result := 'MXN';
    $040A, $0C0A: Result := 'EUR';
    $100A: Result := 'GTQ';
    $140A: Result := 'CRC';
    $1C0A: Result := 'DOP';
    $240A: Result := 'COP';
    $280A: Result := 'PEN';
    $2C0A: Result := 'ARS';
    $300A: Result := 'USD';
    $340A: Result := 'CLP';
    $380A: Result := 'UYU';
    $3C0A: Result := 'PYG';
    $400A: Result := 'BOB';
    $440A: Result := 'USD';
    $480A: Result := 'HNL';
    $4C0A: Result := 'NIO';
    $0409: Result := 'USD';
    $0809: Result := 'GBP';
    $0C09: Result := 'AUD';
    $1009: Result := 'CAD';
    $1409: Result := 'NZD';
    $0407, $040C, $0410, $0413, $040B, $0408, $041B, $0424,
    $0425, $0426, $0427, $041A, $0816: Result := 'EUR';
    $0416: Result := 'BRL';
    $0411: Result := 'JPY';
    $0412: Result := 'KRW';
    $0804: Result := 'CNY';
    $0404: Result := 'TWD';
    $0419: Result := 'RUB';
    $041E: Result := 'THB';
    $0421: Result := 'IDR';
    $043E: Result := 'MYR';
    $040D: Result := 'ILS';
    $0401: Result := 'SAR';
    $041F: Result := 'TRY';
    $0439: Result := 'INR';
    $0405: Result := 'CZK';
    $0415: Result := 'PLN';
    $041D: Result := 'SEK';
    $0414: Result := 'NOK';
    $0406: Result := 'DKK';
    $040E: Result := 'HUF';
    $0418: Result := 'RON';
    $0402: Result := 'BGN';
    $0422: Result := 'UAH';
  else
    case lang of
      $0A: Result := 'MXN';   { español sin país listado: México }
      $09: Result := 'USD';
      $0C: Result := 'EUR';
      $07: Result := 'EUR';
      $10: Result := 'EUR';
      $11: Result := 'JPY';
      $12: Result := 'KRW';
      $04: Result := 'CNY';
      $16: Result := 'BRL';
      $19: Result := 'RUB';
      $1F: Result := 'TRY';
      $39: Result := 'INR';
    else
      Result := 'USD';
    end;
  end;
end;

function DefaultCurrencyFromRegion: String;
begin
  Result := CurrencyForLCID(GetUserDefaultLCID);
end;

function CurrencySymbolFor(const Code: String): String;
begin
  if Code = 'USD' then Result := 'US$'
  else if Code = 'EUR' then Result := '€'
  else if Code = 'GBP' then Result := '£'
  else if Code = 'BRL' then Result := 'R$'
  else if Code = 'CAD' then Result := 'C$'
  else if Code = 'AUD' then Result := 'A$'
  else if Code = 'NZD' then Result := 'NZ$'
  else if Code = 'PEN' then Result := 'S/.'
  else if Code = 'BOB' then Result := 'Bs'
  else if Code = 'GTQ' then Result := 'Q'
  else if Code = 'CRC' then Result := '₡'
  else if Code = 'DOP' then Result := 'RD$'
  else if Code = 'PYG' then Result := '₲'
  else if Code = 'UYU' then Result := '$U'
  else if Code = 'HNL' then Result := 'L'
  else if Code = 'NIO' then Result := 'C$'
  else if Code = 'PHP' then Result := '₱'
  else if Code = 'RUB' then Result := '₽'
  else if Code = 'INR' then Result := '₹'
  else if Code = 'JPY' then Result := '¥'
  else if Code = 'CNY' then Result := '¥'
  else if Code = 'KRW' then Result := '₩'
  else if Code = 'TWD' then Result := 'NT$'
  else if Code = 'THB' then Result := '฿'
  else if Code = 'IDR' then Result := 'Rp'
  else if Code = 'MYR' then Result := 'RM'
  else if Code = 'ILS' then Result := '₪'
  else if Code = 'SAR' then Result := '﷼'
  else if Code = 'TRY' then Result := '₺'
  else if Code = 'CZK' then Result := 'Kč'
  else if Code = 'PLN' then Result := 'zł'
  else if Code = 'SEK' then Result := 'kr'
  else if Code = 'NOK' then Result := 'kr'
  else if Code = 'DKK' then Result := 'kr'
  else if Code = 'HUF' then Result := 'Ft'
  else if Code = 'RON' then Result := 'lei'
  else if Code = 'BGN' then Result := 'лв'
  else if Code = 'UAH' then Result := '₴'
  else Result := '$';
end;

function CurrencyIndexFor(Code: String): Integer;
var
  c: String;
begin
  c := Uppercase(Trim(Code));
  if c = 'ARS' then Result := 0
  else if c = 'MXN' then Result := 1
  else if c = 'USD' then Result := 2
  else if c = 'EUR' then Result := 3
  else if c = 'COP' then Result := 4
  else if c = 'CLP' then Result := 5
  else if c = 'PEN' then Result := 6
  else if c = 'BOB' then Result := 7
  else if c = 'BRL' then Result := 8
  else if c = 'GBP' then Result := 9
  else if c = 'CAD' then Result := 10
  else if c = 'AUD' then Result := 11
  else if c = 'NZD' then Result := 12
  else if c = 'GTQ' then Result := 13
  else if c = 'CRC' then Result := 14
  else if c = 'DOP' then Result := 15
  else if c = 'PYG' then Result := 16
  else if c = 'UYU' then Result := 17
  else if c = 'HNL' then Result := 18
  else if c = 'NIO' then Result := 19
  else if c = 'PHP' then Result := 20
  else if c = 'RUB' then Result := 21
  else if c = 'INR' then Result := 22
  else if c = 'JPY' then Result := 23
  else if c = 'CNY' then Result := 24
  else if c = 'KRW' then Result := 25
  else if c = 'TWD' then Result := 26
  else if c = 'THB' then Result := 27
  else if c = 'IDR' then Result := 28
  else if c = 'MYR' then Result := 29
  else if c = 'ILS' then Result := 30
  else if c = 'SAR' then Result := 31
  else if c = 'TRY' then Result := 32
  else if c = 'CZK' then Result := 33
  else if c = 'PLN' then Result := 34
  else if c = 'SEK' then Result := 35
  else if c = 'NOK' then Result := 36
  else if c = 'DKK' then Result := 37
  else if c = 'HUF' then Result := 38
  else if c = 'RON' then Result := 39
  else if c = 'BGN' then Result := 40
  else if c = 'UAH' then Result := 41
  else Result := 0;
end;

function CurrencyCodeAt(Index: Integer): String;
begin
  case Index of
    0: Result := 'ARS';
    1: Result := 'MXN';
    2: Result := 'USD';
    3: Result := 'EUR';
    4: Result := 'COP';
    5: Result := 'CLP';
    6: Result := 'PEN';
    7: Result := 'BOB';
    8: Result := 'BRL';
    9: Result := 'GBP';
    10: Result := 'CAD';
    11: Result := 'AUD';
    12: Result := 'NZD';
    13: Result := 'GTQ';
    14: Result := 'CRC';
    15: Result := 'DOP';
    16: Result := 'PYG';
    17: Result := 'UYU';
    18: Result := 'HNL';
    19: Result := 'NIO';
    20: Result := 'PHP';
    21: Result := 'RUB';
    22: Result := 'INR';
    23: Result := 'JPY';
    24: Result := 'CNY';
    25: Result := 'KRW';
    26: Result := 'TWD';
    27: Result := 'THB';
    28: Result := 'IDR';
    29: Result := 'MYR';
    30: Result := 'ILS';
    31: Result := 'SAR';
    32: Result := 'TRY';
    33: Result := 'CZK';
    34: Result := 'PLN';
    35: Result := 'SEK';
    36: Result := 'NOK';
    37: Result := 'DKK';
    38: Result := 'HUF';
    39: Result := 'RON';
    40: Result := 'BGN';
    41: Result := 'UAH';
  else
    Result := 'ARS';
  end;
end;

{ Tarifa inicial razonable según la moneda (no 1500 en México). }
function DefaultRateForCurrency(const Code: String): String;
begin
  if Code = 'MXN' then Result := '30'
  else if Code = 'USD' then Result := '3'
  else if Code = 'EUR' then Result := '3'
  else if Code = 'GBP' then Result := '3'
  else if Code = 'CAD' then Result := '4'
  else if Code = 'AUD' then Result := '4'
  else if Code = 'NZD' then Result := '4'
  else if Code = 'ARS' then Result := '1500'
  else if Code = 'CLP' then Result := '3000'
  else if Code = 'COP' then Result := '5000'
  else if Code = 'PEN' then Result := '5'
  else if Code = 'BOB' then Result := '10'
  else if Code = 'BRL' then Result := '10'
  else if Code = 'GTQ' then Result := '20'
  else if Code = 'CRC' then Result := '1500'
  else if Code = 'DOP' then Result := '100'
  else if Code = 'PYG' then Result := '20000'
  else if Code = 'UYU' then Result := '100'
  else if Code = 'HNL' then Result := '50'
  else if Code = 'NIO' then Result := '50'
  else if Code = 'PHP' then Result := '50'
  else if Code = 'RUB' then Result := '200'
  else if Code = 'INR' then Result := '30'
  else if Code = 'JPY' then Result := '300'
  else if Code = 'CNY' then Result := '10'
  else Result := '30';
end;

procedure ResetConfigDefaults;
begin
  gLocal        := CmdDefault('LOCALNAME', 'Ranch-Geek');
  gCurrencyCode := Uppercase(CmdDefault('CURRENCY', DefaultCurrencyFromRegion));
  gCurrencySym  := CurrencySymbolFor(gCurrencyCode);
  gRate         := CmdDefault('RATE', DefaultRateForCurrency(gCurrencyCode));
  gAdminUser    := CmdDefault('ADMINUSER', 'admin');
  gAdminPass    := CmdValue('ADMINPASS');
  gCajaServer   := CmdDefault('SERVER', CmdDefault('CAJASERVER', ''));
  gClientServer := CmdDefault('CLIENTSERVER', CmdDefault('SERVER', ''));
  gCajaNombre   := CmdDefault('CASHNAME', 'CAJA 1');
  gCajaSector   := CmdDefault('CASHSECTOR', 'PISO 1');
  gCajaLocalNombre := CmdDefault('CASHNAME', 'CAJA 1');
  gCajaLocalSector := CmdDefault('CASHSECTOR', '');
end;

{ ==========================================================================
  Rol
  ========================================================================== }

function RoleIsServer: Boolean;
begin
  if WizardSilent then
    Result := (CmdRole = 'servidor') or WizardIsComponentSelected('servidor')
  else
    Result := (RadServidor <> nil) and RadServidor.Checked;
end;

function RoleIsCaja: Boolean;
begin
  if WizardSilent then
    Result := (CmdRole = 'caja') or WizardIsComponentSelected('caja')
  else
    Result := (RadCaja <> nil) and RadCaja.Checked;
end;

function RoleIsClient: Boolean;
begin
  if WizardSilent then
    Result := (CmdRole = 'cliente') or WizardIsComponentSelected('cliente')
  else
    Result := (RadCliente <> nil) and RadCliente.Checked;
end;

function RoleFromFiles(const Dir: String): String;
var
  hasClient, hasServer: Boolean;
begin
  Result := '';
  if Dir = '' then
    Exit;
  hasClient := FileExists(AddBackslash(Dir) + 'Cliente\RanchGeekCliente.exe');
  hasServer := FileExists(AddBackslash(Dir) + 'Servidor\RanchGeekServidor.exe') or
               FileExists(AddBackslash(Dir) + 'Administrador\RanchGeekAdministrador.exe');
  if hasClient and (not hasServer) then
    Result := 'Cliente'
  else if hasServer and (not hasClient) then
    Result := 'Servidor y Administrador';
end;

function HasClientMarker: Boolean;
var
  value: String;
begin
  RegQueryStringValue(HKEY_LOCAL_MACHINE, 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run', 'RanchGeekClienteStartup', Value);
  Result := Value <> '';
  if not Result then
    Result := RegQueryStringValue(HKCU,
      'Software\Microsoft\Windows\CurrentVersion\Run',
      'RanchGeekClienteWeb', value);
end;

{ Resuelve la constante "code:" de [Registry]: nombre legible del rol. }
function GetRoleName(Param: String): String;
begin
  if RoleIsServer then
    Result := 'Servidor y Administrador'
  else if RoleIsCaja then
    Result := 'Caja adicional (Administrador/POS)'
  else
    Result := 'Cliente';
end;

{ Resuelve la constante "code:" de DefaultDirName. }
function GetDefaultDir(Param: String): String;
begin
  if CmdRole = 'servidor' then
    Result := SERVER_DEFAULT_DIR
  else if CmdRole = 'caja' then
    Result := CASH_DEFAULT_DIR
  else if CmdRole = 'cliente' then
    Result := CLIENT_DEFAULT_DIR
  else
    { Interactivo: se arranca mostrando Archivos de programa; al elegir
      "Servidor" en la página de rol se reescribe a C:\RanchGeek. }
    Result := ExpandConstant('{commonpf}\RanchGeek');
end;

{ True si D es una de las dos carpetas por defecto (o sea, el usuario no la cambió). }
function IsKnownDefaultDir(const D: String): Boolean;
var
  pf: String;
begin
  pf := ExpandConstant('{commonpf}\RanchGeek');
  Result := (CompareText(D, SERVER_DEFAULT_DIR) = 0) or
            (CompareText(D, CASH_DEFAULT_DIR) = 0) or
            (CompareText(D, CLIENT_DEFAULT_DIR) = 0) or
            (CompareText(D, pf) = 0);
end;

{ ==========================================================================
  Validaciones
  ========================================================================== }

function ValidLocalName(const S: String): Boolean;
begin
  Result := (Length(Trim(S)) >= 2) and (Length(Trim(S)) <= 40);
end;

function ValidRate(const S: String): Boolean;
var
  t: String;
  i, digits, seps, nonZero: Integer;
begin
  Result := False;
  t := Trim(S);
  if t = '' then
    Exit;

  digits := 0;
  seps := 0;
  nonZero := 0;
  for i := 1 to Length(t) do
  begin
    if (t[i] >= '0') and (t[i] <= '9') then
    begin
      Inc(digits);
      if t[i] <> '0' then
        Inc(nonZero);
    end
    else if (t[i] = '.') or (t[i] = ',') then
    begin
      Inc(seps);
      if seps > 1 then
        Exit
      else if i = 1 then
        Exit;
    end
    else
      Exit;  { letras, signos, espacios: inválido }
  end;

  { Debe tener dígitos y ser estrictamente mayor que 0. }
  Result := (digits > 0) and (nonZero > 0);
end;

function ValidUser(const S: String): Boolean;
begin
  Result := (Length(Trim(S)) >= 3) and (Length(Trim(S)) <= 20);
end;

function ValidPass(const S: String): Boolean;
begin
  Result := Length(S) >= 4;
end;

{ ==========================================================================
  JSON
  ========================================================================== }

function HexDigit(n: Integer): Char;
begin
  if n < 10 then
    Result := Chr(Ord('0') + n)
  else
    Result := Chr(Ord('a') + n - 10);
end;

{ 4 dígitos hex en minúsculas, sin depender de IntToHex. }
function Hex4(n: Integer): String;
begin
  Result := HexDigit((n div 4096) mod 16) +
            HexDigit((n div 256) mod 16) +
            HexDigit((n div 16) mod 16) +
            HexDigit(n mod 16);
end;

{ Escapa para JSON. Los caracteres no-ASCII se emiten como \uXXXX para que el
  archivo quede 100% ASCII y no dependa de la codificación con que Inno escriba
  el archivo (así python lo lee igual con cualquier code page). }
function JsonEsc(const S: String): String;
var
  i, code: Integer;
  c: Char;
begin
  Result := '';
  for i := 1 to Length(S) do
  begin
    c := S[i];
    code := Ord(c);
    if c = '"' then
      Result := Result + '\"'
    else if c = '\' then
      Result := Result + '\\'
    else if code < 32 then
      Result := Result + ' '
    else if code > 126 then
      Result := Result + '\u' + Hex4(code)
    else
      Result := Result + c;
  end;
end;

function BuildSetupJson: String;
begin
  Result :=
    '{' +
    '"business_name":"'        + JsonEsc(gLocal)        + '",' +
    '"currency":"'             + JsonEsc(gCurrencyCode) + '",' +
    '"currency_symbol":"'      + JsonEsc(gCurrencySym)  + '",' +
    '"default_rate_per_hour":"' + JsonEsc(gRate)        + '",' +
    '"fallback_rate_per_hour":"' + JsonEsc(gRate)       + '",' +
    '"fallback_engine":"hourly",' +
    '"cash_register_mode":"server",' +
    '"cash_register_name":"'   + JsonEsc(gCajaLocalNombre) + '",' +
    '"cash_register_sector":"' + JsonEsc(gCajaLocalSector) + '",' +
    '"admin_username":"'       + JsonEsc(gAdminUser)    + '",' +
    '"admin_password":"'       + JsonEsc(gAdminPass)    + '"' +
    '}';
end;

{ ==========================================================================
  Aplicar configuración (ejecuta el servidor con --setup)
  ========================================================================== }
procedure ApplyServerSetup;
var
  ExePath, JsonPath, LogMsg: String;
  Json: String;
  ResultCode: Integer;
begin
  ExePath  := ExpandConstant('{app}\Servidor\RanchGeekServidor.exe');
  JsonPath := ExpandConstant('{app}\Servidor\setup.json');

  if not FileExists(ExePath) then
  begin
    SuppressibleMsgBox('No se encontró el ejecutable del servidor:' + #13#10 + ExePath + #13#10 + #13#10 +
           'La instalación terminó, pero la configuración del local no se pudo aplicar.' + #13#10 +
           'Abrí el Administrador y configurá los datos a mano.',
           mbError, MB_OK, IDOK);
    Exit;
  end;

  Json := BuildSetupJson;
  if not SaveStringToFile(JsonPath, Json, False) then
  begin
    SuppressibleMsgBox('No se pudo escribir el archivo de configuración:' + #13#10 + JsonPath + #13#10 + #13#10 +
           'La configuración del local no se aplicó. Configurala desde el Administrador.',
           mbError, MB_OK, IDOK);
    Exit;
  end;

  try
    if not Exec(ExePath, '--setup "' + JsonPath + '"', ExpandConstant('{app}\Servidor'),
                SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    begin
      SuppressibleMsgBox('No se pudo ejecutar el servidor para aplicar la configuración.' + #13#10 +
             'Podés aplicarla después desde el Administrador.', mbError, MB_OK, IDOK);
    end
    else if ResultCode <> 0 then
    begin
      SuppressibleMsgBox('El servidor devolvió el código ' + IntToStr(ResultCode) +
             ' al aplicar la configuración del local.' + #13#10 + #13#10 +
             'La instalación quedó completa, pero la configuración no se aplicó.' + #13#10 +
             'Revisá los logs en ' + ExpandConstant('{app}\Servidor\logs') + #13#10 +
             'o configurá el local desde el Administrador.', mbError, MB_OK, IDOK);
    end
    else
    begin
      LogMsg := 'Configuración del local aplicada correctamente.';
      Log(LogMsg);
    end;
  except
    SuppressibleMsgBox('Error inesperado al aplicar la configuración del local.' + #13#10 +
           'La instalación quedó completa. Configurá el local desde el Administrador.',
           mbError, MB_OK, IDOK);
  end;

  { El JSON tiene la contraseña del admin en claro: borrarlo siempre. }
  DeleteFile(JsonPath);

  { Si esta PC pasa a ser servidor, no debe conservar un server_config.json de
    una instalación anterior como caja remota. }
  DeleteFile(ExpandConstant('{localappdata}\RanchGeekBilling\server_config.json'));
end;

{ ==========================================================================
  Eventos del instalador
  ========================================================================== }

function DirHasUninstaller(const Dir: String): Boolean;
begin
  Result := (Dir <> '') and FileExists(AddBackslash(Dir) + 'unins000.exe');
end;

function DirFromUninstallString(const Value: String): String;
var
  exe: String;
begin
  Result := '';
  exe := RemoveQuotes(Value);
  if FileExists(exe) then
    Result := ExtractFileDir(exe);
end;

function ExistingInstallDir: String;
var
  path, unins: String;
begin
  Result := '';

  { 1) Clave propia de Ranch-Geek: 64-bit, WOW6432Node (instalaciones viejas)
       y HKCU. }
  if RegQueryStringValue(HKLM, 'Software\Ranch-Geek\Billing', 'InstallPath', path) and
     DirHasUninstaller(path) then
    Result := path;
  if (Result = '') and
     RegQueryStringValue(HKLM, 'Software\WOW6432Node\Ranch-Geek\Billing', 'InstallPath', path) and
     DirHasUninstaller(path) then
    Result := path;
  if (Result = '') and
     RegQueryStringValue(HKCU, 'Software\Ranch-Geek\Billing', 'InstallPath', path) and
     DirHasUninstaller(path) then
    Result := path;

  { 2) Entrada de Agregar o quitar programas (InstallLocation). }
  if (Result = '') and
     RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'InstallLocation', path) and DirHasUninstaller(path) then
    Result := path;
  if (Result = '') and
     RegQueryStringValue(HKLM, 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'InstallLocation', path) and DirHasUninstaller(path) then
    Result := path;
  if (Result = '') and
     RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'InstallLocation', path) and DirHasUninstaller(path) then
    Result := path;

  { 3) Si no hay InstallLocation, deducir la carpeta del UninstallString. }
  if (Result = '') and
     RegQueryStringValue(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'UninstallString', unins) then
    Result := DirFromUninstallString(unins);
  if (Result = '') and
     RegQueryStringValue(HKLM, 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'UninstallString', unins) then
    Result := DirFromUninstallString(unins);
  if (Result = '') and
     RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A7E3B1C4-5D2F-4E8A-9B6C-1F2D3E4A5B6C}_is1',
                         'UninstallString', unins) then
    Result := DirFromUninstallString(unins);

  { 4) Rutas típicas: cubre instalaciones viejas sin clave de registro. }
  if (Result = '') and DirHasUninstaller(CLIENT_DEFAULT_DIR) then
    Result := CLIENT_DEFAULT_DIR;
  if (Result = '') and DirHasUninstaller('C:\RanchGeek') then
    Result := 'C:\RanchGeek';
  if (Result = '') and DirHasUninstaller('C:\RanchGeekCaja') then
    Result := 'C:\RanchGeekCaja';
  if (Result = '') and DirHasUninstaller(ExpandConstant('{commonpf}\RanchGeek')) then
    Result := ExpandConstant('{commonpf}\RanchGeek');
end;

function InitializeSetup: Boolean;
var
  existing, detectedRole: String;
begin
  Result := True;
  ResetConfigDefaults;
  gRepairMode := False;
  gExistingRole := '';
  gExistingDir := '';
  gMaintenanceMode := 'install';
  existing := ExistingInstallDir;
  if existing <> '' then
  begin
    gExistingDir := existing;
    gMaintenanceMode := 'maintenance';
    if not RegQueryStringValue(HKLM, 'Software\Ranch-Geek\Billing', 'Role', gExistingRole) then
      RegQueryStringValue(HKLM, 'Software\WOW6432Node\Ranch-Geek\Billing', 'Role', gExistingRole);
    { La carpeta manda sobre un rol viejo: si solo tiene Cliente, es un cliente,
      aunque el registro haya quedado con el rol del administrador anterior. }
    detectedRole := RoleFromFiles(gExistingDir);
    if detectedRole <> '' then
      gExistingRole := detectedRole;
    { Si el cliente está autoarrancando, esta PC es un cliente aunque el
      registro de rol haya quedado como administrador por una instalación
      anterior en la misma carpeta. }
    if HasClientMarker then
      gExistingRole := 'Cliente';
  end;
  { /REPAIR=1 permite forzar reparación (también en modo silencioso). }
  if CmdValue('REPAIR') <> '' then
  begin
    gRepairMode := True;
    if gExistingDir <> '' then gMaintenanceMode := 'repair';
  end;
  Log('Instalación existente detectada: ' + existing + ' · rol=' + gExistingRole +
      ' · reparar=' + IntToStr(Ord(gRepairMode)));
end;

procedure InitializeWizard;
var
  Lbl: TNewStaticText;
  RowH, LeftLbl, LeftEdit, EditW, Y: Integer;
begin
  { ---------- Página de mantenimiento (sólo si ya está instalado) ---------- }
  if (gExistingDir <> '') and (not WizardSilent) then
  begin
    MaintenancePage := CreateCustomPage(wpWelcome,
      'Mantenimiento del programa',
      'Ranch-Geek ya está instalado en esta PC.');

    Lbl := TNewStaticText.Create(WizardForm);
    Lbl.Parent  := MaintenancePage.Surface;
    Lbl.Left    := 0;
    Lbl.Top     := 4;
    Lbl.Width   := MaintenancePage.SurfaceWidth;
    Lbl.Caption := '¿Qué querés hacer con la instalación existente?';
    Lbl.Font.Style := [fsBold];

    Lbl := TNewStaticText.Create(WizardForm);
    Lbl.Parent  := MaintenancePage.Surface;
    Lbl.Left    := 0;
    Lbl.Top     := 30;
    Lbl.Width   := MaintenancePage.SurfaceWidth;
    Lbl.Caption := 'Instalada en: ' + gExistingDir + '   ·   Rol: ' + gExistingRole;
    Lbl.WordWrap := True;

    RadMaintainRepair := TNewRadioButton.Create(WizardForm);
    RadMaintainRepair.Parent  := MaintenancePage.Surface;
    RadMaintainRepair.Left    := 0;
    RadMaintainRepair.Top     := 64;
    RadMaintainRepair.Width   := MaintenancePage.SurfaceWidth;
    RadMaintainRepair.Height  := 48;
    RadMaintainRepair.Caption := 'Reparar / actualizar' + #13#10 +
      'Reinstala los archivos de la instalación detectada y conserva la base de datos, usuarios y configuración.';
    RadMaintainRepair.Checked := True;

    RadMaintainModify := TNewRadioButton.Create(WizardForm);
    RadMaintainModify.Parent  := MaintenancePage.Surface;
    RadMaintainModify.Left    := 0;
    RadMaintainModify.Top     := 120;
    RadMaintainModify.Width   := MaintenancePage.SurfaceWidth;
    RadMaintainModify.Height  := 48;
    RadMaintainModify.Caption := 'Modificar' + #13#10 +
      'Cambiar qué componentes están instalados en esta PC.';

    RadMaintainRemove := TNewRadioButton.Create(WizardForm);
    RadMaintainRemove.Parent  := MaintenancePage.Surface;
    RadMaintainRemove.Left    := 0;
    RadMaintainRemove.Top     := 176;
    RadMaintainRemove.Width   := MaintenancePage.SurfaceWidth;
    RadMaintainRemove.Height  := 48;
    RadMaintainRemove.Caption := 'Quitar' + #13#10 +
      'Desinstalar Ranch-Geek de esta PC.';
  end;

  { ---------- Página 1: rol ---------- }
  if MaintenancePage <> nil then
    RolePage := CreateCustomPage(MaintenancePage.ID,
      'Tipo de instalación',
      'Elegí qué se instala en esta máquina.')
  else
    RolePage := CreateCustomPage(wpWelcome,
      'Tipo de instalación',
      'Elegí qué se instala en esta máquina.');

  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := RolePage.Surface;
  Lbl.Left    := 0;
  Lbl.Top     := 4;
  Lbl.Width   := RolePage.SurfaceWidth;
  Lbl.Caption := '¿Qué rol cumple esta máquina?';
  Lbl.Font.Style := [fsBold];

  RadServidor := TNewRadioButton.Create(WizardForm);
  RadServidor.Parent      := RolePage.Surface;
  RadServidor.Left        := 0;
  RadServidor.Top         := 32;
  RadServidor.Width       := RolePage.SurfaceWidth;
  RadServidor.Height      := 36;
  RadServidor.Caption     := 'Servidor y Administrador  —  la máquina del local' + #13#10 +
                             '     Instala la base de datos, la API y el panel del operador en esta PC.';
  RadServidor.Checked     := True;

  RadCliente := TNewRadioButton.Create(WizardForm);
  RadCliente.Parent   := RolePage.Surface;
  RadCliente.Left     := 0;
  RadCliente.Top      := 78;
  RadCliente.Width    := RolePage.SurfaceWidth;
  RadCliente.Height   := 36;
  RadCliente.Caption  := 'Cliente  —  cada PC del ciber' + #13#10 +
                         '     Instala solo el lockscreen y el panel del cliente. Al abrirlo pide la IP del servidor.';
  RadCliente.Checked  := False;

  RadCaja := TNewRadioButton.Create(WizardForm);
  RadCaja.Parent   := RolePage.Surface;
  RadCaja.Left     := 0;
  RadCaja.Top      := 124;
  RadCaja.Width    := RolePage.SurfaceWidth;
  RadCaja.Height   := 36;
  RadCaja.Caption  := 'Caja adicional (multi-caja)  —  sólo Administrador/POS' + #13#10 +
                      '     Se conecta al servidor del local por la red.';
  RadCaja.Checked  := False;

  { ---------- Página 2: configuración del local (solo servidor) ---------- }
  ConfigPage := CreateCustomPage(RolePage.ID,
    'Configuración del local',
    'Estos datos se aplican solos al terminar la instalación. Después podés cambiarlos desde el Administrador.');

  RowH      := 32;
  LeftLbl   := 0;
  LeftEdit  := 150;
  EditW     := ConfigPage.SurfaceWidth - LeftEdit - 4;
  if EditW < 140 then
    EditW := 140;

  { Nombre del local }
  Y := 6;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Nombre del local:';

  EdLocal := TNewEdit.Create(WizardForm);
  EdLocal.Parent := ConfigPage.Surface;
  EdLocal.Left   := LeftEdit;
  EdLocal.Top    := Y;
  EdLocal.Width  := EditW;
  EdLocal.Text   := gLocal;
  EdLocal.Hint   := 'Ej.: Cyber Café El Ranch, Sucursal Centro.';
  EdLocal.ShowHint := True;

  { Moneda }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Moneda:';

  CbMoneda := TNewComboBox.Create(WizardForm);
  CbMoneda.Parent := ConfigPage.Surface;
  CbMoneda.Left   := LeftEdit;
  CbMoneda.Top    := Y;
  CbMoneda.Width  := EditW;
  CbMoneda.Style  := csDropDownList;
  CbMoneda.Items.Add('ARS — Peso argentino ($)');
  CbMoneda.Items.Add('MXN — Peso mexicano ($)');
  CbMoneda.Items.Add('USD — Dólar estadounidense (US$)');
  CbMoneda.Items.Add('EUR — Euro (€)');
  CbMoneda.Items.Add('COP — Peso colombiano ($)');
  CbMoneda.Items.Add('CLP — Peso chileno ($)');
  CbMoneda.Items.Add('PEN — Sol peruano (S/.)');
  CbMoneda.Items.Add('BOB — Boliviano (Bs)');
  CbMoneda.Items.Add('BRL — Real brasileño (R$)');
  CbMoneda.Items.Add('GBP — Libra esterlina (£)');
  CbMoneda.Items.Add('CAD — Dólar canadiense (C$)');
  CbMoneda.Items.Add('AUD — Dólar australiano (A$)');
  CbMoneda.Items.Add('NZD — Dólar neozelandés (NZ$)');
  CbMoneda.Items.Add('GTQ — Quetzal guatemalteco (Q)');
  CbMoneda.Items.Add('CRC — Colón costarricense (₡)');
  CbMoneda.Items.Add('DOP — Peso dominicano (RD$)');
  CbMoneda.Items.Add('PYG — Guaraní paraguayo (₲)');
  CbMoneda.Items.Add('UYU — Peso uruguayo ($U)');
  CbMoneda.Items.Add('HNL — Lempira hondureño (L)');
  CbMoneda.Items.Add('NIO — Córdoba nicaragüense (C$)');
  CbMoneda.Items.Add('PHP — Peso filipino (₱)');
  CbMoneda.Items.Add('RUB — Rublo ruso (₽)');
  CbMoneda.Items.Add('INR — Rupia india (₹)');
  CbMoneda.Items.Add('JPY — Yen japonés (¥)');
  CbMoneda.Items.Add('CNY — Yuan chino (¥)');
  CbMoneda.Items.Add('KRW — Won surcoreano (₩)');
  CbMoneda.Items.Add('TWD — Dólar taiwanés (NT$)');
  CbMoneda.Items.Add('THB — Baht tailandés (฿)');
  CbMoneda.Items.Add('IDR — Rupia indonesia (Rp)');
  CbMoneda.Items.Add('MYR — Ringgit malayo (RM)');
  CbMoneda.Items.Add('ILS — Shekel israelí (₪)');
  CbMoneda.Items.Add('SAR — Riyal saudí (﷼)');
  CbMoneda.Items.Add('TRY — Lira turca (₺)');
  CbMoneda.Items.Add('CZK — Corona checa (Kč)');
  CbMoneda.Items.Add('PLN — Zloty polaco (zł)');
  CbMoneda.Items.Add('SEK — Corona sueca (kr)');
  CbMoneda.Items.Add('NOK — Corona noruega (kr)');
  CbMoneda.Items.Add('DKK — Corona danesa (kr)');
  CbMoneda.Items.Add('HUF — Forinto húngaro (Ft)');
  CbMoneda.Items.Add('RON — Leu rumano (lei)');
  CbMoneda.Items.Add('BGN — Lev búlgaro (лв)');
  CbMoneda.Items.Add('UAH — Grivna ucraniana (₴)');
  CbMoneda.ItemIndex := CurrencyIndexFor(gCurrencyCode);
  if CbMoneda.ItemIndex < 0 then
    CbMoneda.ItemIndex := 0;
  CbMoneda.Hint := 'Se detectó por la región de Windows. Podés cambiarla.';
  CbMoneda.ShowHint := True;

  { Tarifa por hora }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Tarifa por hora:';

  EdTarifa := TNewEdit.Create(WizardForm);
  EdTarifa.Parent := ConfigPage.Surface;
  EdTarifa.Left   := LeftEdit;
  EdTarifa.Top    := Y;
  EdTarifa.Width  := 90;
  EdTarifa.Text   := gRate;
  EdTarifa.Hint   := 'Tarifa base por hora. Ej.: 30 (MXN), 3 (USD/EUR), 1500 (ARS). No es un total mensual; se puede cambiar después en Admin → Tarifas.';
  EdTarifa.ShowHint := True;

  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftEdit + 96;
  Lbl.Top     := Y + 4;
  Lbl.Width   := EditW - 96;
  Lbl.Caption := '(por hora; ej. 30 MXN)';

  { Usuario administrador }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Usuario administrador:';

  EdUsuario := TNewEdit.Create(WizardForm);
  EdUsuario.Parent := ConfigPage.Surface;
  EdUsuario.Left   := LeftEdit;
  EdUsuario.Top    := Y;
  EdUsuario.Width  := EditW;
  EdUsuario.Text   := gAdminUser;

  { Contraseña }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Contraseña:';

  EdPass := TNewEdit.Create(WizardForm);
  EdPass.Parent   := ConfigPage.Surface;
  EdPass.Left     := LeftEdit;
  EdPass.Top      := Y;
  EdPass.Width    := EditW;
  EdPass.PasswordChar := '*';
  EdPass.Text     := gAdminPass;

  { Confirmar contraseña }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Confirmar contraseña:';

  EdPass2 := TNewEdit.Create(WizardForm);
  EdPass2.Parent   := ConfigPage.Surface;
  EdPass2.Left     := LeftEdit;
  EdPass2.Top      := Y;
  EdPass2.Width    := EditW;
  EdPass2.PasswordChar := '*';
  EdPass2.Text     := gAdminPass;

  { Caja de este servidor (para el panel "Este equipo / Caja") }
  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Nombre de la caja:';

  EdCajaLocalNombre := TNewEdit.Create(WizardForm);
  EdCajaLocalNombre.Parent := ConfigPage.Surface;
  EdCajaLocalNombre.Left   := LeftEdit;
  EdCajaLocalNombre.Top    := Y;
  EdCajaLocalNombre.Width  := EditW;
  EdCajaLocalNombre.Text   := gCajaLocalNombre;
  EdCajaLocalNombre.Hint   := 'Ej.: CAJA 1, CAJA MOSTRADOR, CAJA 2.';
  EdCajaLocalNombre.ShowHint := True;

  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := ConfigPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Sector / Área:';

  EdCajaLocalSector := TNewEdit.Create(WizardForm);
  EdCajaLocalSector.Parent := ConfigPage.Surface;
  EdCajaLocalSector.Left   := LeftEdit;
  EdCajaLocalSector.Top    := Y;
  EdCajaLocalSector.Width  := EditW;
  EdCajaLocalSector.Text   := gCajaLocalSector;
  EdCajaLocalSector.Hint   := 'Escribí el sector o área. Ej.: PISO 1, ÁREA 3, PLANTA ALTA, COCINA.';
  EdCajaLocalSector.ShowHint := True;

  { Mensaje de error de validación }
  Y := Y + RowH + 6;
  LblError := TNewStaticText.Create(WizardForm);
  LblError.Parent  := ConfigPage.Surface;
  LblError.Left    := 0;
  LblError.Top     := Y;
  LblError.Width   := ConfigPage.SurfaceWidth;
  LblError.Height  := 32;
  LblError.AutoSize := False;
  LblError.WordWrap := True;
  LblError.Font.Color := clRed;
  LblError.Caption := '';

  { ---------- Página 3: caja adicional (multi-caja) ---------- }
  CajaPage := CreateCustomPage(RolePage.ID,
    'Caja adicional / multi-caja',
    'Esta PC será un Administrador/POS conectado al servidor principal; no instala servidor.');

  Y := 6;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := CajaPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Servidor (IP o URL):';

  EdCajaServer := TNewEdit.Create(WizardForm);
  EdCajaServer.Parent := CajaPage.Surface;
  EdCajaServer.Left   := LeftEdit;
  EdCajaServer.Top    := Y;
  EdCajaServer.Width  := EditW;
  EdCajaServer.Text   := gCajaServer;
  EdCajaServer.Hint   := 'IP o URL del servidor principal. Ej.: 192.168.1.10 o http://192.168.1.10:8060.';
  EdCajaServer.ShowHint := True;

  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := CajaPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Nombre de la caja:';

  EdCajaNombre := TNewEdit.Create(WizardForm);
  EdCajaNombre.Parent := CajaPage.Surface;
  EdCajaNombre.Left   := LeftEdit;
  EdCajaNombre.Top    := Y;
  EdCajaNombre.Width  := EditW;
  EdCajaNombre.Text   := gCajaNombre;
  EdCajaNombre.Hint   := 'Ej.: CAJA 1, CAJA 2, MOSTRADOR.';
  EdCajaNombre.ShowHint := True;

  Y := Y + RowH;
  Lbl := TNewStaticText.Create(WizardForm);
  Lbl.Parent  := CajaPage.Surface;
  Lbl.Left    := LeftLbl;
  Lbl.Top     := Y + 4;
  Lbl.Width   := LeftEdit - 8;
  Lbl.Caption := 'Sector / piso:';

  EdCajaSector := TNewEdit.Create(WizardForm);
  EdCajaSector.Parent := CajaPage.Surface;
  EdCajaSector.Left   := LeftEdit;
  EdCajaSector.Top    := Y;
  EdCajaSector.Width  := EditW;
  EdCajaSector.Text   := gCajaSector;
  EdCajaSector.Hint   := 'Escribí el sector o área. Ej.: PISO 1, ÁREA 3, COCINA.';
  EdCajaSector.ShowHint := True;

  Y := Y + RowH + 6;
  LblCajaError := TNewStaticText.Create(WizardForm);
  LblCajaError.Parent  := CajaPage.Surface;
  LblCajaError.Left    := 0;
  LblCajaError.Top     := Y;
  LblCajaError.Width   := CajaPage.SurfaceWidth;
  LblCajaError.Height  := 32;
  LblCajaError.AutoSize := False;
  LblCajaError.WordWrap := True;
  LblCajaError.Font.Color := clRed;
  LblCajaError.Caption := '';

  { El cliente detecta el servidor solo; no se pide IP en la instalación. }
  ClientPage := nil;

  if Length(gLocal) = 0 then
    EdLocal.Text := 'Ranch-Geek';
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;

  { La página de componentes de Inno se reemplaza por la de rol. }
  if PageID = wpSelectComponents then
    Result := True;

  { La configuración del local solo aplica al servidor. }
  if (ConfigPage <> nil) and (PageID = ConfigPage.ID) then
    Result := not RoleIsServer;

  { La página de caja adicional solo aplica al rol caja. }
  if (CajaPage <> nil) and (PageID = CajaPage.ID) then
    Result := not RoleIsCaja;

  { Reparación: no volver a pedir datos ni reescribir la configuración. }
  if gRepairMode and (RolePage <> nil) and (PageID = RolePage.ID) then
    Result := True;
  if gRepairMode and (ConfigPage <> nil) and
     ((PageID = ConfigPage.ID) or (PageID = CajaPage.ID)) then
    Result := True;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  { Al entrar a la página de rol, refrescar la carpeta destino según el rol,
    salvo que el usuario ya haya puesto una carpeta propia. }
  if (RolePage <> nil) and (CurPageID = RolePage.ID) and (not WizardSilent) then
  begin
    { Preseleccionar el rol que ya estaba instalado (Modificar/Reparar). }
    if gExistingRole <> '' then
    begin
      if Pos('Caja', gExistingRole) > 0 then
        RadCaja.Checked := True
      else if Pos('Cliente', gExistingRole) > 0 then
        RadCliente.Checked := True
      else
        RadServidor.Checked := True;
    end;
    if IsKnownDefaultDir(WizardForm.DirEdit.Text) then
    begin
      if RadServidor.Checked then
        WizardForm.DirEdit.Text := SERVER_DEFAULT_DIR
      else if RadCaja.Checked then
        WizardForm.DirEdit.Text := CASH_DEFAULT_DIR
      else
        WizardForm.DirEdit.Text := CLIENT_DEFAULT_DIR;
    end;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  uninstaller: String;
  code: Integer;
begin
  Result := True;

  { IMPORTANTE: en instalación silenciosa Inno también recorre las páginas y llama
    a este evento. Si tocáramos aquí WizardForm.DirEdit / WizardSelectComponents
    pisaríamos los parámetros /DIR= y /COMPONENTS=. En silencio manda la línea de
    comandos y toda la validación vive en PrepareToInstall. }
  if WizardSilent then
    Exit;

  { ---------- Página de mantenimiento ---------- }
  if (MaintenancePage <> nil) and (CurPageID = MaintenancePage.ID) then
  begin
    if RadMaintainRemove.Checked then
    begin
      if MsgBox('¿Quitar Ranch-Geek de esta PC?' + #13#10#13#10 +
                'La base de datos y la configuración se conservan según la opción del desinstalador.',
                mbConfirmation, MB_YESNO) <> IDYES then
      begin
        Result := False;
        Exit;
      end;
      uninstaller := AddBackslash(gExistingDir) + 'unins000.exe';
      if not Exec(uninstaller, '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', gExistingDir,
                  SW_HIDE, ewWaitUntilTerminated, code) then
      begin
        MsgBox('No se pudo ejecutar el desinstalador anterior.' + #13#10 + #13#10 +
               uninstaller, mbError, MB_OK);
        Result := False;
        Exit;
      end;
      if code <> 0 then
        MsgBox('El desinstalador devolvió el código ' + IntToStr(code) + '.',
               mbError, MB_OK);
      Result := False;
      WizardForm.Close;
      Exit;
    end;

    if RadMaintainRepair.Checked then
    begin
      gRepairMode := True;
      gMaintenanceMode := 'repair';
      if Pos('Cliente', gExistingRole) > 0 then
        WizardSelectComponents('cliente')
      else if Pos('Caja', gExistingRole) > 0 then
        WizardSelectComponents('caja')
      else
        WizardSelectComponents('servidor');
    end
    else
    begin
      gRepairMode := False;
      gMaintenanceMode := 'modify';
      if Pos('Cliente', gExistingRole) > 0 then
        WizardSelectComponents('cliente')
      else if Pos('Caja', gExistingRole) > 0 then
        WizardSelectComponents('caja')
      else
        WizardSelectComponents('servidor');
    end;
    Exit;
  end;

  { ---------- Página de rol ---------- }
  if (RolePage <> nil) and (CurPageID = RolePage.ID) then
  begin
    if RadServidor.Checked then
    begin
      WizardSelectComponents('servidor');
      if IsKnownDefaultDir(WizardForm.DirEdit.Text) then
        WizardForm.DirEdit.Text := SERVER_DEFAULT_DIR;
    end
    else if RadCaja.Checked then
    begin
      WizardSelectComponents('caja');
      if IsKnownDefaultDir(WizardForm.DirEdit.Text) then
        WizardForm.DirEdit.Text := CASH_DEFAULT_DIR;
    end
    else
    begin
      WizardSelectComponents('cliente');
      if IsKnownDefaultDir(WizardForm.DirEdit.Text) then
        WizardForm.DirEdit.Text := CLIENT_DEFAULT_DIR;
    end;
    Exit;
  end;

  { ---------- Página de caja adicional ---------- }
  if (CajaPage <> nil) and (CurPageID = CajaPage.ID) then
  begin
    LblCajaError.Caption := '';
    gCajaServer := Trim(EdCajaServer.Text);
    gCajaNombre := Trim(EdCajaNombre.Text);
    gCajaSector := Trim(EdCajaSector.Text);
    if Length(gCajaServer) < 3 then
    begin
      LblCajaError.Caption := 'Escribí la IP o URL del servidor (ej.: 192.168.1.10 o http://192.168.1.10:8060).';
      Result := False;
      Exit;
    end;
    if Length(gCajaNombre) < 2 then
    begin
      LblCajaError.Caption := 'El nombre de la caja debe tener al menos 2 caracteres (ej.: CAJA 1).';
      Result := False;
      Exit;
    end;
    if Length(gCajaSector) < 2 then
    begin
      LblCajaError.Caption := 'El sector/piso debe tener al menos 2 caracteres (ej.: PISO 1).';
      Result := False;
      Exit;
    end;
  end;

  { ---------- Página de configuración del local ---------- }
  if (ConfigPage <> nil) and (CurPageID = ConfigPage.ID) then
  begin
    LblError.Caption := '';

    if not ValidLocalName(EdLocal.Text) then
    begin
      LblError.Caption := 'El nombre del local debe tener entre 2 y 40 caracteres.';
      Result := False;
      Exit;
    end;

    if not ValidRate(EdTarifa.Text) then
    begin
      LblError.Caption := 'La tarifa por hora tiene que ser un número mayor que 0 (ej.: 1500 o 1500.50).';
      Result := False;
      Exit;
    end;

    if not ValidUser(EdUsuario.Text) then
    begin
      LblError.Caption := 'El usuario administrador debe tener entre 3 y 20 caracteres.';
      Result := False;
      Exit;
    end;

    if not ValidPass(EdPass.Text) then
    begin
      LblError.Caption := 'La contraseña debe tener al menos 4 caracteres.';
      Result := False;
      Exit;
    end;

    if EdPass.Text <> EdPass2.Text then
    begin
      LblError.Caption := 'Las contraseñas no coinciden.';
      Result := False;
      Exit;
    end;

    gCajaLocalNombre := Trim(EdCajaLocalNombre.Text);
    gCajaLocalSector := Trim(EdCajaLocalSector.Text);
    if Length(gCajaLocalNombre) < 2 then
    begin
      LblError.Caption := 'El nombre de la caja debe tener al menos 2 caracteres.';
      Result := False;
      Exit;
    end;
    if Length(gCajaLocalSector) < 2 then
    begin
      LblError.Caption := 'Elegí un sector / área para esta caja.';
      Result := False;
      Exit;
    end;

    { Guardar los valores efectivos }
    gLocal        := Trim(EdLocal.Text);
    gCurrencyCode := CurrencyCodeAt(CbMoneda.ItemIndex);
    gCurrencySym  := CurrencySymbolFor(gCurrencyCode);
    gRate         := ReplaceChar(Trim(EdTarifa.Text), ',', '.');
    gAdminUser    := Trim(EdUsuario.Text);
    gAdminPass    := EdPass.Text;
  end;
end;

procedure KillRunningApps;
var
  ResultCode: Integer;
begin
  { Al actualizar/reparar, cerrar el launcher, el servidor, el administrador y
    el cliente (incluido su vigilante) antes de reemplazar los .exe. }
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "RanchGeekBilling.exe" >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "RanchGeekAdministrador.exe" >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "RanchGeekServidor.exe" >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "RanchGeekCliente.exe" >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(400);
  { El vigilante puede haber relanzado el cliente entre los dos taskkill. }
  Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "RanchGeekCliente.exe" >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

function IsRanchGeekImageRunning(const ImageName: String): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(
    ExpandConstant('{cmd}'),
    '/C tasklist /FI "IMAGENAME eq ' + ImageName + '" 2>NUL | find /I "' + ImageName + '" >NUL',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode
  ) and (ResultCode = 0);
end;

function AnyRanchGeekRunning: Boolean;
begin
  Result := IsRanchGeekImageRunning('RanchGeekBilling.exe') or
            IsRanchGeekImageRunning('RanchGeekServidor.exe') or
            IsRanchGeekImageRunning('RanchGeekAdministrador.exe') or
            IsRanchGeekImageRunning('RanchGeekCliente.exe');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  NeedsRestart := False;

  { Ningún componente elegido: mensaje claro en vez de una instalación vacía.
    (Pasa sobre todo en instalaciones silenciosas con /COMPONENTS mal escrito.) }
  if (not WizardIsComponentSelected('servidor')) and
     (not WizardIsComponentSelected('caja')) and
     (not WizardIsComponentSelected('cliente')) then
  begin
    Result := 'No se seleccionó ningún componente.' + #13#10 + #13#10 +
              'Elegí "Servidor y Administrador", "Caja adicional" o "Cliente" y volvé a intentar.' + #13#10 +
              'En modo silencioso usá /COMPONENTS="servidor", "caja" o "cliente".';
    Exit;
  end;

  { En modo silencioso el servidor necesita la contraseña del admin por parámetro,
    salvo que sea una reparación (no se reescribe la configuración). }
  if RoleIsServer and WizardSilent and (not gRepairMode) then
  begin
    if CmdValue('ADMINPASS') = '' then
    begin
      Result := 'Falta la contraseña del administrador.' + #13#10 + #13#10 +
                'En instalación silenciosa del servidor agregá /ADMINPASS="tucontraseña".' + #13#10 +
                'Parámetros opcionales: /LOCALNAME= /CURRENCY= /RATE= /ADMINUSER=';
      Exit;
    end;
  end;

  { Caja adicional silenciosa: hace falta la IP/URL del servidor principal. }
  if RoleIsCaja and WizardSilent and (not gRepairMode) and (Trim(gCajaServer) = '') then
  begin
    Result := 'Falta la dirección del servidor para la caja adicional.' + #13#10 + #13#10 +
              'En instalación silenciosa usá /SERVER="192.168.1.10" o /CAJASERVER="http://192.168.1.10:8060".';
    Exit;
  end;

  { En silencio no hay página para escribir el sector: usar PISO 1. }
  if RoleIsServer and WizardSilent and (not gRepairMode) and (Trim(gCajaLocalSector) = '') then
    gCajaLocalSector := 'PISO 1';

  { Si hay componentes abiertos, avisar y cerrarlos automáticamente al
    continuar. Así el instalador puede reemplazar los .exe sin error. }
  if AnyRanchGeekRunning then
  begin
    if not WizardSilent then
      MsgBox('Ranch-Geek se está ejecutando en esta PC.' + #13#10#13#10 +
             'Al continuar se cerrarán el cliente, el servidor, el administrador ' +
             'y el vigilante, y la instalación seguirá normalmente.',
             mbInformation, MB_OK);
    KillRunningApps;
  end;

  KillRunningApps;
end;

procedure ApplyCashSetup;
var
  Folder, Path, Json: String;
begin
  Folder := ExpandConstant('{localappdata}\RanchGeekBilling');
  Path := Folder + '\server_config.json';
  Json :=
    '{' +
    '"server_url":"' + JsonEsc(gCajaServer) + '",' +
    '"cash_register_mode":"cash",' +
    '"cash_register_name":"' + JsonEsc(gCajaNombre) + '",' +
    '"cash_register_sector":"' + JsonEsc(gCajaSector) + '"' +
    '}';
  try
    ForceDirectories(Folder);
    if not SaveStringToFile(Path, Json, False) then
      SuppressibleMsgBox('No se pudo escribir la configuración de la caja:' + #13#10 + Path + #13#10 + #13#10 +
             'El administrador se abrirá sin servidor configurado; podés configurarlo desde la pantalla de conexión.',
             mbError, MB_OK, IDOK);
  except
    SuppressibleMsgBox('No se pudo guardar la configuración de la caja en:' + #13#10 + Path,
           mbError, MB_OK, IDOK);
  end;
end;

procedure ApplyClientSetup;
var
  Folder, Path, Json: String;
begin
  if Trim(gClientServer) = '' then
    Exit;
  Folder := ExpandConstant('{localappdata}\RanchGeekBilling');
  Path := Folder + '\cliente.json';
  Json :=
    '{' +
    '"server_url":"' + JsonEsc(gClientServer) + '",' +
    '"allow_scan":true' +
    '}';
  try
    ForceDirectories(Folder);
    if not SaveStringToFile(Path, Json, False) then
      SuppressibleMsgBox('No se pudo guardar la IP del servidor para el cliente:' + #13#10 + Path + #13#10 + #13#10 +
             'El cliente intentará detectarlo automáticamente.',
             mbError, MB_OK, IDOK);
  except
    SuppressibleMsgBox('No se pudo guardar la configuración del cliente en:' + #13#10 + Path,
           mbError, MB_OK, IDOK);
  end;
end;

procedure CreateClientWatchdogTask;
var
  ResultCode: Integer;
  Command: String;
begin
  Command := '/C schtasks /Create /TN "RanchGeekClienteWatchdog" /SC MINUTE /MO 1 /F ' +
             '/RU "' + ExpandConstant('{username}') + '" /IT /RL HIGHEST ' +
             '/TR "\"' + ExpandConstant('{app}\Cliente\RanchGeekCliente.exe') + '\" --watchdog"';
  Exec(ExpandConstant('{cmd}'), Command, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if ResultCode = 0 then
    Log('Tarea del vigilante del cliente creada')
  else
    Log('No se pudo crear la tarea del vigilante, código ' + IntToStr(ResultCode));
end;

procedure CreateClientUpdateTask;
var
  ResultCode: Integer;
  Command: String;
begin
  Command := '/C schtasks /Create /TN "RanchGeekClienteUpdate" /SC ONCE /ST 00:00 /F ' +
             '/RU "' + ExpandConstant('{username}') + '" /IT /RL HIGHEST ' +
             '/TR "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"' +
             ExpandConstant('{app}\Cliente\client_update.ps1') + '\""';
  Exec(ExpandConstant('{cmd}'), Command, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if ResultCode = 0 then
    Log('Tarea de actualización del cliente creada')
  else
    Log('No se pudo crear la tarea de actualización, código ' + IntToStr(ResultCode));
end;

procedure DeleteClientWatchdogTask;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{cmd}'),
       '/C schtasks /Delete /TN "RanchGeekClienteWatchdog" /F >NUL 2>&1',
       '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure StartClientWatchdog;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{app}\Cliente\RanchGeekCliente.exe'), '--watchdog',
       ExpandConstant('{app}\Cliente'), SW_HIDE, ewNoWait, ResultCode);
end;

procedure CopySetupToUpdates;
begin
  try
    ForceDirectories(ExpandConstant('{app}\Servidor\updates'));
    FileCopy(ExpandConstant('{srcexe}'),
             ExpandConstant('{app}\Servidor\updates\RanchGeek-Setup.exe'), False);
  except
    Log('No se pudo copiar el instalador a Servidor\updates');
  end;
end;

{ Si el shell quedó apuntando al cliente (modo "cliente antes que Explorer"),
  se devuelve a explorer.exe. Nunca se deja el equipo sin escritorio. }
procedure RestoreExplorerShell;
var
  ShellValue: String;
begin
  if RegQueryStringValue(HKEY_LOCAL_MACHINE,
       'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon', 'Shell', ShellValue) then
  begin
    if (Pos('RanchGeek', ShellValue) > 0) or (Pos('start_kiosk', ShellValue) > 0) then
    begin
      RegWriteStringValue(HKEY_LOCAL_MACHINE,
        'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon', 'Shell', 'explorer.exe');
      Log('Shell restaurado a explorer.exe (era: ' + ShellValue + ')');
    end;
  end;
end;

function RunPowerShell(const ScriptPath, ExtraArgs: String): Boolean;
var
  Cmd: String;
  Rc: Integer;
begin
  Result := False;
  if not FileExists(ScriptPath) then
  begin
    Log('Script no encontrado: ' + ScriptPath);
    Exit;
  end;
  Cmd := '-NoProfile -ExecutionPolicy Bypass -File "' + ScriptPath + '"';
  if ExtraArgs <> '' then
    Cmd := Cmd + ' ' + ExtraArgs;
  if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '',
          SW_HIDE, ewWaitUntilTerminated, Rc) then
    Result := Rc = 0;
  Log('Script ' + ExtractFileName(ScriptPath) + ' -> exit ' + IntToStr(Rc));
end;


procedure KillAppByName(const ExeName: String);
var
  ResultCode: Integer;
begin
  if Exec(ExpandConstant('{cmd}'), '/C taskkill /F /T /IM "' + ExeName + '" >NUL 2>&1',
          '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Log('taskkill ' + ExeName + ' -> ' + IntToStr(ResultCode))
  else
    Log('No se pudo ejecutar taskkill para ' + ExeName);
end;

function BackupDataBeforeUninstall: String;
var
  BackupDir, Stamp, DbPath, ConfigDir: String;
  Ok: Boolean;
begin
  Result := '';
  Ok := True;
  Stamp := GetDateTimeString('yyyy-mm-dd-hh-nn-ss', #0, #0);
  BackupDir := ExpandConstant('{userdocs}\RanchGeek-Respaldo-') + Stamp;
  if not ForceDirectories(BackupDir) then
  begin
    Log('No se pudo crear la carpeta de respaldo: ' + BackupDir);
    exit;
  end;

  DbPath := ExpandConstant('{app}\Servidor\cybercafe.db');
  if FileExists(DbPath) then
  begin
    if not FileCopy(DbPath, BackupDir + '\cybercafe.db', False) then
      Ok := False;
    FileCopy(DbPath + '-wal', BackupDir + '\cybercafe.db-wal', False);
    FileCopy(DbPath + '-shm', BackupDir + '\cybercafe.db-shm', False);
  end;

  ConfigDir := ExpandConstant('{localappdata}\RanchGeekBilling');
  FileCopy(ConfigDir + '\server_config.json', BackupDir + '\server_config.json', False);
  FileCopy(ConfigDir + '\client_config.json', BackupDir + '\client_config.json', False);
  FileCopy(ConfigDir + '\cash_config.json', BackupDir + '\cash_config.json', False);
  FileCopy(ConfigDir + '\admin_web.json', BackupDir + '\admin_web.json', False);

  SaveStringToFile(BackupDir + '\LEEME.txt',
    'Respaldo de Ranch-Geek creado al desinstalar.' + #13#10 +
    'Contiene cybercafe.db y la configuración de este equipo.' + #13#10 +
    'Para restaurarlo: Configuración -> Respaldos -> Restaurar desde ruta,' + #13#10 +
    'indicando esta carpeta. Después cerrá y abrí Ranch-Geek.' + #13#10,
    False);

  if Ok then
    Result := BackupDir
  else
    Log('No se pudo copiar la base de datos al respaldo');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DbPath: String;
  BackupDir: String;
  ResultCode: Integer;
begin
  if CurUninstallStep = usUninstall then
  begin
    { Cerrar el launcher y las apps ANTES de borrar archivos. Por nombre de
      imagen: no se toca ningún otro proceso del sistema. }
    KillAppByName('RanchGeekBilling.exe');
    KillAppByName('RanchGeekServidor.exe');
    KillAppByName('RanchGeekAdministrador.exe');
    KillAppByName('RanchGeekCliente.exe');
    { Arranque: se revierte el enganche de Userinit y el auto-logon. }
    RunPowerShell(ExpandConstant('{app}\Cliente\USERINIT_RESTORE.ps1'), '');
    RunPowerShell(ExpandConstant('{app}\Cliente\AUTOLOGON_REMOVE.ps1'), '');
    DeleteClientWatchdogTask;
    Exec(ExpandConstant('{cmd}'),
         '/C schtasks /Delete /TN "RanchGeekClienteUpdate" /F >NUL 2>&1',
         '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

    { El kiosco escribe DisableTaskMgr y un autostart por usuario. Si el
      cliente se cerró forzado, el guard no llegó a restaurarlos; el
      desinstalador los limpia para devolver Windows a la normalidad. }
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Policies\System', 'DisableTaskMgr');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Policies\Explorer', 'NoDrives');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'RanchGeekClienteWeb');
    RegDeleteKeyIfEmpty(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Policies\System');

    DbPath := ExpandConstant('{app}\Servidor\cybercafe.db');
    if FileExists(DbPath) then
    begin
      BackupDir := '';
      if SuppressibleMsgBox('¿Querés guardar un respaldo de la base y la configuración antes de desinstalar?' + #13#10 + #13#10 +
                'Se guardará en Documentos\RanchGeek-Respaldo-<fecha>.',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON1, IDYES) = IDYES then
      begin
        BackupDir := BackupDataBeforeUninstall;
        if BackupDir <> '' then
          MsgBox('Respaldo guardado en:' + #13#10 + BackupDir + #13#10 + #13#10 +
                 'Después de reinstalar podés cargarlo desde Configuración -> Respaldos.',
                 mbInformation, MB_OK)
        else
          MsgBox('No se pudo guardar el respaldo. Revisá el espacio en disco o los permisos.',
                 mbError, MB_OK);
      end;

      if SuppressibleMsgBox('¿Querés borrar también la base de datos del local?' + #13#10 + #13#10 +
                DbPath + #13#10 + #13#10 +
                'Contiene clientes, sesiones, ventas y la configuración del local.' + #13#10 +
                'Si elegís "No", la base queda guardada (recomendado si vas a reinstalar ' +
                'o querés conservar los datos).',
                mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
      begin
        DeleteFile(DbPath);
        DeleteFile(DbPath + '-wal');
        DeleteFile(DbPath + '-shm');
        DeleteFile(DbPath + '-journal');
        DeleteFile(ExpandConstant('{localappdata}\RanchGeekBilling\server_config.json'));
        DeleteFile(ExpandConstant('{localappdata}\RanchGeekBilling\client_config.json'));
        DeleteFile(ExpandConstant('{localappdata}\RanchGeekBilling\cash_config.json'));
        DeleteFile(ExpandConstant('{localappdata}\RanchGeekBilling\admin_web.json'));
        DelTree(ExpandConstant('{app}\Servidor\backups'), True, True, True);
        DelTree(ExpandConstant('{app}\Servidor\static\avatars'), True, True, True);
        DelTree(ExpandConstant('{app}\Servidor\static\products'), True, True, True);
      end;
    end;
  end;

  { Limpieza final de la clave propia. Los [Registry] ya llevan uninsdeletekey,
    pero con varios valores en la misma clave Inno puede dejar la clave vacía;
    esto la borra sí o sí. }
  if CurUninstallStep = usPostUninstall then
  begin
    RegDeleteKeyIncludingSubkeys(HKLM, 'Software\Ranch-Geek\Billing');
    RegDeleteKeyIfEmpty(HKLM, 'Software\Ranch-Geek');
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    { En reparación NO se reaplica setup: base, usuarios y configuración quedan. }
    if not gRepairMode then
    begin
      if WizardIsComponentSelected('servidor') then
        ApplyServerSetup;
      if WizardIsComponentSelected('caja') then
        ApplyCashSetup;
    end
    else
      Log('Reparación: se conserva la base y la configuración existente');
#ifdef HaveLauncher
    { Acceso único: borrar los accesos clásicos (Servidor/Administrador) que hayan
      quedado de una instalación anterior, para que no queden duplicados. }
    DeleteFile(ExpandConstant('{group}\Ranch-Geek Servidor.lnk'));
    DeleteFile(ExpandConstant('{group}\Ranch-Geek Administrador.lnk'));
    DeleteFile(ExpandConstant('{commondesktop}\Ranch-Geek Servidor.lnk'));
    DeleteFile(ExpandConstant('{commondesktop}\Ranch-Geek Administrador.lnk'));
#endif
  end;
end;

{ ==========================================================================
  Desinstalación
  ========================================================================== }

{ Cierra un ejecutable por nombre de imagen: solo ese proceso (y sus hijos),
  nunca otras aplicaciones. taskkill devuelve != 0 si no estaba corriendo: se
  ignora a propósito. }

