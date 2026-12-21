using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace RanchGeekBoot
{
    /// <summary>
    /// Arranque nativo del cliente: pinta la pantalla de inicio en milisegundos
    /// y recién después lanza el cliente (Python/WebView2). Se usa desde
    /// Userinit, igual que yebarclient en el sistema anterior.
    /// </summary>
    internal static class Program
    {
        private const string ClientExeName = "RanchGeekCliente.exe";

        [STAThread]
        private static void Main()
        {
            // Una sola pantalla de arranque a la vez (Userinit + tareas pueden
            // coincidir): sin esto se ven dos GIF superpuestos y parpadeos.
            bool createdNew;
            using (var single = new Mutex(true, @"Local\RanchGeekBootStub", out createdNew))
            {
                if (!createdNew) return;
                RunSplash();
            }
        }

        private static void RunSplash()
        {
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            string clientExe = Path.Combine(exeDir, ClientExeName);

            // Si ya hay un cliente abierto no se pinta nada (evita parpadeos).
            if (!ClientMissing(clientExe) && ClientAlreadyRunning())
            {
                return;
            }

            var uiReady = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "RanchGeekBilling", "ui_ready.flag");

            try { if (File.Exists(uiReady)) File.Delete(uiReady); } catch { }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            using (var splash = new SplashForm(FindMedia(exeDir), uiReady, clientExe))
            {
                Application.Run(splash);
            }
        }

        private static bool ClientMissing(string clientExe)
        {
            return !File.Exists(clientExe);
        }

        /// <summary>Imagen o GIF configurado; si no hay, la marca del local.</summary>
        private static string FindMedia(string exeDir)
        {
            string boot = Path.GetFullPath(Path.Combine(exeDir, "..", "Boot"));
            try
            {
                if (File.Exists(Path.Combine(boot, "splash.off"))) return null;
            }
            catch { }

            foreach (var name in new[] { "startup.gif", "startup.png", "startup.jpg", "startup.webp" })
            {
                string p = Path.Combine(boot, name);
                if (File.Exists(p) && new FileInfo(p).Length > 0) return p;
            }
            string brand = Path.Combine(boot, "brand.png");
            if (File.Exists(brand) && new FileInfo(brand).Length > 0) return brand;
            return null;
        }

        private static bool ClientAlreadyRunning()
        {
            try
            {
                using (var mutex = Mutex.OpenExisting(@"Local\RanchGeekClientWebView2"))
                {
                    return true;
                }
            }
            catch (WaitHandleCannotBeOpenedException) { return false; }
            catch (UnauthorizedAccessException) { return true; }
            catch { return false; }
        }
    }

    internal sealed class SplashForm : Form
    {
        private readonly Image _image;
        private readonly FrameDimension _dimension;
        private readonly int[] _delays;
        private readonly System.Windows.Forms.Timer _timer;
        private readonly string _uiReadyPath;
        private readonly string _clientExe;
        private readonly System.Windows.Forms.Timer _watch;
        private int _frame;
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private int _totalDelay;
        private System.Windows.Forms.Timer _anim;
        private int _startedAt;
        private System.Windows.Forms.Timer _fadeIn;
        private System.Windows.Forms.Timer _fadeOut;
        private bool _fadingOut;

        public SplashForm(string mediaPath, string uiReadyPath, string clientExe)
        {
            _uiReadyPath = uiReadyPath;
            _clientExe = clientExe;

            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = Screen.PrimaryScreen.Bounds;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.Black;
            Cursor.Hide();
            DoubleBuffered = true;
            // Sin esto, cada frame del GIF repinta la ventana capa por capa y
            // se ven parpadeos (más notorio mientras hay opacidad < 1).
            SetStyle(ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.AllPaintingInWmPaint |
                     ControlStyles.UserPaint, true);
            UpdateStyles();

            if (!string.IsNullOrEmpty(mediaPath))
            {
                try
                {
                    _image = Image.FromFile(mediaPath);
                    if (_image.FrameDimensionsList.Length > 0)
                    {
                        _dimension = new FrameDimension(_image.FrameDimensionsList[0]);
                        int count = _image.GetFrameCount(_dimension);
                        _delays = new int[count];
                        for (int i = 0; i < count; i++) _delays[i] = 100;
                        try
                        {
                            PropertyItem item = _image.GetPropertyItem(0x5100);
                            int n = Math.Min(count, item.Value.Length / 4);
                            for (int i = 0; i < n; i++)
                            {
                                int cs = BitConverter.ToInt32(item.Value, i * 4) * 10;
                                _delays[i] = Math.Max(30, Math.Min(2000, cs));
                            }
                        }
                        catch { }
                    }
                }
                catch
                {
                    _image = null;
                }
            }

            _startedAt = Environment.TickCount;

            if (_image != null && _delays != null && _delays.Length > 1)
            {
                _totalDelay = 0;
                foreach (int d in _delays) _totalDelay += d;
                if (_totalDelay <= 0) _totalDelay = _delays.Length * 100;
                // Reloj de alta resolución: el GIF corre a su velocidad real y
                // los frames no se acumulan ni se adelantan.
                _anim = new System.Windows.Forms.Timer { Interval = 15 };
                _anim.Tick += OnClockTick;
                _anim.Start();
            }

            // Fundido de entrada: la pantalla aparece suave, sin corte.
            Opacity = 0;
            _fadeIn = new System.Windows.Forms.Timer { Interval = 16 };
            _fadeIn.Tick += (s, e) =>
            {
                Opacity = Math.Min(1.0, Opacity + 0.05);
                if (Opacity >= 1.0) _fadeIn.Stop();
            };
            _fadeIn.Start();

            _watch = new System.Windows.Forms.Timer();
            _watch.Interval = 100;
            _watch.Tick += OnWatch;
            _watch.Start();

            Load += OnLoad;
        }

        private void OnLoad(object sender, EventArgs e)
        {
            // Lanzar el cliente en cuanto la pantalla ya está pintada.
            try
            {
                if (File.Exists(_clientExe))
                {
                    var info = new ProcessStartInfo(_clientExe)
                    {
                        WorkingDirectory = Path.GetDirectoryName(_clientExe),
                        UseShellExecute = false,
                    };
                    info.EnvironmentVariables["RANCHGEEK_BOOT_STUB"] = "1";
                    Process.Start(info);
                }
            }
            catch { }
        }

        private void OnClockTick(object sender, EventArgs e)
        {
            if (_image == null || _dimension == null || _delays == null) return;
            int count = _image.GetFrameCount(_dimension);
            if (count <= 1) return;
            long elapsed = _clock.ElapsedMilliseconds % _totalDelay;
            int acc = 0;
            int frame = 0;
            for (int i = 0; i < _delays.Length; i++)
            {
                acc += _delays[i];
                if (elapsed < acc) { frame = i; break; }
            }
            if (frame == _frame) return;
            _frame = frame;
            _image.SelectActiveFrame(_dimension, frame);
            Invalidate();
        }

        private void OnWatch(object sender, EventArgs e)
        {
            bool ready = false;
            try { ready = File.Exists(_uiReadyPath); } catch { }
            if (!ready && (Environment.TickCount - _startedAt) < 120000) return;
            _watch.Stop();
            StartFadeOut();
        }

        private void StartFadeOut()
        {
            if (_fadingOut) return;
            _fadingOut = true;
            if (_fadeIn != null) _fadeIn.Stop();
            _fadeOut = new System.Windows.Forms.Timer { Interval = 16 };
            _fadeOut.Tick += (s, e) =>
            {
                double next = Opacity - 0.04;
                if (next <= 0.02)
                {
                    _fadeOut.Stop();
                    if (_anim != null) _anim.Stop();
                    Close();
                    return;
                }
                Opacity = next;
            };
            _fadeOut.Start();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(Color.Black);
            if (_image == null) return;
            float sx = (float)ClientSize.Width / _image.Width;
            float sy = (float)ClientSize.Height / _image.Height;
            float scale = Math.Max(sx, sy);
            float w = _image.Width * scale;
            float h = _image.Height * scale;
            e.Graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
            e.Graphics.DrawImage(_image, (ClientSize.Width - w) / 2f, (ClientSize.Height - h) / 2f, w, h);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            base.OnFormClosed(e);
            try { Cursor.Show(); } catch { }
            try { if (_image != null) _image.Dispose(); } catch { }
        }
    }
}
